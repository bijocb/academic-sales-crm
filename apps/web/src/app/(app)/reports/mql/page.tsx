'use client';
import { useState } from 'react';
import {
  Card,
  ErrorText,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  useLoad,
} from '@/components/ui';
import { ReportTabs } from '@/components/report-tabs';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { query, thisMonth } from '@/lib/reports';
import { useSession } from '@/lib/session';
import type { Brand, Team } from '@/lib/types';

interface Cost {
  currency: string;
  spendMinor: number;
  perMqlMinor: number | null;
}
interface Figures {
  leadsCreated: number;
  leadsCreatedNowMql: number;
  mqlRatePct: number | null;
  mqls: number;
  admitted: number;
  mqlToAdmissionPct: number | null;
  cost?: Cost[];
}
interface Row extends Figures {
  key: string;
  label: string;
}
interface MqlReport {
  from: string;
  to: string;
  timezone: string;
  definition: string;
  dateBasis: Record<string, string>;
  attribution: string;
  totals: Figures & { cost: Cost[] };
  previous: { from: string; to: string; mqls: number };
  trend: { granularity: 'day' | 'week'; points: Array<{ date: string; mqls: number }> };
  breakdowns: Record<'source' | 'campaign' | 'course' | 'brand' | 'executive', Row[]>;
}

const BY = [
  ['source', 'Source'],
  ['campaign', 'Campaign'],
  ['course', 'Course'],
  ['brand', 'Brand'],
  ['executive', 'Executive'],
] as const;

const pct = (v: number | null) => (v === null ? '—' : `${v}%`);
const costText = (c: Cost[] | undefined, k: 'spendMinor' | 'perMqlMinor') =>
  c?.length ? c.map((x) => formatMoney(x[k], x.currency)).join(' · ') : '—';

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
      <p className="text-xs font-medium text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {note && <p className="mt-1 text-xs text-slate-600">{note}</p>}
    </div>
  );
}

/** MQL report (A-053): leads that reached Qualified or a later stage for the first time. */
export default function MqlReportPage() {
  const { can } = useSession();
  const [f, setF] = useState({ ...thisMonth(), brandId: '', teamId: '' });
  const [by, setBy] = useState<(typeof BY)[number][0]>('source');
  const q = query(f);
  const brands = useLoad(() => (can('brand.read') ? api<Brand[]>('/brands') : Promise.resolve([])));
  const teams = useLoad(() => (can('team.read') ? api<Team[]>('/teams') : Promise.resolve([])));
  const r = useLoad(
    () =>
      f.from && f.to && f.to >= f.from
        ? api<MqlReport>(`/reports/mql?${q}`)
        : Promise.resolve(undefined),
    [q],
  );
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value, ...(k === 'brandId' ? { teamId: '' } : {}) }));
  const d = r.data;
  const max = d ? Math.max(1, ...d.trend.points.map((p) => p.mqls)) : 1;
  const change =
    d && d.previous.mqls
      ? Math.round(((d.totals.mqls - d.previous.mqls) / d.previous.mqls) * 100)
      : null;
  const rows = d?.breakdowns[by] ?? [];
  const showCost = (by === 'source' || by === 'campaign') && rows.some((x) => x.cost);

  return (
    <>
      <PageHeader
        title="Reports"
        description="Marketing qualified leads (MQL): leads that reached the Qualified stage or a later one."
        actions={
          can('report.export') ? (
            <a
              className="rounded-md bg-white px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50"
              href={`/api/v1/reports/export?${q}&report=mql`}
            >
              Export MQL report (CSV)
            </a>
          ) : undefined
        }
      />
      <ReportTabs />
      <div className="space-y-6">
        <Card title="Filters">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="From">
              <Input type="date" value={f.from} onChange={set('from')} />
            </Field>
            <Field label="To">
              <Input type="date" value={f.to} onChange={set('to')} />
            </Field>
            <Field label="Brand">
              <Select value={f.brandId} onChange={set('brandId')}>
                <option value="">All my brands</option>
                {brands.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Team">
              <Select value={f.teamId} onChange={set('teamId')}>
                <option value="">All teams</option>
                {teams.data
                  ?.filter((t) => !f.brandId || t.brandId === f.brandId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
        </Card>
        <ErrorText error={r.error} />
        {d && (
          <>
            <p className="text-xs text-slate-600">
              {d.definition} Times in {d.timezone}. Source and campaign by first touch; executive =
              owner when the lead became MQL.
            </p>
            <section aria-label="MQL totals" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Tile
                label="MQLs"
                value={String(d.totals.mqls)}
                note={`Previous period ${d.previous.mqls}${change === null ? '' : ` (${change > 0 ? '+' : ''}${change}%)`}`}
              />
              <Tile
                label="MQL rate"
                value={pct(d.totals.mqlRatePct)}
                note={`${d.totals.leadsCreatedNowMql} of ${d.totals.leadsCreated} leads created in the period`}
              />
              <Tile
                label="MQL to admission"
                value={pct(d.totals.mqlToAdmissionPct)}
                note={`${d.totals.admitted} of ${d.totals.mqls} MQLs have a confirmed admission`}
              />
              <Tile
                label="Cost per MQL"
                value={costText(d.totals.cost, 'perMqlMinor')}
                note={
                  d.totals.cost.length
                    ? `Ad spend ${costText(d.totals.cost, 'spendMinor')}`
                    : 'Needs ad spend (Targets & ad spend); not shown for a team'
                }
              />
            </section>
            <Card
              title={`MQLs per ${d.trend.granularity === 'day' ? 'day' : 'week (from Monday)'}`}
            >
              <div
                className="flex h-40 items-end gap-0.5"
                role="img"
                aria-label={`MQL trend: ${d.trend.points.map((p) => `${p.date} ${p.mqls}`).join(', ')}`}
              >
                {d.trend.points.map((p) => (
                  <div
                    key={p.date}
                    title={`${p.date}: ${p.mqls}`}
                    className="flex-1 rounded-t bg-brand-600"
                    style={{ height: `${(p.mqls / max) * 100}%`, minHeight: p.mqls ? 2 : 0 }}
                  />
                ))}
              </div>
              <div className="mt-1 flex justify-between text-xs text-slate-600">
                <span>{d.trend.points[0]?.date}</span>
                <span>{d.trend.points[d.trend.points.length - 1]?.date}</span>
              </div>
            </Card>
            <Card
              title="MQLs by"
              actions={
                <Select
                  aria-label="MQL break down by"
                  value={by}
                  onChange={(e) => setBy(e.target.value as (typeof BY)[number][0])}
                >
                  {BY.map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </Select>
              }
            >
              <Table
                empty={!rows.length}
                head={[
                  BY.find((x) => x[0] === by)![1],
                  'Leads created',
                  'MQL rate',
                  'MQLs',
                  'MQL to admission',
                  ...(showCost ? ['Ad spend', 'Cost per MQL'] : []),
                ]}
              >
                {rows.map((x) => (
                  <tr key={x.key}>
                    <Td>{x.label}</Td>
                    <Td>{x.leadsCreated}</Td>
                    <Td>{pct(x.mqlRatePct)}</Td>
                    <Td>{x.mqls}</Td>
                    <Td>
                      {pct(x.mqlToAdmissionPct)} ({x.admitted})
                    </Td>
                    {showCost && (
                      <>
                        <Td>{costText(x.cost, 'spendMinor')}</Td>
                        <Td>{costText(x.cost, 'perMqlMinor')}</Td>
                      </>
                    )}
                  </tr>
                ))}
              </Table>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
