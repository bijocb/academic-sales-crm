'use client';
import { useState } from 'react';
import { Badge, Button, ErrorText, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import type { Course } from '@/lib/types';

interface Criterion {
  key: string;
  met: boolean;
  comment: string;
}
interface CallRecord {
  activityId: string;
  at: string;
  direction: 'INBOUND' | 'OUTBOUND';
  outcome: string | null;
  durationSec: number | null;
  by: string | null;
  recording: { available: boolean; deleteAfter: string; deletedAt: string | null } | null;
  analysis: {
    id: string;
    status: 'PENDING' | 'DONE' | 'FAILED' | 'SKIPPED' | 'DELETED';
    summary: string | null;
    nextStep: string | null;
    suggestions: {
      followUp: { type: string; dueInHours: number; title: string } | null;
      courseId: string | null;
      interestLevel: 'HOT' | 'WARM' | 'COLD' | null;
      objections: string[];
    } | null;
    quality: { criteria: Criterion[]; rubric: Array<{ key: string; label: string }> } | null;
    qualityScore: number | null;
    transcript: string | null;
    appliedAt: string | null;
    error: string | null;
  } | null;
}

const mins = (s: number | null) =>
  s == null ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const tone = (score: number | null) =>
  score === null ? 'slate' : score >= 75 ? 'green' : score >= 50 ? 'amber' : 'red';

/** Recorded calls of a lead: player, AI summary, quality score and one-click suggestions (A-055). */
export function CallRecords({
  leadId,
  brandId,
  canEdit,
  onChanged,
}: {
  leadId: string;
  brandId: string;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const r = useLoad(() => api<CallRecord[]>(`/leads/${leadId}/call-records`), [leadId]);
  const courses = useLoad(() => api<Course[]>(`/courses?brandId=${brandId}`), [brandId]);
  const withExtra = r.data?.filter((c) => c.recording || c.analysis) ?? [];
  if (!withExtra.length) return null;
  return (
    <section
      className="rounded-lg bg-white shadow-sm ring-1 ring-slate-200"
      aria-label="Recorded calls"
    >
      <header className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-800">Recorded calls</h2>
      </header>
      <ul className="divide-y divide-slate-200">
        {withExtra.map((c) => (
          <li key={c.activityId} className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge>{c.direction === 'OUTBOUND' ? 'Outgoing' : 'Incoming'}</Badge>
              <span className="text-slate-700">
                {new Date(c.at).toLocaleString()} · {mins(c.durationSec)}
                {c.outcome ? ` · ${label(c.outcome)}` : ''}
                {c.by ? ` · ${c.by}` : ''}
              </span>
              {c.analysis?.qualityScore != null && (
                <Badge tone={tone(c.analysis.qualityScore)}>
                  Call quality {c.analysis.qualityScore}/100
                </Badge>
              )}
            </div>
            {c.recording?.available ? (
              <audio
                controls
                preload="none"
                className="w-full"
                aria-label={`Recording of the call on ${new Date(c.at).toLocaleString()}`}
                src={`/api/v1/calls/${c.activityId}/recording`}
              />
            ) : c.recording?.deletedAt ? (
              <p className="text-xs text-slate-500">
                Recording deleted on {new Date(c.recording.deletedAt).toLocaleDateString()}{' '}
                (retention period).
              </p>
            ) : null}
            {c.analysis && (
              <Analysis
                a={c.analysis}
                courses={courses.data ?? []}
                canEdit={canEdit}
                onApplied={() => {
                  void r.reload();
                  onChanged();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Analysis({
  a,
  courses,
  canEdit,
  onApplied,
}: {
  a: NonNullable<CallRecord['analysis']>;
  courses: Course[];
  canEdit: boolean;
  onApplied: () => void;
}) {
  const s = a.suggestions;
  const [pick, setPick] = useState({ course: true, interest: true, task: true });
  const apply = useAction();
  if (a.status === 'PENDING')
    return <p className="text-sm text-slate-600">AI analysis in progress…</p>;
  if (a.status === 'FAILED')
    return <p className="text-sm text-amber-800">AI analysis failed: {a.error} (it is retried).</p>;
  const course = s?.courseId ? courses.find((c) => c.id === s.courseId) : null;
  const labels = new Map((a.quality?.rubric ?? []).map((x) => [x.key, x.label]));
  return (
    <div className="space-y-2 rounded-md bg-slate-50 p-3 text-sm ring-1 ring-slate-200">
      <p className="text-xs font-medium text-slate-500">AI summary — check before relying on it</p>
      <p className="text-slate-800">{a.summary}</p>
      {a.nextStep && (
        <p className="text-slate-800">
          <span className="font-medium">Next step: </span>
          {a.nextStep}
        </p>
      )}
      {s && s.objections.length > 0 && (
        <p className="text-slate-700">Concerns: {s.objections.map(label).join(', ')}</p>
      )}
      {a.quality && (
        <details>
          <summary className="cursor-pointer text-slate-700">Call script check</summary>
          <ul className="mt-2 space-y-1">
            {a.quality.criteria.map((c) => (
              <li key={c.key}>
                <span aria-hidden>{c.met ? '✓' : '✗'}</span>{' '}
                <span className="sr-only">{c.met ? 'Met' : 'Not met'}:</span>
                {labels.get(c.key) ?? c.key} — <span className="text-slate-600">{c.comment}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {a.transcript && (
        <details>
          <summary className="cursor-pointer text-slate-700">Transcript</summary>
          <p className="mt-2 whitespace-pre-line text-slate-700">{a.transcript}</p>
        </details>
      )}
      {canEdit &&
        s &&
        a.status === 'DONE' &&
        !a.appliedAt &&
        (course || s.interestLevel || s.followUp) && (
          <form
            className="space-y-2 border-t border-slate-200 pt-2"
            aria-label="Apply AI suggestions"
            onSubmit={(e) => {
              e.preventDefault();
              void apply.run(async () => {
                const due = s.followUp
                  ? new Date(
                      Date.now() + Math.max(1, s.followUp.dueInHours) * 3600_000,
                    ).toISOString()
                  : null;
                await api(`/call-analyses/${a.id}/apply`, {
                  method: 'POST',
                  body: {
                    ...(pick.course && course ? { courseId: course.id } : {}),
                    ...(pick.interest && s.interestLevel ? { interestLevel: s.interestLevel } : {}),
                    ...(pick.task && s.followUp && due
                      ? { followUp: { type: s.followUp.type, dueAt: due, title: s.followUp.title } }
                      : {}),
                  },
                });
                onApplied();
              });
            }}
          >
            <p className="font-medium text-slate-800">Suggested updates</p>
            {course && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={pick.course}
                  onChange={(e) => setPick({ ...pick, course: e.target.checked })}
                />
                Course: {course.name}
              </label>
            )}
            {s.interestLevel && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={pick.interest}
                  onChange={(e) => setPick({ ...pick, interest: e.target.checked })}
                />
                Interest: {label(s.interestLevel)}
              </label>
            )}
            {s.followUp && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={pick.task}
                  onChange={(e) => setPick({ ...pick, task: e.target.checked })}
                />
                Task: {s.followUp.title} (in {s.followUp.dueInHours} h)
              </label>
            )}
            <Button type="submit" disabled={apply.busy}>
              Apply selected
            </Button>
            <ErrorText error={apply.error} />
          </form>
        )}
      {a.appliedAt && <p className="text-xs text-green-700">Suggestions applied.</p>}
    </div>
  );
}
