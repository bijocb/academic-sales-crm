'use client';
import { useState } from 'react';
import {
  Badge,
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
import { query, thisMonth } from '@/lib/reports';
import { useSession } from '@/lib/session';
import type { Brand, Team } from '@/lib/types';

interface Fold {
  calls: number;
  avgScore: number | null;
  talkMinutes: number;
  criteria: Array<{ key: string; label: string; metPct: number }>;
  objections: Array<{ objection: string; count: number }>;
}
interface Report {
  from: string;
  to: string;
  timezone: string;
  totals: Fold;
  executives: Array<Fold & { key: string; label: string }>;
}

const tone = (s: number | null) =>
  s === null ? 'slate' : s >= 75 ? 'green' : s >= 50 ? 'amber' : 'red';
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

/** Coaching report (A-055): AI call-quality scores per executive in the viewer's scope. */
export default function CallQualityPage() {
  const { can } = useSession();
  const [f, setF] = useState({ ...thisMonth(), brandId: '', teamId: '' });
  const q = query(f);
  const brands = useLoad(() => (can('brand.read') ? api<Brand[]>('/brands') : Promise.resolve([])));
  const teams = useLoad(() => (can('team.read') ? api<Team[]>('/teams') : Promise.resolve([])));
  const r = useLoad(
    () =>
      f.from && f.to && f.to >= f.from
        ? api<Report>(`/reports/call-quality?${q}`)
        : Promise.resolve(undefined),
    [q],
  );
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const d = r.data;

  return (
    <>
      <PageHeader
        title="Reports"
        description="Call quality from AI analysis of recorded calls: how well each call follows the call script."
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
              Only recorded calls that played the recording announcement are analysed. Scores are
              the share of call-script steps the AI found; listen to the call before acting on a
              score. Times in {d.timezone}.
            </p>
            <section aria-label="Call quality totals" className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
                <p className="text-xs font-medium text-slate-600">Analysed calls</p>
                <p className="mt-1 text-2xl font-semibold">{d.totals.calls}</p>
                <p className="text-xs text-slate-600">{d.totals.talkMinutes} talk minutes</p>
              </div>
              <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
                <p className="text-xs font-medium text-slate-600">Average call quality</p>
                <p className="mt-1 text-2xl font-semibold">
                  {d.totals.avgScore === null ? '—' : `${d.totals.avgScore}/100`}
                </p>
              </div>
              <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
                <p className="text-xs font-medium text-slate-600">Most common concerns</p>
                <p className="mt-1 text-sm text-slate-800">
                  {d.totals.objections.length
                    ? d.totals.objections
                        .slice(0, 3)
                        .map((o) => `${label(o.objection)} (${o.count})`)
                        .join(', ')
                    : '—'}
                </p>
              </div>
            </section>
            <Card title="Call script steps (share of calls where the step was done)">
              <Table head={['Step', 'Done']} empty={!d.totals.criteria.length}>
                {d.totals.criteria.map((c) => (
                  <tr key={c.key}>
                    <Td>{c.label}</Td>
                    <Td>{c.metPct}%</Td>
                  </tr>
                ))}
              </Table>
            </Card>
            <Card title="By executive (lowest score first)">
              <Table
                head={[
                  'Executive',
                  'Calls',
                  'Average score',
                  'Weakest step',
                  'Talk minutes',
                  'Concerns',
                ]}
                empty={!d.executives.length}
              >
                {d.executives.map((e) => {
                  const weakest = [...e.criteria].sort((a, b) => a.metPct - b.metPct)[0];
                  return (
                    <tr key={e.key}>
                      <Td>{e.label}</Td>
                      <Td>{e.calls}</Td>
                      <Td>
                        <Badge tone={tone(e.avgScore)}>
                          {e.avgScore === null ? '—' : `${e.avgScore}/100`}
                        </Badge>
                      </Td>
                      <Td>{weakest ? `${weakest.label} (${weakest.metPct}%)` : '—'}</Td>
                      <Td>{e.talkMinutes}</Td>
                      <Td>
                        {e.objections
                          .slice(0, 3)
                          .map((o) => label(o.objection))
                          .join(', ') || '—'}
                      </Td>
                    </tr>
                  );
                })}
              </Table>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
