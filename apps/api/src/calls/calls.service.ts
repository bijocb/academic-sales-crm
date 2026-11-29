import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { TelephonySettings } from '@prisma/client';
import {
  ApplyCallAnalysisSchema,
  TelephonySettingsSchema,
  type ReportFilterSchema,
  z,
} from '@crm/contracts';
import { DateTime } from 'luxon';
import { NotificationsService } from '../allocation/notifications.service';
import { AuditService } from '../audit/audit.service';
import type { OrgPrincipal } from '../auth/principal';
import { Clock } from '../common/clock';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../common/errors';
import { Db, Tx } from '../db/db.service';
import { recordActivity } from '../engagement/activity-writer';
import { CallEvent, ProviderRegistry } from '../engagement/providers';
import { JobsService } from '../jobs/jobs.service';
import { IntakeService } from '../leads/intake.service';
import { LeadsService } from '../leads/leads.service';
import { PipelineService } from '../pipeline/pipeline.service';
import { ReportsService } from '../reports/reports.service';
import { SlaClockService } from '../work/sla-clock.service';
import { WorkService } from '../work/work.service';
import { CallAnalyzer, qualityScore, type CallInsight } from './analyzer';
import { RecordingStorage } from './storage';
import { SpeechToText } from './stt';

type ReportFilter = z.infer<typeof ReportFilterSchema>;
const OUTCOME: Record<CallEvent['status'], string> = {
  ANSWERED: 'CONNECTED',
  NO_ANSWER: 'NO_ANSWER',
  BUSY: 'BUSY',
  FAILED: 'SWITCHED_OFF',
};
const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
};
const LANGUAGES = ['en', 'ml', 'hi', 'ar'];
const digits = (s: string) => s.replace(/[^\d+]/g, '');
const e164 = (s: string) => {
  const d = digits(s);
  return d.startsWith('+') ? d : `+${d}`;
};

/**
 * Cloud telephony, call recording and AI call analysis (A-055, docs/plans/CALL-RECORDING.md). Calls are logged
 * automatically when the provider reports them; recordings are kept only where the brand switched recording on;
 * analysis runs only on recorded calls that played the consent announcement.
 */
