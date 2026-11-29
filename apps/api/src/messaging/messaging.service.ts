import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ActivityType, Conversation, MessagingChannel } from '@prisma/client';
import {
  ConversationListQuerySchema,
  ConversationReplySchema,
  ConvertConversationSchema,
  DismissConversationSchema,
  MessagingChannelSchema,
  MessagingSettingsSchema,
  UpdateMessagingChannelSchema,
  z,
} from '@crm/contracts';
import { NotificationsService } from '../allocation/notifications.service';
import { AuditService } from '../audit/audit.service';
import type { OrgPrincipal } from '../auth/principal';
import { Clock } from '../common/clock';
import { AppError, badRequest, conflict, forbidden, notFound } from '../common/errors';
import { SecretBox } from '../common/secret-box';
import { STOP_WORDS } from '../common/stop-words';
import { Db, Tx } from '../db/db.service';
import { recordActivity } from '../engagement/activity-writer';
import { EngagementService } from '../engagement/engagement.service';
import { JobsService } from '../jobs/jobs.service';
import { IntakeService } from '../leads/intake.service';
import { LeadsService } from '../leads/leads.service';
import { ChatChannelRef, MetaClient } from '../leads/meta';
import { MetaService, SECRET_BOX } from '../leads/meta.service';
import { qualify, type Qualification } from './qualify';
import { parseChatEvents, type ChatEvent } from './webhook';

type Kind = 'WHATSAPP' | 'MESSENGER' | 'INSTAGRAM';
const LABEL: Record<Kind, string> = {
  WHATSAPP: 'WhatsApp',
  MESSENGER: 'Messenger',
  INSTAGRAM: 'Instagram',
};
const ACTIVITY: Record<Kind, ActivityType> = {
  WHATSAPP: 'WHATSAPP',
  MESSENGER: 'MESSENGER',
  INSTAGRAM: 'INSTAGRAM',
};
const PROVIDER: Record<Kind, string> = {
  WHATSAPP: 'meta-whatsapp',
  MESSENGER: 'meta-messenger',
  INSTAGRAM: 'meta-instagram',
};
/** Meta allows free-text replies only within 24 hours of the person's last message. */
const REPLY_WINDOW_MS = 24 * 3600_000;
const ref = (c: MessagingChannel): ChatChannelRef => ({
  kind: c.kind as Kind,
  externalId: c.externalId,
  wabaId: c.wabaId,
});

/**
 * Chat leads (A-054, docs/plans/CHAT-LEADS.md): WhatsApp, Messenger and Instagram conversations. Qualified chats
 * become leads through the normal intake; the rest wait in the Messages inbox; replies go out through Meta.
 */
