import { createHmac } from 'node:crypto';
import { JobsService } from '../src/jobs/jobs.service';
import { MetaClient, SandboxMetaClient } from '../src/leads/meta';
import { SANDBOX_META_APP_SECRET } from '../src/leads/meta.service';
import {
  bearer,
  createOrgFixture,
  createTestContext,
  createUser,
  OrgFixture,
  TestContext,
} from './helpers';

/** Chat leads (A-054): WhatsApp, Messenger and Instagram messages → qualified leads, inbox, replies. */
describe('Chat leads', () => {
  let ctx: TestContext;
  let a: OrgFixture;
  let meta: SandboxMetaClient;
  const t: Record<string, string> = {};
  const id: Record<string, string> = {};
  const src: Record<string, string> = {};
  const WA = '1111100001';
  const WABA = '2222200002';
  const PAGE = '3333300003';
  const IG = '4444400004';
  let n = 0;

  const post = (who: string, url: string, body: object = {}) =>
    ctx.http().post(`/api/v1${url}`).set('Authorization', t[who]).send(body);
  const patch = (who: string, url: string, body: object = {}) =>
    ctx.http().patch(`/api/v1${url}`).set('Authorization', t[who]).send(body);
  const get = (who: string, url: string) =>
    ctx.http().get(`/api/v1${url}`).set('Authorization', t[who]);
  const runJobs = async () => {
    for (let i = 0; i < 3; i++) await ctx.app.get(JobsService).runDue({ workerId: 'test' });
  };
  const hook = async (payload: object, secret = SANDBOX_META_APP_SECRET) => {
    const raw = JSON.stringify(payload);
    const r = await ctx
      .http()
      .post('/api/v1/webhooks/meta')
      .set('content-type', 'application/json')
      .set(
        'x-hub-signature-256',
        `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`,
      )
      .send(raw);
    await runJobs();
    return r;
  };
  const wa = (
    from: string,
    text: string,
    o: { id?: string; name?: string; referral?: object } = {},
  ) => ({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: WA },
              contacts: [{ wa_id: from, profile: { name: o.name ?? 'Riya Menon' } }],
              messages: [
                {
                  from,
                  id: o.id ?? `wamid.${++n}`,
                  timestamp: String(Math.floor(ctx.clock.now().getTime() / 1000)),
                  type: 'text',
                  text: { body: text },
                  ...(o.referral ? { referral: o.referral } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const dm = (object: 'page' | 'instagram', account: string, sender: string, text: string) => ({
    object,
    entry: [
      {
        id: account,
        time: ctx.clock.now().getTime(),
        messaging: [
          {
            sender: { id: sender },
            recipient: { id: account },
            timestamp: ctx.clock.now().getTime(),
            message: { mid: `m.${++n}`, text },
          },
        ],
      },
    ],
  });
  const convOf = (contact: string) =>
    ctx.owner.conversation.findFirstOrThrow({ where: { contactExternalId: contact } });

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await createOrgFixture(ctx.owner, 'chat-a');
    for (const [k, role, scope, brand] of [
      ['admin', 'ORG_ADMIN', 'ORGANIZATION', undefined],
      ['e1', 'SALES_EXECUTIVE', 'TEAM', 'B1'],
      ['e2', 'SALES_EXECUTIVE', 'TEAM', 'B2'],
    ] as const) {
      id[k] = await createUser(ctx.owner, a, `${k}@chat.test`, [
        { role, scope, ...(brand ? { brand } : {}) },
      ]);
      t[k] = await bearer(ctx, `${k}@chat.test`);
    }
    ctx.clock.set(new Date('2026-11-30T05:00:00Z'));
    meta = ctx.app.get(MetaClient) as SandboxMetaClient;
    for (const ch of ['WHATSAPP', 'MESSENGER', 'INSTAGRAM', 'WEBSITE'] as const)
      src[ch] = (
        await ctx.owner.leadSource.findFirstOrThrow({
          where: { brandId: a.brands.B1, channel: ch },
        })
      ).id;
    await ctx.owner.course.create({
      data: {
        organizationId: a.orgId,
        brandId: a.brands.B1,
        code: 'DS',
        name: 'Data Science',
        deliveryMode: 'ONLINE',
        currency: 'INR',
      },
    });
  });
  afterAll(() => ctx.close());

  describe('channels', () => {
    it('connects WhatsApp, Messenger and Instagram; tokens are write-only', async () => {
      const body = {
        brandId: a.brands.B1,
        sourceId: src.WHATSAPP,
        kind: 'WHATSAPP',
        externalId: WA,
        wabaId: WABA,
        displayName: '+91 90000 00001',
        accessToken: 'sandbox-page-token',
      };
      expect((await post('e1', '/messaging-channels', body)).status).toBe(403);
      expect(
        (
          await post('admin', '/messaging-channels', {
            ...body,
            accessToken: 'wrong-token-xxxxxxxxxxx',
          })
        ).body.error.code,
      ).toBe('META_SUBSCRIBE_FAILED');
      const r = await post('admin', '/messaging-channels', body);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ kind: 'WHATSAPP', tokenSet: true });
      expect(JSON.stringify(r.body)).not.toContain('sandbox-page-token');
      expect(meta.subscribed.has(WABA)).toBe(true);
      expect((await post('admin', '/messaging-channels', body)).body.error.code).toBe(
        'CHANNEL_ALREADY_CONNECTED',
      );
      for (const [kind, ext, s] of [
        ['MESSENGER', PAGE, src.MESSENGER],
        ['INSTAGRAM', IG, src.INSTAGRAM],
      ])
        expect(
          (
            await post('admin', '/messaging-channels', {
              brandId: a.brands.B1,
              sourceId: s,
              kind,
              externalId: ext,
              displayName: `${kind} account`,
              accessToken: 'sandbox-page-token',
            })
          ).status,
        ).toBe(201);
      expect(meta.fields.get(PAGE)).toEqual(['messages', 'messaging_referrals']);
      const list = await get('admin', `/messaging-channels?brandId=${a.brands.B1}`);
      expect(list.body).toHaveLength(3);
      expect(JSON.stringify(list.body)).not.toContain('tokenSealed');
    });
  });

  describe('qualification', () => {
    it('a greeting waits in the inbox; a course question turns it into a lead with course and phone', async () => {
      expect((await hook(wa('919812345601', 'Hi'), 'wrong-secret')).status).toBe(401);
      await hook(wa('919812345601', 'Hi'));
      const inbox = await get('e1', '/conversations');
      expect(inbox.body).toHaveLength(1);
      expect(inbox.body[0]).toMatchObject({
        status: 'OPEN',
        contactName: 'Riya Menon',
        contactPhone: '+919812345601',
        channel: { kind: 'WHATSAPP' },
        qualification: { qualified: false },
        replyWindowOpen: true,
        lastMessage: { text: 'Hi', direction: 'IN' },
      });
      expect((await get('e2', '/conversations')).body).toEqual([]); // other brand

      await hook(wa('919812345601', 'What are the fees for Data Science?', { id: 'wamid.fixed' }));
      await hook(wa('919812345601', 'What are the fees for Data Science?', { id: 'wamid.fixed' })); // retry
      const conv = await convOf('919812345601');
      expect(conv.status).toBe('LEAD');
      const lead = await ctx.owner.lead.findUniqueOrThrow({
        where: { id: conv.leadId! },
        include: { person: true, course: true },
      });
      expect(lead.person).toMatchObject({ fullName: 'Riya Menon', phoneE164: '+919812345601' });
      expect(lead.course?.code).toBe('DS');
      const enquiry = await ctx.owner.enquiry.findFirstOrThrow({ where: { leadId: lead.id } });
      expect(enquiry).toMatchObject({
        channel: 'WHATSAPP',
        sourceId: src.WHATSAPP,
        utmMedium: 'chat',
      });
      const acts = await ctx.owner.activity.findMany({
        where: { leadId: lead.id },
        orderBy: { occurredAt: 'asc' },
      });
      expect(acts.map((x) => [x.type, x.direction, x.body])).toEqual([
        ['WHATSAPP', 'INBOUND', 'Hi'],
        ['WHATSAPP', 'INBOUND', 'What are the fees for Data Science?'],
      ]);
      expect(
        await ctx.owner.conversationMessage.count({ where: { conversationId: conv.id } }),
      ).toBe(2);
      expect((await get('e1', '/conversations')).body).toEqual([]); // left the inbox
    });

    it('a number that already has a lead links to it; an ad click qualifies on its own', async () => {
      const key = (await post('admin', '/intake-keys', { sourceId: src.WEBSITE, name: 'web' })).body
        .key;
      const r = await ctx
        .http()
        .post('/api/v1/intake/leads')
        .set('Authorization', `Bearer ${key}`)
        .send({ name: 'Arun Das', phone: '+91 98123 45602' });
      const existing = (
        await ctx.owner.enquiry.findUniqueOrThrow({ where: { id: r.body.reference } })
      ).leadId;
      await hook(wa('919812345602', 'hello'));
      expect((await convOf('919812345602')).leadId).toBe(existing);
      expect(await ctx.owner.lead.count({ where: { brandId: a.brands.B1 } })).toBe(2);

      await hook(
        wa('919812345603', 'hi', {
          name: 'Meera',
          referral: { source_type: 'ad', source_id: '120000111' },
        }),
      );
      const ad = await convOf('919812345603');
      expect(ad.status).toBe('LEAD');
      expect(
        await ctx.owner.enquiry.findFirstOrThrow({ where: { leadId: ad.leadId! } }),
      ).toMatchObject({ utmMedium: 'paid_social', utmCampaign: '120000111' });
    });

    it('Messenger: a lead without a phone, named from the profile; Instagram greeting waits', async () => {
      meta.profiles.set('5550001', 'Kiran Nair');
      await hook(dm('page', PAGE, '5550001', 'Is admission open for DS?'));
      const c = await convOf('5550001');
      expect(c.status).toBe('LEAD');
      const lead = await ctx.owner.lead.findUniqueOrThrow({
        where: { id: c.leadId! },
        include: { person: true },
      });
      expect(lead.person).toMatchObject({ fullName: 'Kiran Nair', phoneE164: null, email: null });
      expect((await ctx.owner.activity.findFirstOrThrow({ where: { leadId: lead.id } })).type).toBe(
        'MESSENGER',
      );

      await hook(dm('instagram', IG, '6660001', 'hey'));
      expect((await convOf('6660001')).status).toBe('OPEN');
      expect((await convOf('6660001')).contactName).toBeNull();
    });

    it('auto-qualify off keeps qualified chats in the inbox, with the reasons', async () => {
      expect(
        (await patch('e1', `/messaging-settings?brandId=${a.brands.B1}`, { autoQualify: false }))
          .status,
      ).toBe(403);
      await patch('admin', `/messaging-settings?brandId=${a.brands.B1}`, { autoQualify: false });
      await hook(wa('919812345604', 'Need syllabus please'));
      const c = (await get('e1', '/conversations')).body.find(
        (x: { contactPhone: string }) => x.contactPhone === '+919812345604',
      );
      expect(c).toMatchObject({
        status: 'OPEN',
        qualification: { qualified: true, reasons: ['keywords: syllabus'] },
      });
      await patch('admin', `/messaging-settings?brandId=${a.brands.B1}`, { autoQualify: true });
      expect((await get('e1', `/messaging-settings?brandId=${a.brands.B1}`)).body.autoQualify).toBe(
        true,
      );
    });
  });

  describe('inbox actions', () => {
    it('convert by hand (with corrections) and dismiss', async () => {
      const ig = await convOf('6660001');
      expect((await post('e2', `/conversations/${ig.id}/convert`, {})).status).toBe(404);
      const r = await post('e1', `/conversations/${ig.id}/convert`, {
        name: 'Ananya Pillai',
        phone: '+91 98123 45605',
      });
      expect(r.status).toBe(201);
      const lead = await ctx.owner.lead.findUniqueOrThrow({
        where: { id: r.body.leadId },
        include: { person: true },
      });
      expect(lead.person).toMatchObject({ fullName: 'Ananya Pillai', phoneE164: '+919812345605' });
      expect((await post('e1', `/conversations/${ig.id}/convert`, {})).body.error.code).toBe(
        'ALREADY_LEAD',
      );

      const other = await convOf('919812345604');
      expect(
        (await post('e1', `/conversations/${other.id}/dismiss`, { reason: 'Job seeker' })).status,
      ).toBe(201);
      expect(
        (await post('e1', `/conversations/${other.id}/dismiss`, { reason: 'again' })).body.error
          .code,
      ).toBe('NOT_IN_INBOX');
      expect((await get('e1', '/conversations?status=DISMISSED')).body[0]).toMatchObject({
        dismissReason: 'Job seeker',
      });
      // A later message stays with the dismissed chat.
      await hook(wa('919812345604', 'Fees?'));
      expect((await convOf('919812345604')).status).toBe('DISMISSED');
    });
  });

  describe('replies', () => {
    it('replies inside the 24-hour window go out and reach the timeline; failures are recorded', async () => {
      const c = await convOf('919812345601');
      ctx.clock.set(new Date('2026-11-30T05:10:00Z'));
      const r = await post('admin', `/conversations/${c.id}/reply`, {
        text: 'Fees are ₹45,000. Shall I call?',
      });
      expect(r.status).toBe(201);
      expect(meta.texts.at(-1)).toEqual({
        kind: 'WHATSAPP',
        from: WA,
        to: '919812345601',
        text: 'Fees are ₹45,000. Shall I call?',
      });
      expect(
        await ctx.owner.activity.count({
          where: { leadId: c.leadId!, direction: 'OUTBOUND', type: 'WHATSAPP' },
        }),
      ).toBe(1);
      // Executives who cannot see the lead cannot read or answer the linked chat.
      expect((await post('e1', `/conversations/${c.id}/reply`, { text: 'hi' })).status).toBe(404);

      ctx.clock.set(new Date('2026-11-30T05:11:00Z'));
      meta.failSend = 1;
      const f = await post('admin', `/conversations/${c.id}/reply`, { text: 'Second try' });
      expect(f.status).toBe(502);
      expect(f.body.error.code).toBe('SEND_FAILED');
      expect(
        await ctx.owner.conversationMessage.findFirstOrThrow({
          where: { conversationId: c.id, status: 'FAILED' },
        }),
      ).toMatchObject({ text: 'Second try', direction: 'OUT' });
      const detail = await get('admin', `/leads/${c.leadId}/conversations`);
      expect(detail.body[0].messages.map((m: { direction: string }) => m.direction)).toEqual([
        'IN',
        'IN',
        'OUT',
        'OUT',
      ]);
    });

    it('after 24 hours a free-text reply is refused; STOP opts the person out', async () => {
      const c = await convOf('919812345601');
      ctx.clock.set(new Date('2026-12-01T06:00:00Z'));
      expect(
        (await post('admin', `/conversations/${c.id}/reply`, { text: 'Still there?' })).body.error
          .code,
      ).toBe('WINDOW_CLOSED');
      await hook(wa('919812345601', 'STOP'));
      const p = await ctx.owner.person.findFirstOrThrow({ where: { phoneE164: '+919812345601' } });
      expect(p.doNotContact).toBe(true);
      expect(
        (await post('admin', `/conversations/${c.id}/reply`, { text: 'ok' })).body.error.code,
      ).toBe('OPTED_OUT');
    });

    it('a paused channel receives nothing', async () => {
      const ch = await ctx.owner.messagingChannel.findFirstOrThrow({ where: { kind: 'WHATSAPP' } });
      await patch('admin', `/messaging-channels/${ch.id}`, { status: 'PAUSED' });
      const before = await ctx.owner.conversationMessage.count();
      await hook(wa('919812345699', 'Admission?'));
      expect(await ctx.owner.conversationMessage.count()).toBe(before);
      await expect(
        ctx.owner.$executeRawUnsafe(`UPDATE conversation_messages SET text = 'x'`),
      ).rejects.toThrow(); // append-only
    });
  });
});
