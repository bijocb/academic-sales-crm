import { AssistantTools } from '../src/assistant/tools';
import { AuthService } from '../src/auth/auth.service';
import type { OrgPrincipal } from '../src/auth/principal';
import { Db } from '../src/db/db.service';
import { InsightsService } from '../src/insights/insights.service';
import { ReportsService } from '../src/reports/reports.service';
import {
  bearer,
  createOrgFixture,
  createTestContext,
  createUser,
  OrgFixture,
  TestContext,
} from './helpers';

/** MQL report (A-053): a lead entering Qualified or any later stage for the first time. */
describe('MQL report', () => {
  let ctx: TestContext;
  let a: OrgFixture;
  const t: Record<string, string> = {};
  const id: Record<string, string> = {};
  const lead: Record<string, string> = {};
  let key = '';
  let campaign = '';

  const post = (who: string, url: string, body: object = {}) =>
    ctx.http().post(`/api/v1${url}`).set('Authorization', t[who]).send(body);
  const get = (who: string, url: string) =>
    ctx.http().get(`/api/v1${url}`).set('Authorization', t[who]);
  const newLead = async (k: string, phone: string, owner: string, withCampaign: boolean) => {
    const r = await ctx
      .http()
      .post('/api/v1/intake/leads')
      .set('Authorization', `Bearer ${key}`)
      .send({ name: `Student ${k}`, phone, ...(withCampaign ? { campaignId: campaign } : {}) });
    lead[k] = (
      await ctx.owner.enquiry.findUniqueOrThrow({ where: { id: r.body.reference } })
    ).leadId;
    await post('admin', `/leads/${lead[k]}/assign`, { userId: id[owner], reason: 'Test' });
  };
  // Stage history fixture (the pipeline rules are tested elsewhere; here only the record matters).
  const move = (k: string, to: string, at: string, direction = 'FORWARD') =>
    ctx.owner.leadStageHistory.create({
      data: {
        organizationId: a.orgId,
        brandId: a.brands.B1,
        leadId: lead[k],
        fromStage: 'CONTACTED',
        toStage: to,
        direction,
        occurredAt: new Date(at),
      },
    });
  const NOV = 'from=2026-11-01&to=2026-11-30';

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await createOrgFixture(ctx.owner, 'mql-a');
    for (const [k, role, scope] of [
      ['admin', 'ORG_ADMIN', 'ORGANIZATION'],
      ['leader', 'TEAM_LEADER', 'TEAM'],
      ['e1', 'SALES_EXECUTIVE', 'TEAM'],
      ['e2', 'SALES_EXECUTIVE', 'TEAM'],
    ] as const) {
      id[k] = await createUser(ctx.owner, a, `${k}@mql.test`, [
        { role, scope, ...(scope === 'TEAM' ? { brand: 'B1' } : {}) },
      ]);
      t[k] = await bearer(ctx, `${k}@mql.test`);
    }
    const src = await ctx.owner.leadSource.findFirstOrThrow({
      where: { brandId: a.brands.B1, channel: 'WEBSITE' },
    });
    key = (await post('admin', '/intake-keys', { sourceId: src.id, name: 'web' })).body.key;
    campaign = (
      await post('admin', '/campaigns', { brandId: a.brands.B1, sourceId: src.id, name: 'Diwali' })
    ).body.id;
    await post('admin', '/ad-spend', {
      campaignId: campaign,
      month: '2026-11',
      amountMinor: 1_000_000,
    });

    ctx.clock.set(new Date('2026-10-20T05:00:00Z'));
    await newLead('L0', '+91 98200 00100', 'e1', true);
    ctx.clock.set(new Date('2026-11-10T05:00:00Z'));
    await newLead('L1', '+91 98200 00101', 'e1', true);
    await newLead('L2', '+91 98200 00102', 'e1', true);
    await newLead('L3', '+91 98200 00103', 'e2', true);
    await newLead('L4', '+91 98200 00104', 'e2', false);

    await move('L0', 'QUALIFIED', '2026-10-22T06:00:00Z'); // MQL in October
    await move('L0', 'INTERESTED', '2026-11-15T06:00:00Z'); // not again in November
    await move('L1', 'QUALIFIED', '2026-11-12T06:00:00Z');
    await move('L2', 'CONTACTED', '2026-11-12T06:00:00Z'); // not an MQL
    await move('L3', 'INTERESTED', '2026-11-13T06:00:00Z'); // skipped Qualified: still an MQL
    await move('L4', 'QUALIFIED', '2026-11-16T06:00:00Z');
    await move('L4', 'CONTACTED', '2026-11-17T06:00:00Z', 'BACKWARD');
    await move('L4', 'QUALIFIED', '2026-11-20T06:00:00Z'); // counted once

    // L1 became a confirmed admission.
    const course = await ctx.owner.course.create({
      data: {
        organizationId: a.orgId,
        brandId: a.brands.B1,
        code: 'DS',
        name: 'Data Science',
        deliveryMode: 'ONLINE',
        currency: 'INR',
      },
    });
    const l1 = await ctx.owner.lead.findUniqueOrThrow({ where: { id: lead.L1 } });
    const student = await ctx.owner.student.create({
      data: {
        organizationId: a.orgId,
        personId: l1.personId,
        legalName: 'Student L1',
        createdAt: new Date('2026-11-25T05:00:00Z'),
      },
    });
    await ctx.owner.admission.create({
      data: {
        organizationId: a.orgId,
        brandId: a.brands.B1,
        leadId: lead.L1,
        studentId: student.id,
        courseId: course.id,
        status: 'CONFIRMED',
        admissionNumber: 'B1-ADM-0001',
        confirmedAt: new Date('2026-11-25T05:00:00Z'),
        createdAt: new Date('2026-11-25T05:00:00Z'),
      },
    });
    ctx.clock.set(new Date('2026-11-30T10:00:00Z'));
  });
  afterAll(() => ctx.close());

  it('counts each lead once, at its first entry to Qualified or later', async () => {
    const r = await get('admin', `/reports/mql?${NOV}`);
    expect(r.status).toBe(200);
    expect(r.body.totals).toMatchObject({
      leadsCreated: 4, // L1–L4 created in November
      leadsCreatedNowMql: 3, // L1, L3, L4
      mqlRatePct: 75,
      mqls: 3,
      admitted: 1,
      mqlToAdmissionPct: 33.3,
    });
    expect(r.body.previous).toEqual({ from: '2026-10-02', to: '2026-10-31', mqls: 1 });
    // Ad spend ₹10,000 over 3 MQLs.
    expect(r.body.totals.cost).toEqual([
      { currency: 'INR', spendMinor: 1000000, perMqlMinor: 333333 },
    ]);
    expect(r.body.trend.granularity).toBe('day');
    expect(r.body.trend.points).toHaveLength(30);
    const on = (d: string) => r.body.trend.points.find((p: { date: string }) => p.date === d).mqls;
    expect([on('2026-11-12'), on('2026-11-13'), on('2026-11-16'), on('2026-11-20')]).toEqual([
      1, 1, 1, 0,
    ]);
    expect(r.body.definition).toMatch(/Qualified stage, or any later stage/);
  });

  it('breaks down by campaign (with cost per MQL), executive, source, course and brand', async () => {
    const b = (await get('admin', `/reports/mql?${NOV}`)).body.breakdowns;
    const diwali = b.campaign.find((x: { label: string }) => x.label === 'Diwali');
    expect(diwali).toMatchObject({
      leadsCreated: 3,
      mqls: 2,
      admitted: 1,
      mqlToAdmissionPct: 50,
      cost: [{ currency: 'INR', spendMinor: 1000000, perMqlMinor: 500000 }],
    });
    expect(b.campaign.find((x: { key: string }) => x.key === 'none')).toMatchObject({
      label: 'Not set',
      mqls: 1,
    });
    const exec = Object.fromEntries(
      b.executive.map((x: { key: string; mqls: number }) => [x.key, x.mqls]),
    );
    expect(exec).toEqual({ [id.e1]: 1, [id.e2]: 2 });
    expect(b.source[0]).toMatchObject({ mqls: 3, leadsCreated: 4 });
    expect(b.brand).toEqual([expect.objectContaining({ key: a.brands.B1, mqls: 3 })]);
    expect(b.course[0].key).toBe('none'); // no course chosen on these leads
  });

  it('weekly trend for long periods; team scope hides brand-wide cost; executives only see their own', async () => {
    const long = (await get('admin', '/reports/mql?from=2026-09-01&to=2026-11-30')).body;
    expect(long.trend.granularity).toBe('week');
    expect(long.trend.points[0].date).toBe('2026-08-31'); // Monday
    expect(long.totals.mqls).toBe(4); // L0 in October too

    const team = (await get('leader', `/reports/mql?${NOV}`)).body;
    expect(team.totals.mqls).toBe(3);
    expect(team.totals.cost).toEqual([]);
    expect(team.breakdowns.campaign.every((x: { cost?: unknown }) => !x.cost)).toBe(true);

    const own = await get('e2', `/reports/mql?${NOV}&mine=true`);
    expect(own.status).toBe(200);
    expect(own.body.totals.mqls).toBe(2);
    expect(
      (await get('admin', `/reports/mql?${NOV}&brandId=${a.brands.B2}`)).body.totals.mqls,
    ).toBe(0);
  });

  it('CSV export (audited) and the assistant tool', async () => {
    const csv = await get('admin', `/reports/export?${NOV}&report=mql`);
    expect(csv.status).toBe(200);
    expect(csv.text.split('\r\n')[0]).toBe(
      '"Dimension","Name","Leads created","Of which now MQL","MQL rate %","MQLs","MQLs with confirmed admission","MQL to admission %","Ad spend (minor)","Cost per MQL (minor)"',
    );
    expect(csv.text).toContain(
      '"total","All","4","3","75","3","1","33.3","INR 1000000","INR 333333"',
    );
    expect(csv.text).toContain('"campaign","Diwali","3","2"');
    expect(
      await ctx.owner.auditLog.count({
        where: { action: 'report.exported', after: { path: ['report'], equals: 'mql' } },
      }),
    ).toBe(1);

    const tools = new AssistantTools(
      ctx.app.get(Db),
      ctx.app.get(ReportsService),
      ctx.app.get(InsightsService),
    );
    const leader = (await ctx.app.get(AuthService).authenticate(t.leader.slice(7))) as OrgPrincipal;
    const m = (await tools.run(leader, 'get_mql', {
      from: '2026-11-01',
      to: '2026-11-30',
      brandId: null,
      teamId: null,
    })) as { totals: { mqls: number } };
    expect(m.totals.mqls).toBe(3);
  });
});