@Injectable()
export class MessagingService {
  private readonly logger = new Logger('Messaging');

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly jobs: JobsService,
    private readonly intake: IntakeService,
    private readonly leads: LeadsService,
    private readonly engagement: EngagementService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Optional() @Inject(MetaClient) private readonly client: MetaClient | null,
    @Optional() @Inject(SECRET_BOX) private readonly box: SecretBox | null,
    @Optional() meta?: MetaService,
  ) {
    this.jobs.register('meta.message', (j) => this.messageJob(j.organizationId!, j.payload));
    meta?.attachChat(this);
  }

  private ready() {
    if (!this.client)
      throw conflict(
        'META_NOT_CONFIGURED',
        'Meta is not configured on this server (META_APP_SECRET)',
      );
    if (!this.box)
      throw conflict('SECRETS_KEY_MISSING', 'Token encryption is not configured (SECRETS_KEY)');
    return { client: this.client, box: this.box };
  }

  // ------------------------------------------------------------- channels
  private present(c: MessagingChannel) {
    const { tokenSealed: _t, ...rest } = c;
    void _t;
    return { ...rest, tokenSet: true };
  }

  private assertManage(p: OrgPrincipal, brandId: string) {
    if (!p.authz.can('integration.manage', { brandId })) throw forbidden();
  }

  listChannels(p: OrgPrincipal, brandId: string) {
    this.assertManage(p, brandId);
    return this.db.tenant(p.organizationId, async (tx) =>
      (
        await tx.messagingChannel.findMany({ where: { brandId }, orderBy: { createdAt: 'asc' } })
      ).map((c) => this.present(c)),
    );
  }

  /** Fields the page needs besides chat: Lead Ads when the same page is connected for leads. */
  private async pageExtraFields(pageId: string) {
    const leadAds = await this.db.system((tx) =>
      tx.metaConnection.findUnique({ where: { pageId }, select: { status: true } }),
    );
    return leadAds ? ['leadgen'] : [];
  }

  async createChannel(p: OrgPrincipal, input: z.infer<typeof MessagingChannelSchema>) {
    this.assertManage(p, input.brandId);
    const { client, box } = this.ready();
    const taken = await this.db.system((tx) =>
      tx.messagingChannel.findUnique({
        where: { kind_externalId: { kind: input.kind, externalId: input.externalId } },
        select: { id: true },
      }),
    );
    if (taken)
      throw conflict(
        'CHANNEL_ALREADY_CONNECTED',
        `This ${LABEL[input.kind]} account is already connected`,
      );
    const r: ChatChannelRef = {
      kind: input.kind,
      externalId: input.externalId,
      wabaId: input.wabaId ?? null,
    };
    try {
      await client.subscribeChat(
        r,
        input.accessToken,
        input.kind === 'MESSENGER' ? await this.pageExtraFields(input.externalId) : [],
      );
    } catch (e) {
      throw badRequest(
        'META_SUBSCRIBE_FAILED',
        `Meta refused the connection: ${(e as Error).message}`,
      );
    }
    return this.db.tenant(p.organizationId, async (tx) => {
      const src = await tx.leadSource.findFirst({
        where: { id: input.sourceId, brandId: input.brandId },
      });
      if (!src) throw badRequest('INVALID_SOURCE', 'Choose a lead source of this brand');
      const c = await tx.messagingChannel.create({
        data: {
          organizationId: p.organizationId,
          brandId: input.brandId,
          kind: input.kind,
          externalId: input.externalId,
          displayName: input.displayName,
          sourceId: input.sourceId,
          wabaId: input.kind === 'WHATSAPP' ? input.wabaId! : null,
          tokenSealed: box.seal(input.accessToken),
          createdById: p.userId,
          createdAt: this.clock.now(),
        },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId: input.brandId,
        actorUserId: p.userId,
        action: 'messaging_channel.created',
        entityType: 'messaging_channel',
        entityId: c.id,
        after: { kind: c.kind, externalId: c.externalId, displayName: c.displayName },
      });
      return this.present(c);
    });
  }

  async updateChannel(
    p: OrgPrincipal,
    id: string,
    input: z.infer<typeof UpdateMessagingChannelSchema>,
  ) {
    const before = await this.db.tenant(p.organizationId, (tx) =>
      tx.messagingChannel.findUnique({ where: { id } }),
    );
    if (!before) throw notFound('Channel');
    this.assertManage(p, before.brandId);
    let sealed: string | undefined;
    if (input.accessToken) {
      const { client, box } = this.ready();
      try {
        await client.subscribeChat(
          ref(before),
          input.accessToken,
          before.kind === 'MESSENGER' ? await this.pageExtraFields(before.externalId) : [],
        );
      } catch (e) {
        throw badRequest(
          'META_SUBSCRIBE_FAILED',
          `Meta refused the new token: ${(e as Error).message}`,
        );
      }
      sealed = box.seal(input.accessToken);
    }
    return this.db.tenant(p.organizationId, async (tx) => {
      if (input.sourceId) {
        const src = await tx.leadSource.findFirst({
          where: { id: input.sourceId, brandId: before.brandId },
        });
        if (!src) throw badRequest('INVALID_SOURCE', 'Choose a lead source of this brand');
      }
      const c = await tx.messagingChannel.update({
        where: { id },
        data: {
          ...(input.status ? { status: input.status } : {}),
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
          ...(sealed ? { tokenSealed: sealed, lastError: null, lastErrorAt: null } : {}),
        },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId: before.brandId,
        actorUserId: p.userId,
        action: 'messaging_channel.updated',
        entityType: 'messaging_channel',
        entityId: id,
        before: {
          status: before.status,
          displayName: before.displayName,
          sourceId: before.sourceId,
        },
        after: {
          status: c.status,
          displayName: c.displayName,
          sourceId: c.sourceId,
          tokenReplaced: !!sealed,
        },
      });
      return this.present(c);
    });
  }

  // ------------------------------------------------------------- settings
  async settings(p: OrgPrincipal, brandId: string) {
    if (!p.authz.can('integration.manage', { brandId }) && !this.inboxBrands(p).has(brandId))
      throw notFound('Brand');
    return this.db.tenant(p.organizationId, async (tx) => {
      const s = await tx.messagingSettings.findUnique({ where: { brandId } });
      if (!s) throw notFound('Messaging settings');
      return { autoQualify: s.autoQualify, keywords: s.keywords };
    });
  }

  async updateSettings(
    p: OrgPrincipal,
    brandId: string,
    input: z.infer<typeof MessagingSettingsSchema>,
  ) {
    this.assertManage(p, brandId);
    return this.db.tenant(p.organizationId, async (tx) => {
      const before = await tx.messagingSettings.findUnique({ where: { brandId } });
      if (!before) throw notFound('Messaging settings');
      const after = await tx.messagingSettings.update({
        where: { brandId },
        data: {
          ...(input.autoQualify !== undefined ? { autoQualify: input.autoQualify } : {}),
          ...(input.keywords ? { keywords: [...new Set(input.keywords)] } : {}),
          updatedById: p.userId,
        },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId,
        actorUserId: p.userId,
        action: 'messaging_settings.updated',
        entityType: 'messaging_settings',
        entityId: after.id,
        before: { autoQualify: before.autoQualify, keywords: before.keywords },
        after: { autoQualify: after.autoQualify, keywords: after.keywords },
      });
      return { autoQualify: after.autoQualify, keywords: after.keywords };
    });
  }

  // -------------------------------------------------------------- webhook
  /** Called by the signed Meta webhook: one idempotent job per inbound chat message. */
  async enqueue(body: unknown): Promise<number> {
    const events = parseChatEvents(body);
    let queued = 0;
    const now = this.clock.now();
    for (const ev of events) {
      // The receiving account decides the organization (cross-organization lookup, like Lead Ads pages).
      const ch = await this.db.system((tx) =>
        tx.messagingChannel.findUnique({
          where: { kind_externalId: { kind: ev.kind, externalId: ev.channelExternalId } },
          select: { id: true, organizationId: true, status: true },
        }),
      );
      if (!ch || ch.status !== 'ACTIVE') continue;
      await this.db.tenant(ch.organizationId, (tx) =>
        this.jobs.enqueue(tx, {
          organizationId: ch.organizationId,
          type: 'meta.message',
          key: `meta.message:${ev.kind}:${ev.messageId}`.slice(0, 250),
          payload: { channelId: ch.id, event: ev as unknown as Record<string, unknown> },
          runAt: now,
        }),
      );
      queued++;
    }
    return queued;
  }

  // ------------------------------------------------------------------ job
  private async messageJob(organizationId: string, payload: unknown) {
    const { channelId, event } = payload as { channelId: string; event: ChatEvent };
    const channel = await this.db.tenant(organizationId, (tx) =>
      tx.messagingChannel.findUnique({ where: { id: channelId } }),
    );
    if (!channel || channel.status !== 'ACTIVE') return;
    const now = this.clock.now();
    const at = event.at ? new Date(event.at) : now;
    const kind = channel.kind as Kind;

    const stored = await this.db.tenant(organizationId, async (tx) => {
      let conv = await tx.conversation.findUnique({
        where: {
          channelId_contactExternalId: { channelId, contactExternalId: event.contactId },
        },
      });
      if (!conv)
        conv = await tx.conversation.create({
          data: {
            organizationId,
            brandId: channel.brandId,
            channelId,
            contactExternalId: event.contactId,
            contactName: event.contactName,
            contactPhone: kind === 'WHATSAPP' ? `+${event.contactId.replace(/\D/g, '')}` : null,
            referral: event.referral ?? undefined,
            firstMessageAt: at,
            lastMessageAt: at,
            lastInboundAt: at,
            createdAt: now,
          },
        });
      const dup = await tx.conversationMessage.findUnique({
        where: {
          conversationId_externalId: { conversationId: conv.id, externalId: event.messageId },
        },
        select: { id: true },
      });
      if (dup) return null;
      await tx.conversationMessage.create({
        data: {
          organizationId,
          conversationId: conv.id,
          direction: 'IN',
          externalId: event.messageId,
          kind: event.type === 'text' ? 'TEXT' : 'MEDIA',
          text: event.text,
          status: 'RECEIVED',
          occurredAt: at,
          createdAt: now,
        },
      });
      conv = await tx.conversation.update({
        where: { id: conv.id },
        data: {
          lastMessageAt: at > conv.lastMessageAt ? at : conv.lastMessageAt,
          lastInboundAt: !conv.lastInboundAt || at > conv.lastInboundAt ? at : conv.lastInboundAt,
          ...(!conv.contactName && event.contactName ? { contactName: event.contactName } : {}),
          ...(!conv.referral && event.referral ? { referral: event.referral } : {}),
        },
      });
      await tx.messagingChannel.update({
        where: { id: channelId },
        data: { lastMessageAt: now, lastError: null, lastErrorAt: null },
      });
      return conv;
    });
    if (!stored) return; // the same message again (webhook retry)
    let conv = stored;

    // Messenger / Instagram send no name with the message: ask the Graph API once.
    if (!conv.contactName && kind !== 'WHATSAPP' && this.client && this.box) {
      const name = await this.client
        .profileName(ref(channel), this.box.open(channel.tokenSealed), event.contactId)
        .catch(() => null);
      if (name)
        conv = await this.db.tenant(organizationId, (tx) =>
          tx.conversation.update({ where: { id: conv.id }, data: { contactName: name } }),
        );
    }

    if (conv.status === 'LEAD') {
      await this.logOnLead(organizationId, conv, kind, event, at, now);
      return;
    }
    if (conv.status === 'DISMISSED') return; // ASSUMED (A-054): stays dismissed; visible under Dismissed.

    // A WhatsApp number that already belongs to a lead of this brand: link instead of asking the rules.
    if (kind === 'WHATSAPP' && conv.contactPhone) {
      const existing = await this.db.tenant(organizationId, async (tx) => {
        const person = await tx.person.findFirst({
          where: { phoneE164: conv.contactPhone, mergedIntoId: null },
        });
        return person
          ? tx.lead.findFirst({
              where: { personId: person.id, brandId: conv.brandId, status: { not: 'MERGED' } },
              orderBy: { createdAt: 'desc' },
              select: { id: true },
            })
          : null;
      });
      if (existing) {
        await this.link(organizationId, conv.id, existing.id, null, 'existing lead');
        return;
      }
    }

    if (STOP_WORDS.test(event.text)) return; // never a lead
    const q = await this.evaluate(organizationId, conv);
    const auto = await this.db.tenant(organizationId, (tx) =>
      tx.messagingSettings.findUnique({
        where: { brandId: conv.brandId },
        select: { autoQualify: true },
      }),
    );
    if (q.qualified && (auto?.autoQualify ?? true))
      await this.convertInternal(organizationId, conv.id, null, {});
  }

  /** Runs the qualification rules over the inbound texts so far and stores the result on the conversation. */
  private evaluate(organizationId: string, conv: Conversation): Promise<Qualification> {
    return this.db.tenant(organizationId, async (tx) => {
      const [settings, courses, msgs] = await Promise.all([
        tx.messagingSettings.findUnique({ where: { brandId: conv.brandId } }),
        tx.course.findMany({
          where: { brandId: conv.brandId, status: 'ACTIVE' },
          select: { id: true, name: true, code: true },
        }),
        tx.conversationMessage.findMany({
          where: { conversationId: conv.id, direction: 'IN' },
          orderBy: { occurredAt: 'asc' },
          select: { text: true },
        }),
      ]);
      const q = qualify({
        texts: msgs.map((m) => m.text ?? ''),
        keywords: settings?.keywords ?? [],
        courses,
        fromAd: !!conv.referral,
      });
      await tx.conversation.update({
        where: { id: conv.id },
        data: { qualification: q as unknown as object },
      });
      return q;
    });
  }

  private async logOnLead(
    organizationId: string,
    conv: Conversation,
    kind: Kind,
    ev: ChatEvent,
    at: Date,
    now: Date,
  ) {
    await this.db.tenant(organizationId, async (tx) => {
      const lead = await tx.lead.findUnique({
        where: { id: conv.leadId! },
        include: { person: true },
      });
      if (!lead) return;
      await recordActivity(tx, {
        lead,
        type: ACTIVITY[kind],
        direction: 'INBOUND',
        actorUserId: null,
        now,
        occurredAt: at,
        body: ev.text,
        provider: PROVIDER[kind],
        providerRef: ev.messageId,
      });
      const optOut = STOP_WORDS.test(ev.text);
      if (optOut && !lead.person.doNotContact)
        await this.engagement.setDnc(
          tx,
          lead.personId,
          lead.id,
          organizationId,
          lead.brandId,
          true,
          `Replied STOP on ${LABEL[kind]}`,
          null,
          now,
        );
      if (lead.ownerId && !optOut)
        await this.notifications.create(tx, {
          organizationId,
          userId: lead.ownerId,
          type: 'MESSAGE_RECEIVED',
          title: `${LABEL[kind]} from ${lead.person.fullName} (${lead.leadNumber})`,
          body: ev.text.slice(0, 200),
          link: `/leads/${lead.id}`,
          dedupKey: `chat:${ev.messageId}`.slice(0, 200),
          now,
        });
    });
  }

  /** Links a conversation to a lead and copies its messages so far into the lead's timeline. */
  private async link(
    organizationId: string,
    conversationId: string,
    leadId: string,
    userId: string | null,
    how: string,
  ) {
    const now = this.clock.now();
    await this.db.tenant(organizationId, async (tx) => {
      const conv = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } });
      if (conv.status === 'LEAD') return;
      const channel = await tx.messagingChannel.findUniqueOrThrow({
        where: { id: conv.channelId },
      });
      const kind = channel.kind as Kind;
      const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
      const msgs = await tx.conversationMessage.findMany({
        where: { conversationId },
        orderBy: { occurredAt: 'asc' },
      });
      for (const m of msgs)
        await recordActivity(tx, {
          lead,
          type: ACTIVITY[kind],
          direction: m.direction === 'IN' ? 'INBOUND' : 'OUTBOUND',
          actorUserId: m.sentById,
          now,
          occurredAt: m.occurredAt,
          body: m.text,
          provider: PROVIDER[kind],
          providerRef: m.externalId,
        });
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          status: 'LEAD',
          leadId,
          convertedById: userId,
          convertedAt: now,
        },
      });
      await this.audit.record(tx, {
        organizationId,
        brandId: conv.brandId,
        actorUserId: userId,
        action: 'conversation.linked',
        entityType: 'conversation',
        entityId: conversationId,
        after: { leadId, how, channel: kind, messages: msgs.length },
      });
    });
  }

  /** Sends the conversation through the normal intake and links the resulting (or existing) lead. */
  private async convertInternal(
    organizationId: string,
    conversationId: string,
    userId: string | null,
    o: z.infer<typeof ConvertConversationSchema>,
  ) {
    const { conv, channel, texts } = await this.db.tenant(organizationId, async (tx) => {
      const conv = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } });
      const channel = await tx.messagingChannel.findUniqueOrThrow({
        where: { id: conv.channelId },
      });
      const texts = (
        await tx.conversationMessage.findMany({
          where: { conversationId, direction: 'IN' },
          orderBy: { occurredAt: 'asc' },
          take: 20,
          select: { text: true },
        })
      ).map((m) => m.text ?? '');
      return { conv, channel, texts };
    });
    const kind = channel.kind as Kind;
    const q = conv.qualification as Qualification | null;
    const referral = conv.referral as Record<string, string> | null;
    const phone = o.phone ?? conv.contactPhone ?? undefined;
    const r = await this.intake.ingest(
      {
        organizationId,
        brandId: conv.brandId,
        channel: kind,
        sourceId: channel.sourceId,
        createdById: userId,
        dedupKey: `chat:${conv.id}`,
        exceptionOnInvalid: false,
        socialContact: kind !== 'WHATSAPP',
        extra: { conversationId: conv.id, chatChannel: kind, chatAccount: channel.displayName },
      },
      {
        name:
          o.name ?? conv.contactName ?? `${LABEL[kind]} user ${conv.contactExternalId.slice(-4)}`,
        phone,
        email: o.email,
        courseId: o.courseId ?? q?.courseId ?? undefined,
        message: `${LABEL[kind]} chat:\n${texts.join('\n')}`.slice(0, 2000),
        receivedAt: conv.firstMessageAt.toISOString(),
        utm_source:
          kind === 'WHATSAPP' ? 'whatsapp' : kind === 'MESSENGER' ? 'facebook' : 'instagram',
        utm_medium: referral ? 'paid_social' : 'chat',
        ...(referral?.source_id || referral?.ad_id
          ? { utm_campaign: referral.source_id ?? referral.ad_id }
          : {}),
      },
    );
    if (!r.leadId)
      throw badRequest(
        'CONVERT_FAILED',
        (r.errors ?? []).map((e) => e.message).join('; ') || 'The lead could not be created',
      );
    await this.link(organizationId, conv.id, r.leadId, userId, r.outcome);
    this.logger.log({ conversationId: conv.id, outcome: r.outcome }, 'Chat converted to lead');
    return { leadId: r.leadId, leadNumber: r.leadNumber, outcome: r.outcome };
  }

  // ---------------------------------------------------------------- inbox
  private inboxBrands(p: OrgPrincipal) {
    const v = p.authz.visibleBrandIds('lead.create');
    return { all: v.all, has: (b: string) => v.all || v.brandIds.includes(b), ids: v.brandIds };
  }

  /** 404 unless the caller may read this conversation (inbox access in its brand, or the linked lead). */
  private async readable(tx: Tx, p: OrgPrincipal, id: string) {
    const conv = await tx.conversation.findUnique({ where: { id } });
    if (!conv) throw notFound('Conversation');
    // Linked chats follow the lead's visibility; inbox chats (not yet leads) are shared within the brand.
    if (conv.leadId) {
      const lead = await this.leads.visibleLead(tx, p, conv.leadId).catch(() => null);
      if (!lead) throw notFound('Conversation');
      return { conv, lead };
    }
    if (!this.inboxBrands(p).has(conv.brandId)) throw notFound('Conversation');
    return { conv, lead: null };
  }

  list(p: OrgPrincipal, q: z.infer<typeof ConversationListQuerySchema>) {
    const b = this.inboxBrands(p);
    if (!b.all && !b.ids.length) throw forbidden();
    if (q.brandId && !b.has(q.brandId)) throw notFound('Brand');
    return this.db.tenant(p.organizationId, async (tx) => {
      let rows: Conversation[];
      const all = await tx.conversation.findMany({
        where: {
          status: q.status,
          ...(q.brandId ? { brandId: q.brandId } : b.all ? {} : { brandId: { in: b.ids } }),
        },
        orderBy: { lastMessageAt: 'desc' },
        take: 100,
      });
      // Linked chats: only those whose lead the caller can see.
      if (q.status === 'LEAD') {
        const ok = await Promise.all(
          all.map((r) =>
            this.leads
              .visibleLead(tx, p, r.leadId!)
              .then(() => true)
              .catch(() => false),
          ),
        );
        rows = all.filter((_, i) => ok[i]);
      } else rows = all;
      const channels = new Map(
        (
          await tx.messagingChannel.findMany({
            where: { id: { in: [...new Set(rows.map((r) => r.channelId))] } },
            select: { id: true, kind: true, displayName: true },
          })
        ).map((c) => [c.id, c]),
      );
      const last = await Promise.all(
        rows.map((r) =>
          tx.conversationMessage.findFirst({
            where: { conversationId: r.id },
            orderBy: { occurredAt: 'desc' },
            select: { text: true, direction: true, occurredAt: true },
          }),
        ),
      );
      const leads = new Map(
        (
          await tx.lead.findMany({
            where: { id: { in: rows.map((r) => r.leadId).filter((x): x is string => !!x) } },
            select: { id: true, leadNumber: true },
          })
        ).map((l) => [l.id, l.leadNumber]),
      );
      return rows.map((r, i) => ({
        ...this.view(r, channels.get(r.channelId)),
        lastMessage: last[i],
        leadNumber: r.leadId ? (leads.get(r.leadId) ?? null) : null,
      }));
    });
  }

  private view(
    r: Conversation,
    channel?: { id: string; kind: string; displayName: string } | null,
  ) {
    const q = r.qualification as Qualification | null;
    return {
      id: r.id,
      brandId: r.brandId,
      channel: channel
        ? { id: channel.id, kind: channel.kind, displayName: channel.displayName }
        : null,
      contactName: r.contactName,
      contactPhone: r.contactPhone,
      status: r.status,
      leadId: r.leadId,
      qualification: q
        ? { qualified: q.qualified, reasons: q.reasons, courseName: q.courseName }
        : null,
      fromAd: !!r.referral,
      firstMessageAt: r.firstMessageAt,
      lastMessageAt: r.lastMessageAt,
      replyWindowOpen:
        !!r.lastInboundAt &&
        this.clock.now().getTime() - r.lastInboundAt.getTime() <= REPLY_WINDOW_MS,
      dismissReason: r.dismissReason,
    };
  }

  get(p: OrgPrincipal, id: string) {
    return this.db.tenant(p.organizationId, async (tx) => {
      const { conv } = await this.readable(tx, p, id);
      return this.detail(tx, conv);
    });
  }

  private async detail(tx: Tx, conv: Conversation) {
    const channel = await tx.messagingChannel.findUnique({
      where: { id: conv.channelId },
      select: { id: true, kind: true, displayName: true },
    });
    const messages = await tx.conversationMessage.findMany({
      where: { conversationId: conv.id },
      orderBy: { occurredAt: 'asc' },
      take: 300,
    });
    const senders = new Map(
      (
        await tx.user.findMany({
          where: { id: { in: messages.map((m) => m.sentById).filter((x): x is string => !!x) } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    return {
      ...this.view(conv, channel),
      messages: messages.map((m) => ({
        id: m.id,
        direction: m.direction,
        text: m.text,
        status: m.status,
        error: m.error,
        at: m.occurredAt,
        sentBy: m.sentById ? (senders.get(m.sentById) ?? null) : null,
      })),
    };
  }

  /** Conversations linked to a lead (lead page). */
  forLead(p: OrgPrincipal, leadId: string) {
    return this.db.tenant(p.organizationId, async (tx) => {
      await this.leads.visibleLead(tx, p, leadId);
      const convs = await tx.conversation.findMany({
        where: { leadId },
        orderBy: { lastMessageAt: 'desc' },
      });
      return Promise.all(convs.map((c) => this.detail(tx, c)));
    });
  }

  async convert(p: OrgPrincipal, id: string, input: z.infer<typeof ConvertConversationSchema>) {
    const conv = await this.db.tenant(
      p.organizationId,
      async (tx) => (await this.readable(tx, p, id)).conv,
    );
    if (!this.inboxBrands(p).has(conv.brandId)) throw forbidden();
    if (conv.status === 'LEAD')
      throw conflict('ALREADY_LEAD', 'This chat is already linked to a lead');
    return this.convertInternal(p.organizationId, conv.id, p.userId, input);
  }

  async dismiss(p: OrgPrincipal, id: string, input: z.infer<typeof DismissConversationSchema>) {
    return this.db.tenant(p.organizationId, async (tx) => {
      const { conv } = await this.readable(tx, p, id);
      if (!this.inboxBrands(p).has(conv.brandId)) throw forbidden();
      if (conv.status !== 'OPEN')
        throw conflict('NOT_IN_INBOX', 'Only chats in the inbox can be dismissed');
      const now = this.clock.now();
      await tx.conversation.update({
        where: { id },
        data: {
          status: 'DISMISSED',
          dismissedById: p.userId,
          dismissedAt: now,
          dismissReason: input.reason,
        },
      });
      await this.audit.record(tx, {
        organizationId: p.organizationId,
        brandId: conv.brandId,
        actorUserId: p.userId,
        action: 'conversation.dismissed',
        entityType: 'conversation',
        entityId: id,
        reason: input.reason,
      });
      return { dismissed: true };
    });
  }

  /** Free-text reply through Meta, within 24 hours of the person's last message. */
  async reply(p: OrgPrincipal, id: string, input: z.infer<typeof ConversationReplySchema>) {
    const now = this.clock.now();
    const { conv, channel, lead } = await this.db.tenant(p.organizationId, async (tx) => {
      const { conv, lead } = await this.readable(tx, p, id);
      if (lead) {
        if (!this.leads.canEdit(p, lead.brandId)) throw forbidden();
        if (lead.person.doNotContact)
          throw conflict('OPTED_OUT', 'This person asked not to be contacted');
      } else if (!this.inboxBrands(p).has(conv.brandId)) throw forbidden();
      const channel = await tx.messagingChannel.findUniqueOrThrow({
        where: { id: conv.channelId },
      });
      return { conv, channel, lead };
    });
    if (channel.status !== 'ACTIVE') throw conflict('CHANNEL_PAUSED', 'This channel is paused');
    if (!conv.lastInboundAt || now.getTime() - conv.lastInboundAt.getTime() > REPLY_WINDOW_MS)
      throw conflict(
        'WINDOW_CLOSED',
        'More than 24 hours have passed since their last message. Meta only allows an approved template now — or wait until they write again.',
      );
    const { client, box } = this.ready();
    let externalId: string | null = null;
    let error: string | null = null;
    try {
      externalId =
        (await client.sendText(
          ref(channel),
          box.open(channel.tokenSealed),
          conv.contactExternalId,
          input.text,
        )) || null;
    } catch (e) {
      error = (e as Error).message.slice(0, 500);
    }
    const kind = channel.kind as Kind;
    const msgId = await this.db.tenant(p.organizationId, async (tx) => {
      const m = await tx.conversationMessage.create({
        data: {
          organizationId: p.organizationId,
          conversationId: conv.id,
          direction: 'OUT',
          externalId,
          kind: 'TEXT',
          text: input.text,
          sentById: p.userId,
          status: error ? 'FAILED' : 'SENT',
          error,
          occurredAt: now,
          createdAt: now,
        },
      });
      if (!error) {
        await tx.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: now } });
        if (lead)
          await recordActivity(tx, {
            lead,
            type: ACTIVITY[kind],
            direction: 'OUTBOUND',
            actorUserId: p.userId,
            now,
            body: input.text,
            provider: PROVIDER[kind],
            providerRef: externalId,
          });
      }
      return m.id;
    });
    if (error)
      throw new AppError(
        HttpStatus.BAD_GATEWAY,
        'SEND_FAILED',
        `${LABEL[kind]} did not accept the message: ${error}`,
      );
    return { id: msgId, sent: true };
  }
}
