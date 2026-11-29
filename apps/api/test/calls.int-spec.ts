import { createHmac } from 'node:crypto';
import { CallsService } from '../src/calls/calls.service';
import { RecordingStorage, SandboxRecordingStorage } from '../src/calls/storage';
import {
  ProviderRegistry,
  SandboxTelephonyProvider,
  SANDBOX_TELEPHONY_SECRET,
} from '../src/engagement/providers';
import { JobsService } from '../src/jobs/jobs.service';
import {
  bearer,
  createOrgFixture,
  createTestContext,
  createUser,
  OrgFixture,
  TestContext,
} from './helpers';

/** Cloud telephony, call recording and AI call analysis (A-055), on the labelled sandboxes. */
describe('Call recording and analysis', () => {
  let ctx: TestContext;
  let a: OrgFixture;
  let tel: SandboxTelephonyProvider;
  let store: SandboxRecordingStorage;
  const t: Record<string, string> = {};
  const id: Record<string, string> = {};
  let leadId = '';
  let courseId = '';
  let firstActivity = '';
  const PROVIDER = 'sandbox-telephony';
  const BRAND_NO = '+914440000001';
  const E1_PHONE = '+919800000001';

  const post = (who: string, url: string, body: object = {}) =>
    ctx.http().post(`/api/v1${url}`).set('Authorization', t[who]).send(body);
  const patch = (who: string, url: string, body: object = {}) =>
    ctx.http().patch(`/api/v1${url}`).set('Authorization', t[who]).send(body);
  const get = (who: string, url: string) =>
    ctx.http().get(`/api/v1${url}`).set('Authorization', t[who]);
  const runJobs = async () => {
    for (let i = 0; i < 4; i++) await ctx.app.get(JobsService).runDue({ workerId: 'test' });
  };
  const signed = (path: string, payload: object, secret = SANDBOX_TELEPHONY_SECRET) => {
    const raw = JSON.stringify(payload);
    return ctx
      .http()
      .post(`/api/v1/webhooks/telephony/${path}`)
      .set('content-type', 'application/json')
      .set('x-sandbox-signature', createHmac('sha256', secret).update(raw).digest('hex'))
      .send(raw);
  };
  const ended = (o: Record<string, unknown>) =>
    signed(PROVIDER, {
      event: 'call.ended',
      direction: 'OUT',
      customerPhone: '+919812300001',
      agentPhone: E1_PHONE,
      startedAt: ctx.clock.now().toISOString(),
      durationSec: 300,
      status: 'ANSWERED',
      consentAnnounced: true,
      ...o,
    });

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await createOrgFixture(ctx.owner, 'calls-a');
    for (const [k, role, scope, brand] of [
      ['admin', 'ORG_ADMIN', 'ORGANIZATION', undefined],
      ['leader', 'TEAM_LEADER', 'TEAM', 'B1'],
      ['e1', 'SALES_EXECUTIVE', 'TEAM', 'B1'],
      ['e2', 'SALES_EXECUTIVE', 'TEAM', 'B2'],
    ] as const) {
      id[k] = await createUser(ctx.owner, a, `${k}@calls.test`, [
        { role, scope, ...(brand ? { brand } : {}) },
      ]);
      t[k] = await bearer(ctx, `${k}@calls.test`);
    }
    await ctx.owner.user.update({ where: { id: id.e1 }, data: { phone: E1_PHONE } });
    ctx.clock.set(new Date('2026-11-30T05:00:00Z'));
    tel = ctx.app.get(ProviderRegistry).telephony as SandboxTelephonyProvider;
    store = ctx.app.get(RecordingStorage) as SandboxRecordingStorage;
    courseId = (
      await ctx.owner.course.create({
        data: {
          organizationId: a.orgId,
          brandId: a.brands.B1,
          code: 'DS',
          name: 'Data Science',
          deliveryMode: 'ONLINE',
          currency: 'INR',
        },
      })
    ).id;
    const src = await ctx.owner.leadSource.findFirstOrThrow({
      where: { brandId: a.brands.B1, channel: 'WEBSITE' },
    });
    const key = (await post('admin', '/intake-keys', { sourceId: src.id, name: 'web' })).body.key;
    const r = await ctx
      .http()
      .post('/api/v1/intake/leads')
      .set('Authorization', `Bearer ${key}`)
      .send({ name: 'Riya Menon', phone: '+91 98123 00001' });
    leadId = (await ctx.owner.enquiry.findUniqueOrThrow({ where: { id: r.body.reference } }))
      .leadId;
    await post('admin', `/leads/${leadId}/assign`, { userId: id.e1, reason: 'Test' });
  });
  afterAll(() => ctx.close());

  it('settings: recording and analysis are off until an administrator switches them on', async () => {
    const s = await get('e1', `/telephony-settings?brandId=${a.brands.B1}`);
    expect(s.body).toMatchObject({
      recordingEnabled: false,
      analysisEnabled: false,
      retentionDays: 365,
      consentText: 'This call may be recorded for quality and training purposes.',
      capabilities: {
        telephony: PROVIDER,
        storage: 'sandbox',
        speechToText: 'sandbox-stt',
        analyzer: 'sandbox',
      },
    });
    expect(s.body.qualityRubric).toHaveLength(7);
    expect(
      (await patch('e1', `/telephony-settings?brandId=${a.brands.B1}`, { recordingEnabled: true }))
        .status,
    ).toBe(403);
    const on = await patch('admin', `/telephony-settings?brandId=${a.brands.B1}`, {
      recordingEnabled: true,
      analysisEnabled: true,
      inboundNumbers: [BRAND_NO],
      fallbackNumber: '+919800000099',
    });
    expect(on.status).toBe(200);
    expect(
      (
        await patch('admin', `/telephony-settings?brandId=${a.brands.B2}`, {
          inboundNumbers: [BRAND_NO],
        })
      ).body.error.code,
    ).toBe('NUMBER_IN_USE');
  });

  it('click-to-call → call ended → logged once, recorded, analysed; the owner is notified', async () => {
    const d = await post('e1', `/leads/${leadId}/calls/dial`);
    expect(d.status).toBe(201);
    expect(d.body.recording).toBe(true);
    expect(tel.dials.at(-1)).toMatchObject({
      agentPhone: E1_PHONE,
      customerPhone: '+919812300001',
      record: true,
      consentText: expect.stringMatching(/may be recorded/),
    });
    const session = await ctx.owner.callSession.findUniqueOrThrow({
      where: { id: d.body.sessionId },
    });
    tel.recordings.set(
      'r1',
      Buffer.from(
        'SANDBOX-AUDIO:Executive: Good morning, greeting from the admissions team. Student: I want to join Data Science but the fee is high. Executive: the fees can be paid in instalments. Next step: counselling on Friday.',
      ),
    );
    const payload = {
      callId: 'call-1',
      clientRef: session.clientRef,
      recordingUrl: 'sandbox://r1',
    };
    expect((await ended(payload)).body).toEqual({ accepted: true });
    expect((await ended(payload)).status).toBe(200); // provider retry
    expect((await signed(PROVIDER, { event: 'call.ended' }, 'wrong')).status).toBe(401);
    expect((await signed('other-provider', { event: 'call.ended' })).status).toBe(404);
    await runJobs();

    const acts = await ctx.owner.activity.findMany({ where: { leadId, type: 'CALL' } });
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({
      direction: 'OUTBOUND',
      outcome: 'CONNECTED',
      durationSec: 300,
      actorUserId: id.e1,
      provider: PROVIDER,
      providerRef: 'call-1',
    });
    firstActivity = acts[0].id;
    expect((await ctx.owner.slaInstance.findFirstOrThrow({ where: { leadId } })).state).toBe(
      'RESOLVED',
    );
    const rec = await ctx.owner.callRecording.findUniqueOrThrow({
      where: { activityId: firstActivity },
    });
    expect(rec).toMatchObject({ consentAnnounced: true, contentType: 'audio/mpeg' });
    expect(rec.storageKey).toMatch(
      new RegExp(`^${a.orgId}/${a.brands.B1}/2026/11/${firstActivity}\\.mp3$`),
    );
    expect(rec.deleteAfter.toISOString()).toBe('2027-11-30T05:00:00.000Z');
    expect(store.objects.has(rec.storageKey!)).toBe(true);

    const an = await ctx.owner.callAnalysis.findUniqueOrThrow({
      where: { activityId: firstActivity },
    });
    expect(an).toMatchObject({
      status: 'DONE',
      userId: id.e1,
      sttProvider: 'sandbox-stt',
      model: 'sandbox',
    });
    expect(an.summary).toMatch(/^\[SANDBOX\] Student asked about Data Science/);
    expect(an.suggestions).toMatchObject({ courseId, interestLevel: 'HOT', objections: ['FEES'] });
    expect(an.qualityScore).toBe(43); // greeting, fees, next step of 7 criteria
    expect(await ctx.owner.leadEvent.count({ where: { leadId, type: 'CALL_SUMMARY' } })).toBe(1);
    expect(
      await ctx.owner.notification.count({ where: { userId: id.e1, type: 'CALL_ANALYSED' } }),
    ).toBe(1);
  });

  it('lead page, playback (audited) and scope', async () => {
    const list = await get('e1', `/leads/${leadId}/call-records`);
    expect(list.body[0]).toMatchObject({
      activityId: firstActivity,
      direction: 'OUTBOUND',
      by: 'e1',
      recording: { available: true },
      analysis: { status: 'DONE', qualityScore: 43 },
    });
    expect(list.body[0].analysis.quality.criteria).toHaveLength(7);
    expect((await get('e2', `/leads/${leadId}/call-records`)).status).toBe(404);
    const play = await get('e1', `/calls/${firstActivity}/recording`).buffer(true);
    expect(play.status).toBe(200);
    expect(play.headers['content-type']).toMatch(/audio\/mpeg/);
    expect((await get('e2', `/calls/${firstActivity}/recording`)).status).toBe(404);
    expect(await ctx.owner.auditLog.count({ where: { action: 'call_recording.played' } })).toBe(1);
  });

  it('apply: the checked suggestions go through the normal lead, qualification and task rules', async () => {
    const an = await ctx.owner.callAnalysis.findUniqueOrThrow({
      where: { activityId: firstActivity },
    });
    expect(
      (await post('e2', `/call-analyses/${an.id}/apply`, { interestLevel: 'HOT' })).status,
    ).toBe(404);
    const r = await post('e1', `/call-analyses/${an.id}/apply`, {
      courseId,
      interestLevel: 'HOT',
      followUp: {
        type: 'COUNSELLING',
        dueAt: '2026-12-04T05:00:00Z',
        title: 'Counselling session',
      },
    });
    expect(r.status).toBe(201);
    expect(r.body.applied).toEqual(['course', 'qualification', 'task']);
    expect((await ctx.owner.lead.findUniqueOrThrow({ where: { id: leadId } })).courseId).toBe(
      courseId,
    );
    expect(
      await ctx.owner.leadQualification.findUniqueOrThrow({ where: { leadId } }),
    ).toMatchObject({
      interestLevel: 'HOT',
      objections: 'From call: fees',
    });
    expect(await ctx.owner.task.count({ where: { leadId, type: 'COUNSELLING' } })).toBe(1);
  });

  it('no analysis without the announcement; nothing stored when recording is off', async () => {
    tel.recordings.set('r2', Buffer.from('SANDBOX-AUDIO:short call'));
    await ended({
      callId: 'call-2',
      clientRef: null,
      businessNumber: BRAND_NO,
      recordingUrl: 'sandbox://r2',
      consentAnnounced: false,
      durationSec: 40,
    });
    await runJobs();
    const a2 = await ctx.owner.activity.findFirstOrThrow({ where: { providerRef: 'call-2' } });
    expect(await ctx.owner.callRecording.count({ where: { activityId: a2.id } })).toBe(1);
    expect(await ctx.owner.callAnalysis.count({ where: { activityId: a2.id } })).toBe(0);

    await patch('admin', `/telephony-settings?brandId=${a.brands.B1}`, { recordingEnabled: false });
    await ended({
      callId: 'call-3',
      clientRef: null,
      businessNumber: BRAND_NO,
      recordingUrl: 'sandbox://r2',
      status: 'NO_ANSWER',
      durationSec: 0,
    });
    await runJobs();
    const a3 = await ctx.owner.activity.findFirstOrThrow({ where: { providerRef: 'call-3' } });
    expect(a3.outcome).toBe('NO_ANSWER');
    expect(await ctx.owner.callRecording.count({ where: { activityId: a3.id } })).toBe(0);
    await patch('admin', `/telephony-settings?brandId=${a.brands.B1}`, { recordingEnabled: true });
  });

  it('incoming calls: the owner answers a known caller; an unknown caller becomes a lead', async () => {
    const known = await signed(`${PROVIDER}/route`, {
      callId: 'in-1',
      from: '+919812300001',
      to: BRAND_NO,
    });
    expect(known.body).toEqual({
      connectTo: E1_PHONE,
      record: true,
      consentText: expect.any(String),
    });
    const unknown = await signed(`${PROVIDER}/route`, {
      callId: 'in-2',
      from: '+919812399999',
      to: BRAND_NO,
    });
    expect(unknown.body.connectTo).toBe('+919800000099');
    await ended({
      callId: 'in-2',
      clientRef: null,
      direction: 'IN',
      customerPhone: '+919812399999',
      businessNumber: BRAND_NO,
      agentPhone: null,
      recordingUrl: null,
      durationSec: 95,
    });
    await runJobs();
    const p = await ctx.owner.person.findFirstOrThrow({ where: { phoneE164: '+919812399999' } });
    expect(p.fullName).toBe('Caller +919812399999');
    const lead = await ctx.owner.lead.findFirstOrThrow({ where: { personId: p.id } });
    expect(await ctx.owner.enquiry.findFirstOrThrow({ where: { leadId: lead.id } })).toMatchObject({
      channel: 'CALL',
    });
    expect(
      await ctx.owner.activity.findFirstOrThrow({ where: { leadId: lead.id, type: 'CALL' } }),
    ).toMatchObject({ direction: 'INBOUND', durationSec: 95 });
  });

  it('coaching report: call quality per executive in the leader’s scope', async () => {
    const r = await get('leader', '/reports/call-quality?from=2026-11-01&to=2026-11-30');
    expect(r.status).toBe(200);
    expect(r.body.totals).toMatchObject({ calls: 1, avgScore: 43, talkMinutes: 5 });
    expect(r.body.executives[0]).toMatchObject({ key: id.e1, label: 'e1', calls: 1, avgScore: 43 });
    expect(r.body.totals.objections).toEqual([{ objection: 'FEES', count: 1 }]);
    expect(r.body.totals.criteria.find((c: { key: string }) => c.key === 'greeting').metPct).toBe(
      100,
    );
    // Executives see only their own calls (like every report).
    expect(
      (await get('e1', '/reports/call-quality?from=2026-11-01&to=2026-11-30')).body.totals.calls,
    ).toBe(1);
    expect(
      (await get('e2', '/reports/call-quality?from=2026-11-01&to=2026-11-30')).body.totals.calls,
    ).toBe(0);
  });

  it('retention: audio and transcript are deleted after 12 months; the summary stays on the lead', async () => {
    const rec = await ctx.owner.callRecording.findUniqueOrThrow({
      where: { activityId: firstActivity },
    });
    ctx.clock.set(new Date('2027-12-01T00:00:00Z'));
    const r = await ctx.app.get(CallsService).purgeExpired();
    expect(r.deleted).toBe(2);
    expect(store.objects.has(rec.storageKey!)).toBe(false);
    expect(
      await ctx.owner.callRecording.findUniqueOrThrow({ where: { id: rec.id } }),
    ).toMatchObject({
      storageKey: null,
      deletedAt: expect.any(Date),
    });
    expect(
      await ctx.owner.callAnalysis.findUniqueOrThrow({ where: { activityId: firstActivity } }),
    ).toMatchObject({
      transcript: null,
      status: 'DELETED',
      summary: expect.stringMatching(/SANDBOX/),
    });
    t.e1 = await bearer(ctx, 'e1@calls.test'); // a year later: sign in again
    expect((await get('e1', `/calls/${firstActivity}/recording`)).body.error.code).toBe(
      'RECORDING_DELETED',
    );
    expect(await ctx.owner.leadEvent.count({ where: { leadId, type: 'CALL_SUMMARY' } })).toBe(1);
  });
});