@Injectable()
export class CallsService {
  private readonly logger = new Logger('Calls');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly jobs: JobsService,
    private readonly leads: LeadsService,
    private readonly intake: IntakeService,
    private readonly sla: SlaClockService,
    private readonly work: WorkService,
    private readonly pipeline: PipelineService,
    private readonly reports: ReportsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Inject(ProviderRegistry) private readonly providers: ProviderRegistry,
    @Optional() @Inject(RecordingStorage) private readonly storage: RecordingStorage | null,
    @Optional() @Inject(SpeechToText) private readonly stt: SpeechToText | null,
    @Optional() @Inject(CallAnalyzer) private readonly analyzer: CallAnalyzer | null,
  ) {
    this.jobs.register('call.ended', (j) => this.endedJob(j.organizationId!, j.payload));
    this.jobs.register('call.recording', (j) => this.recordingJob(j.organizationId!, j.payload));
    this.jobs.register('call.analyze', (j) => this.analyzeJob(j.organizationId!, j.payload));
  }

  private get telephony() {
    return this.providers.telephony;
  }

  // ------------------------------------------------------------- settings
  private async settingsRow(tx: Tx, brandId: string) {
    const s = await tx.telephonySettings.findUnique({ where: { brandId } });
    if (!s) throw notFound('Call settings');
    return s;
  }

  private present(s: TelephonySettings) {
    return {
      recordingEnabled: s.recordingEnabled,
      consentText: s.consentText,
      analysisEnabled: s.analysisEnabled,
      retentionDays: s.retentionDays,
      inboundNumbers: s.inboundNumbers,
      fallbackNumber: s.fallbackNumber,
      qualityRubric: s.qualityRubric as Array<{ key: string; label: string }>,
    };
  }

  /** Settings plus what the server can do (providers configured), for the settings page. */
  async settings(p: OrgPrincipal, brandId: string) {
    const v = p.authz.visibleBrandIds('brand.read');
    if (!p.authz.can('settings.manage', { brandId }) && !v.all && !v.brandIds.includes(brandId))
      throw notFound('Brand');
    return this.db.tenant(p.organizationId, async (tx) => ({
      ...this.present(await this.settingsRow(tx, brandId)),
      capabilities: {
        telephony: this.telephony?.name ?? null,
        storage: this.storage?.name ?? null,
        speechToText: this.stt?.name ?? null,
        analyzer: this.analyzer?.name ?? null,
        sandbox: this.providers.sandbox,
      },
    }));
  }

  async updateSettings(
    p: OrgPrincipal,
    brandId: string,
    input: z.infer<typeof TelephonySettingsSchema>,
  ) {
    if (!p.authz.can('settings.manage', { brandId })) throw forbidden();
    return this.db.tenant(p.organizationId, async (tx) => {
      const before = await this.settingsRow(tx, brandId);
      if (input.inboundNumbers?.length) {
        const clash = await this.db.system((sys) =>
          sys.telephonySettings.findFirst({
            where: { brandId: { not: brandId }, inboundNumbers: { hasSome: input.inboundNumbers } },
            select: { id: true },
          }),
        );
        if (clash)
          throw conflict('NUMBER_IN_USE', 'One of these numbers is already used by another brand');
      }
      const after = await tx.telephonySettings.update({
        where: { brandId },
        data: {
          ...input,
          ...(input.qualityRubric ? { qualityRubric: input.qualityRubric } : {}),
          updatedById: p.userId,
        },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId,
        actorUserId: p.userId,
        action: 'telephony_settings.updated',
        entityType: 'telephony_settings',
        entityId: after.id,
        before: this.present(before),
        after: this.present(after),
      });
      return this.present(after);
    });
  }

  // ---------------------------------------------------------- click-to-call
  /** The provider rings the executive's phone, then the student; recorded with the announcement when on. */
  async dial(p: OrgPrincipal, leadId: string) {
    const telephony = this.telephony;
    if (!telephony)
      throw conflict(
        'TELEPHONY_NOT_CONFIGURED',
        'Click-to-call is not set up yet — log the call manually.',
      );
    const now = this.clock.now();
    const prep = await this.db.tenant(p.organizationId, async (tx) => {
      const lead = await this.leads.visibleLead(tx, p, leadId);
      if (!this.leads.canEdit(p, lead.brandId)) throw forbidden();
      if (!lead.person.phoneE164) throw badRequest('NO_PHONE', 'This person has no phone number');
      const me = await tx.user.findUniqueOrThrow({
        where: { id: p.userId },
        select: { phone: true },
      });
      if (!me.phone)
        throw badRequest('NO_AGENT_PHONE', 'Add your phone number to your profile first');
      const s = await this.settingsRow(tx, lead.brandId);
      const session = await tx.callSession.create({
        data: {
          organizationId: p.organizationId,
          brandId: lead.brandId,
          leadId,
          userId: p.userId,
          direction: 'OUT',
          provider: telephony.name,
          clientRef: randomUUID(),
          customerPhone: lead.person.phoneE164,
          startedAt: now,
          createdAt: now,
        },
      });
      return { lead, me, s, session };
    });
    try {
      const r = await telephony.dial({
        agentPhone: prep.me.phone,
        customerPhone: prep.lead.person.phoneE164!,
        clientRef: prep.session.clientRef,
        record: prep.s.recordingEnabled,
        consentText: prep.s.recordingEnabled ? prep.s.consentText : null,
      });
      await this.db.tenant(p.organizationId, (tx) =>
        tx.callSession.update({
          where: { id: prep.session.id },
          data: { providerRef: r.providerRef },
        }),
      );
      return {
        sessionId: prep.session.id,
        provider: telephony.name,
        providerRef: r.providerRef,
        recording: prep.s.recordingEnabled,
        doNotContact: prep.lead.person.doNotContact,
      };
    } catch (e) {
      await this.db.tenant(p.organizationId, (tx) =>
        tx.callSession.update({
          where: { id: prep.session.id },
          data: { status: 'FAILED', endedAt: this.clock.now() },
        }),
      );
      throw conflict(
        'TELEPHONY_FAILED',
        e instanceof Error ? e.message : 'The call could not be placed',
      );
    }
  }

  // ------------------------------------------------------------- webhooks
  private provider(name: string) {
    const t = this.telephony;
    if (!t || t.name !== name) throw new NotFoundException();
    return t;
  }

  private verify(
    name: string,
    raw: Buffer | undefined,
    headers: Record<string, string | undefined>,
  ) {
    const t = this.provider(name);
    if (!t.verify(raw, headers))
      throw unauthorized('INVALID_SIGNATURE', 'Invalid webhook signature');
    try {
      return { t, body: JSON.parse(raw!.toString('utf8')) as Record<string, unknown> };
    } catch {
      throw badRequest('INVALID_BODY', 'Unreadable payload');
    }
  }

  /** Brand of a provider number that students call. */
  private brandForNumber(number: string | null) {
    if (!number) return Promise.resolve(null);
    return this.db.system((tx) =>
      tx.telephonySettings.findFirst({
        where: { inboundNumbers: { has: e164(number) } },
      }),
    );
  }

  /**
   * Incoming call: who should answer? The owner of the caller's lead in that brand, else the fallback number.
   * Also tells the provider whether to record (with the announcement).
   */
  async route(name: string, raw: Buffer | undefined, headers: Record<string, string | undefined>) {
    const { t, body } = this.verify(name, raw, headers);
    const callId = String(body.callId ?? '');
    const from = body.from ? e164(String(body.from)) : '';
    const s = await this.brandForNumber(body.to ? String(body.to) : null);
    if (!s || !callId || !from) return { connectTo: null, record: false, consentText: null };
    const now = this.clock.now();
    return this.db.tenant(s.organizationId, async (tx) => {
      const lead = await this.leadForPhone(tx, s.brandId, from);
      const owner = lead?.ownerId
        ? await tx.user.findUnique({
            where: { id: lead.ownerId },
            select: { id: true, phone: true, status: true },
          })
        : null;
      const answer = owner?.status === 'ACTIVE' && owner.phone ? owner : null;
      await tx.callSession.upsert({
        where: { provider_clientRef: { provider: t.name, clientRef: callId } },
        create: {
          organizationId: s.organizationId,
          brandId: s.brandId,
          leadId: lead?.id ?? null,
          userId: answer?.id ?? null,
          direction: 'IN',
          provider: t.name,
          clientRef: callId,
          providerRef: callId,
          customerPhone: from,
          startedAt: now,
          createdAt: now,
        },
        update: {},
      });
      return {
        connectTo: answer?.phone ?? s.fallbackNumber,
        record: s.recordingEnabled,
        consentText: s.recordingEnabled ? s.consentText : null,
      };
    });
  }

  private async leadForPhone(tx: Tx, brandId: string, phone: string) {
    const person = await tx.person.findFirst({ where: { phoneE164: phone, mergedIntoId: null } });
    return person
      ? tx.lead.findFirst({
          where: { personId: person.id, brandId, status: { not: 'MERGED' } },
          orderBy: { createdAt: 'desc' },
        })
      : null;
  }

  /** A call ended: one idempotent job per provider call id. */
  async event(name: string, raw: Buffer | undefined, headers: Record<string, string | undefined>) {
    const { t, body } = this.verify(name, raw, headers);
    const ev = t.parseEvent(body);
    if (!ev) return { accepted: false };
    // The organization comes from our session (outgoing) or the called number (incoming).
    const session = await this.db.system((tx) =>
      tx.callSession.findUnique({
        where: {
          provider_clientRef: { provider: t.name, clientRef: ev.clientRef ?? ev.callId },
        },
        select: { organizationId: true },
      }),
    );
    const orgId =
      session?.organizationId ?? (await this.brandForNumber(ev.businessNumber))?.organizationId;
    if (!orgId) return { accepted: false };
    await this.db.tenant(orgId, (tx) =>
      this.jobs.enqueue(tx, {
        organizationId: orgId,
        type: 'call.ended',
        key: `call.ended:${t.name}:${ev.callId}`.slice(0, 250),
        payload: { provider: t.name, event: ev as unknown as Record<string, unknown> },
        runAt: this.clock.now(),
      }),
    );
    return { accepted: true };
  }

  // ------------------------------------------------------------------ jobs
  /** Logs the call on the lead (creating one for an unknown caller), then queues the recording. */
  private async endedJob(organizationId: string, payload: unknown) {
    const { provider, event: ev } = payload as { provider: string; event: CallEvent };
    const now = this.clock.now();
    const clientRef = ev.clientRef ?? ev.callId;
    let session = await this.db.tenant(organizationId, (tx) =>
      tx.callSession.findUnique({ where: { provider_clientRef: { provider, clientRef } } }),
    );
    if (session?.activityId) return; // already logged (provider retry)
    const brandSettings = session
      ? await this.db.tenant(organizationId, (tx) => this.settingsRow(tx, session!.brandId))
      : await this.brandForNumber(ev.businessNumber);
    if (!brandSettings) return;
    const brandId = brandSettings.brandId;
    const customer = e164(ev.customerPhone);

    // Unknown caller (incoming): a phone enquiry becomes a lead (ASSUMED, A-055).
    let leadId = session?.leadId ?? null;
    if (!leadId) {
      const existing = await this.db.tenant(organizationId, (tx) =>
        this.leadForPhone(tx, brandId, customer),
      );
      leadId = existing?.id ?? null;
    }
    if (!leadId && ev.direction === 'IN') {
      const source = await this.db.tenant(organizationId, (tx) =>
        tx.leadSource.findFirst({ where: { brandId, channel: 'CALL' }, select: { id: true } }),
      );
      const r = await this.intake.ingest(
        {
          organizationId,
          brandId,
          channel: 'CALL',
          sourceId: source?.id ?? null,
          dedupKey: `call:${provider}:${ev.callId}`,
          exceptionOnInvalid: true,
          extra: { callId: ev.callId },
        },
        {
          name: `Caller ${customer}`,
          phone: customer,
          message: 'Incoming phone call',
          receivedAt: ev.startedAt,
        },
      );
      leadId = r.leadId ?? null;
    }
    if (!leadId) return;

    await this.db.tenant(organizationId, async (tx) => {
      const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId! } });
      // Who was on the call: the session's user, else the user with the agent phone.
      let userId = session?.userId ?? null;
      if (!userId && ev.agentPhone)
        userId =
          (
            await tx.user.findFirst({
              where: { phone: e164(ev.agentPhone), status: 'ACTIVE' },
              select: { id: true },
            })
          )?.id ?? null;
      const startedAt = new Date(ev.startedAt);
      const activity = await recordActivity(tx, {
        lead,
        type: 'CALL',
        direction: ev.direction === 'OUT' ? 'OUTBOUND' : 'INBOUND',
        actorUserId: userId,
        now,
        startedAt,
        durationSec: Math.max(0, Math.round(ev.durationSec)),
        outcome: OUTCOME[ev.status],
        provider,
        providerRef: ev.callId,
      });
      if (!session)
        session = await tx.callSession.create({
          data: {
            organizationId,
            brandId,
            leadId,
            userId,
            direction: ev.direction,
            provider,
            clientRef,
            providerRef: ev.callId,
            customerPhone: customer,
            startedAt,
            createdAt: now,
          },
        });
      await tx.callSession.update({
        where: { id: session.id },
        data: {
          leadId,
          userId,
          status: 'ENDED',
          endedAt: now,
          activityId: activity.id,
          providerRef: ev.callId,
        },
      });
      // A-011: an outbound call attempt is the first response.
      if (ev.direction === 'OUT')
        await this.sla.resolve(tx, leadId!, {
          resolution: OUTCOME[ev.status],
          byUserId: userId,
          now,
        });
      if (ev.recordingUrl && brandSettings.recordingEnabled && this.storage)
        await this.jobs.enqueue(tx, {
          organizationId,
          type: 'call.recording',
          key: `call.recording:${activity.id}`,
          payload: {
            activityId: activity.id,
            provider,
            url: ev.recordingUrl,
            consentAnnounced: ev.consentAnnounced,
            durationSec: ev.durationSec,
            userId,
          },
          runAt: now,
        });
    });
  }

  private async recordingJob(organizationId: string, payload: unknown) {
    const p = payload as {
      activityId: string;
      provider: string;
      url: string;
      consentAnnounced: boolean;
      durationSec: number;
      userId: string | null;
    };
    const t = this.telephony;
    if (!t || t.name !== p.provider || !this.storage) return;
    const activity = await this.db.tenant(organizationId, (tx) =>
      tx.activity.findUniqueOrThrow({ where: { id: p.activityId } }),
    );
    const s = await this.db.tenant(organizationId, (tx) => this.settingsRow(tx, activity.brandId));
    if (!s.recordingEnabled) return;
    const existing = await this.db.tenant(organizationId, (tx) =>
      tx.callRecording.findUnique({ where: { activityId: p.activityId } }),
    );
    if (!existing) {
      const audio = await t.fetchRecording(p.url);
      const month = DateTime.fromJSDate(activity.occurredAt, { zone: 'UTC' }).toFormat('yyyy/LL');
      const key = `${organizationId}/${activity.brandId}/${month}/${activity.id}.${EXT[audio.contentType] ?? 'bin'}`;
      await this.storage.put(key, audio.body, audio.contentType);
      const now = this.clock.now();
      await this.db.tenant(organizationId, (tx) =>
        tx.callRecording.create({
          data: {
            organizationId,
            brandId: activity.brandId,
            leadId: activity.leadId,
            activityId: activity.id,
            storageKey: key,
            contentType: audio.contentType,
            sizeBytes: audio.body.length,
            durationSec: p.durationSec || null,
            consentAnnounced: p.consentAnnounced,
            recordedAt: activity.occurredAt,
            deleteAfter: new Date(now.getTime() + s.retentionDays * 86_400_000),
            createdAt: now,
          },
        }),
      );
    }
    // Analysis only with the announcement played, and only where the brand switched it on.
    if (s.analysisEnabled && p.consentAnnounced && this.stt && this.analyzer)
      await this.db.tenant(organizationId, async (tx) => {
        await tx.callAnalysis.upsert({
          where: { activityId: activity.id },
          create: {
            organizationId,
            brandId: activity.brandId,
            leadId: activity.leadId,
            activityId: activity.id,
            userId: p.userId,
            callAt: activity.occurredAt,
            createdAt: this.clock.now(),
          },
          update: {},
        });
        await this.jobs.enqueue(tx, {
          organizationId,
          type: 'call.analyze',
          key: `call.analyze:${activity.id}`,
          payload: { activityId: activity.id },
          runAt: this.clock.now(),
        });
      });
  }

  private async analyzeJob(organizationId: string, payload: unknown) {
    const { activityId } = payload as { activityId: string };
    if (!this.stt || !this.analyzer || !this.storage) return;
    const ctx = await this.db.tenant(organizationId, async (tx) => {
      const a = await tx.callAnalysis.findUnique({ where: { activityId } });
      const rec = await tx.callRecording.findUnique({ where: { activityId } });
      if (!a || a.status === 'DONE' || !rec?.storageKey) return null;
      const [brand, courses, s] = await Promise.all([
        tx.brand.findUniqueOrThrow({ where: { id: a.brandId }, select: { name: true } }),
        tx.course.findMany({
          where: { brandId: a.brandId, status: 'ACTIVE' },
          select: { id: true, name: true },
        }),
        this.settingsRow(tx, a.brandId),
      ]);
      return {
        a,
        rec,
        brand,
        courses,
        rubric: s.qualityRubric as Array<{ key: string; label: string }>,
      };
    });
    if (!ctx) return;
    try {
      const audio = await this.storage.get(ctx.rec.storageKey!);
      if (!audio) throw new Error('Recording not found in storage');
      const tr = await this.stt.transcribe(audio, ctx.rec.contentType, LANGUAGES);
      const r = await this.analyzer.analyze({
        transcript: tr.text,
        brand: ctx.brand.name,
        courses: ctx.courses,
        rubric: ctx.rubric,
      });
      const insight: CallInsight = {
        ...r.insight,
        // Only courses of this brand; anything else is dropped.
        courseId: ctx.courses.some((c) => c.id === r.insight.courseId) ? r.insight.courseId : null,
        criteria: ctx.rubric.map(
          (c) =>
            r.insight.criteria.find((x) => x.key === c.key) ?? {
              key: c.key,
              met: false,
              comment: 'Not assessed',
            },
        ),
      };
      const score = qualityScore(ctx.rubric, insight.criteria);
      const now = this.clock.now();
      await this.db.tenant(organizationId, async (tx) => {
        await tx.callAnalysis.update({
          where: { activityId },
          data: {
            status: 'DONE',
            language: tr.language,
            transcript: tr.text,
            summary: insight.summary,
            nextStep: insight.nextStep,
            suggestions: {
              followUp: insight.followUp,
              courseId: insight.courseId,
              interestLevel: insight.interestLevel,
              objections: insight.objections,
            },
            quality: { criteria: insight.criteria, rubric: ctx.rubric },
            qualityScore: score,
            sttProvider: this.stt!.name,
            model: r.model,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            error: null,
            completedAt: now,
          },
        });
        // The summary stays on the lead after the audio and transcript are deleted (retention).
        await tx.leadEvent.create({
          data: {
            organizationId,
            leadId: ctx.a.leadId,
            type: 'CALL_SUMMARY',
            actorUserId: null,
            body: `${insight.summary}\nNext step: ${insight.nextStep}`,
            data: { activityId, qualityScore: score },
            occurredAt: now,
          },
        });
        if (ctx.a.userId)
          await this.notifications.create(tx, {
            organizationId,
            userId: ctx.a.userId,
            type: 'CALL_ANALYSED',
            title: 'Call summary ready',
            body: insight.summary.slice(0, 200),
            link: `/leads/${ctx.a.leadId}`,
            dedupKey: `call.analysed:${activityId}`,
            now,
          });
      });
    } catch (e) {
      await this.db.tenant(organizationId, (tx) =>
        tx.callAnalysis.update({
          where: { activityId },
          data: { status: 'FAILED', error: (e as Error).message.slice(0, 500) },
        }),
      );
      throw e; // retried, then dead-lettered
    }
  }

  // ------------------------------------------------------------ lead view
  /** Calls of a lead with recording and analysis (lead page). */
  forLead(p: OrgPrincipal, leadId: string) {
    return this.db.tenant(p.organizationId, async (tx) => {
      await this.leads.visibleLead(tx, p, leadId);
      const calls = await tx.activity.findMany({
        where: { leadId, type: 'CALL' },
        orderBy: { occurredAt: 'desc' },
        take: 50,
      });
      const ids = calls.map((c) => c.id);
      const [recs, analyses, users] = await Promise.all([
        tx.callRecording.findMany({ where: { activityId: { in: ids } } }),
        tx.callAnalysis.findMany({ where: { activityId: { in: ids } } }),
        tx.user.findMany({
          where: { id: { in: calls.map((c) => c.actorUserId).filter((x): x is string => !!x) } },
          select: { id: true, name: true },
        }),
      ]);
      const rec = new Map(recs.map((r) => [r.activityId, r]));
      const an = new Map(analyses.map((a) => [a.activityId, a]));
      const name = new Map(users.map((u) => [u.id, u.name]));
      return calls.map((c) => {
        const r = rec.get(c.id);
        const a = an.get(c.id);
        return {
          activityId: c.id,
          at: c.occurredAt,
          direction: c.direction,
          outcome: c.outcome,
          durationSec: c.durationSec,
          by: c.actorUserId ? (name.get(c.actorUserId) ?? null) : null,
          provider: c.provider,
          recording: r
            ? {
                available: !!r.storageKey && !r.deletedAt,
                deleteAfter: r.deleteAfter,
                deletedAt: r.deletedAt,
              }
            : null,
          analysis: a
            ? {
                id: a.id,
                status: a.status,
                summary: a.summary,
                nextStep: a.nextStep,
                suggestions: a.suggestions,
                quality: a.quality,
                qualityScore: a.qualityScore,
                transcript: a.transcript,
                appliedAt: a.appliedAt,
                error: a.status === 'FAILED' ? a.error : null,
              }
            : null,
        };
      });
    });
  }

  /** A short-lived link to the audio (or the audio itself for the sandbox), audited. */
  async playback(p: OrgPrincipal, activityId: string) {
    const rec = await this.db.tenant(p.organizationId, async (tx) => {
      const r = await tx.callRecording.findUnique({ where: { activityId } });
      if (!r) throw notFound('Recording');
      await this.leads.visibleLead(tx, p, r.leadId);
      if (!r.storageKey || r.deletedAt)
        throw conflict(
          'RECORDING_DELETED',
          'This recording was deleted after the retention period',
        );
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId: r.brandId,
        actorUserId: p.userId,
        action: 'call_recording.played',
        entityType: 'call_recording',
        entityId: r.id,
      });
      return r;
    });
    if (!this.storage) throw conflict('STORAGE_NOT_CONFIGURED', 'Recording storage is not set up');
    const url = await this.storage.signedUrl(rec.storageKey!, 300);
    if (url) return { url };
    const body = await this.storage.get(rec.storageKey!);
    if (!body) throw notFound('Recording');
    return { body, contentType: rec.contentType };
  }

  /** Applies the executive-checked suggestions through the normal lead, qualification and task rules. */
  async apply(p: OrgPrincipal, analysisId: string, input: z.infer<typeof ApplyCallAnalysisSchema>) {
    const a = await this.db.tenant(p.organizationId, async (tx) => {
      const a = await tx.callAnalysis.findUnique({ where: { id: analysisId } });
      if (!a) throw notFound('Call analysis');
      const lead = await this.leads.visibleLead(tx, p, a.leadId);
      if (!this.leads.canEdit(p, lead.brandId)) throw forbidden();
      if (a.status !== 'DONE') throw conflict('NOT_READY', 'The analysis is not ready');
      return a;
    });
    const done: string[] = [];
    if (input.courseId) {
      await this.leads.updateProfile(p, a.leadId, { courseId: input.courseId });
      done.push('course');
    }
    const objections = ((a.suggestions as { objections?: string[] } | null)?.objections ?? []).map(
      (o) => o.toLowerCase(),
    );
    if (input.interestLevel || objections.length) {
      await this.pipeline.updateQualification(p, a.leadId, {
        ...(input.interestLevel ? { interestLevel: input.interestLevel } : {}),
        ...(objections.length ? { objections: `From call: ${objections.join(', ')}` } : {}),
      });
      done.push('qualification');
    }
    if (input.followUp) {
      await this.work.create(p, a.leadId, {
        type: input.followUp.type,
        dueAt: input.followUp.dueAt,
        title: input.followUp.title,
        priority: 'NORMAL',
      });
      done.push('task');
    }
    await this.db.tenant(p.organizationId, async (tx) => {
      await tx.callAnalysis.update({
        where: { id: a.id },
        data: { appliedAt: this.clock.now(), appliedById: p.userId },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId: a.brandId,
        actorUserId: p.userId,
        action: 'call_analysis.applied',
        entityType: 'call_analysis',
        entityId: a.id,
        after: { applied: done },
      });
    });
    return { applied: done };
  }

  // ------------------------------------------------------------- retention
  /** Called on every scheduler tick: deletes audio (and transcripts) past the retention date. */
  async purgeExpired(limit = 100) {
    if (!this.storage) return { deleted: 0 };
    const now = this.clock.now();
    const due = await this.db.system((tx) =>
      tx.callRecording.findMany({
        where: { deleteAfter: { lte: now }, deletedAt: null },
        take: limit,
        select: { id: true, organizationId: true, storageKey: true, activityId: true },
      }),
    );
    for (const r of due) {
      if (r.storageKey) await this.storage.delete(r.storageKey);
      await this.db.tenant(r.organizationId, async (tx) => {
        await tx.callRecording.update({
          where: { id: r.id },
          data: { storageKey: null, deletedAt: now },
        });
        await tx.callAnalysis.updateMany({
          where: { activityId: r.activityId },
          data: { transcript: null, status: 'DELETED' },
        });
      });
    }
    return { deleted: due.length };
  }

  // -------------------------------------------------------- coaching report
  /** Call quality per executive in the caller's report scope (A-055). */
  async qualityReport(p: OrgPrincipal, f: ReportFilter) {
    const scope = await this.reports.scopeOf(p, f);
    return this.db.tenant(p.organizationId, async (tx) => {
      const tzName = f.brandId
        ? (
            await tx.brand.findUniqueOrThrow({
              where: { id: f.brandId },
              select: { timezone: true },
            })
          ).timezone
        : (
            await tx.organization.findUniqueOrThrow({
              where: { id: p.organizationId },
              select: { timezone: true },
            })
          ).timezone;
      const start = DateTime.fromISO(f.from, { zone: tzName }).startOf('day').toJSDate();
      const end = DateTime.fromISO(f.to, { zone: tzName })
        .plus({ days: 1 })
        .startOf('day')
        .toJSDate();
      const rows = await tx.callAnalysis.findMany({
        where: {
          status: { in: ['DONE', 'DELETED'] },
          callAt: { gte: start, lt: end },
          ...(scope.all ? {} : { brandId: { in: scope.brandIds } }),
          ...(scope.userIds ? { userId: { in: [...scope.userIds] } } : {}),
        },
        select: {
          userId: true,
          qualityScore: true,
          quality: true,
          suggestions: true,
          activityId: true,
        },
      });
      const durations = new Map(
        (
          await tx.activity.findMany({
            where: { id: { in: rows.map((r) => r.activityId) } },
            select: { id: true, durationSec: true },
          })
        ).map((x) => [x.id, x.durationSec ?? 0]),
      );
      const users = new Map(
        (
          await tx.user.findMany({
            where: { id: { in: rows.map((r) => r.userId).filter((x): x is string => !!x) } },
            select: { id: true, name: true },
          })
        ).map((u) => [u.id, u.name]),
      );
      const settings = await tx.telephonySettings.findMany({
        where: scope.all ? {} : { brandId: { in: scope.brandIds } },
        select: { qualityRubric: true },
      });
      const rubric = new Map<string, string>();
      for (const s of settings)
        for (const c of s.qualityRubric as Array<{ key: string; label: string }>)
          if (!rubric.has(c.key)) rubric.set(c.key, c.label);
      const objectionsOf = (r: (typeof rows)[number]) =>
        ((r.suggestions as { objections?: string[] } | null)?.objections ?? []) as string[];
      const fold = (rs: typeof rows) => {
        const scores = rs.map((r) => r.qualityScore).filter((x): x is number => x !== null);
        const crit = new Map<string, { met: number; total: number }>();
        for (const r of rs)
          for (const c of (r.quality as { criteria?: Array<{ key: string; met: boolean }> } | null)
            ?.criteria ?? []) {
            const e = crit.get(c.key) ?? { met: 0, total: 0 };
            e.total++;
            if (c.met) e.met++;
            crit.set(c.key, e);
          }
        const obj = new Map<string, number>();
        for (const r of rs) for (const o of objectionsOf(r)) obj.set(o, (obj.get(o) ?? 0) + 1);
        return {
          calls: rs.length,
          avgScore: scores.length
            ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
            : null,
          talkMinutes: Math.round(
            rs.reduce((s, r) => s + (durations.get(r.activityId) ?? 0), 0) / 60,
          ),
          criteria: [...crit].map(([key, v]) => ({
            key,
            label: rubric.get(key) ?? key,
            metPct: Math.round((100 * v.met) / v.total),
          })),
          objections: [...obj]
            .sort((a, b) => b[1] - a[1])
            .map(([objection, count]) => ({ objection, count })),
        };
      };
      const byUser = new Map<string, typeof rows>();
      for (const r of rows) {
        const k = r.userId ?? 'none';
        byUser.set(k, [...(byUser.get(k) ?? []), r]);
      }
      return {
        from: f.from,
        to: f.to,
        timezone: tzName,
        totals: fold(rows),
        executives: [...byUser]
          .map(([k, rs]) => ({
            key: k,
            label: k === 'none' ? 'Unknown' : (users.get(k) ?? k),
            ...fold(rs),
          }))
          .sort((a, b) => (a.avgScore ?? 101) - (b.avgScore ?? 101)),
      };
    });
  }
}
