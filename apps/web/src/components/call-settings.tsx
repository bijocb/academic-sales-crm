'use client';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, ErrorText, Field, Input, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface CallSettings {
  recordingEnabled: boolean;
  consentText: string;
  analysisEnabled: boolean;
  retentionDays: number;
  inboundNumbers: string[];
  fallbackNumber: string | null;
  qualityRubric: Array<{ key: string; label: string }>;
  capabilities: {
    telephony: string | null;
    storage: string | null;
    speechToText: string | null;
    analyzer: string | null;
    sandbox: boolean;
  };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 30) || 'criterion';

/** Call recording and AI call analysis per brand (A-055). */
export function CallSettingsCard({ brandId, canEdit }: { brandId: string; canEdit: boolean }) {
  const r = useLoad(() => api<CallSettings>(`/telephony-settings?brandId=${brandId}`), [brandId]);
  const [f, setF] = useState<{
    recordingEnabled: boolean;
    analysisEnabled: boolean;
    consentText: string;
    retentionDays: string;
    inboundNumbers: string;
    fallbackNumber: string;
    rubric: string;
  } | null>(null);
  const save = useAction();
  useEffect(() => {
    if (r.data)
      setF({
        recordingEnabled: r.data.recordingEnabled,
        analysisEnabled: r.data.analysisEnabled,
        consentText: r.data.consentText,
        retentionDays: String(r.data.retentionDays),
        inboundNumbers: r.data.inboundNumbers.join(', '),
        fallbackNumber: r.data.fallbackNumber ?? '',
        rubric: r.data.qualityRubric.map((c) => c.label).join('\n'),
      });
  }, [r.data]);
  const cap = r.data?.capabilities;
  const ready = (v: string | null | undefined) =>
    v ? (
      <Badge tone={cap?.sandbox ? 'amber' : 'green'}>{cap?.sandbox ? `${v} (test)` : v}</Badge>
    ) : (
      <Badge tone="red">not set up</Badge>
    );

  return (
    <Card title="Call recording and AI call analysis">
      <ErrorText error={r.error} />
      {cap && (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          Telephony {ready(cap.telephony)} Storage {ready(cap.storage)} Speech-to-text{' '}
          {ready(cap.speechToText)} AI {ready(cap.analyzer)}
        </p>
      )}
      {f && (
        <form
          className="space-y-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void save.run(async () => {
              const labels = f.rubric
                .split('\n')
                .map((x) => x.trim())
                .filter((x) => x.length >= 3);
              const used = new Set<string>();
              await api(`/telephony-settings?brandId=${brandId}`, {
                method: 'PATCH',
                body: {
                  recordingEnabled: f.recordingEnabled,
                  analysisEnabled: f.analysisEnabled,
                  consentText: f.consentText,
                  retentionDays: Number(f.retentionDays),
                  inboundNumbers: f.inboundNumbers
                    .split(',')
                    .map((x) => x.replace(/\s/g, ''))
                    .filter(Boolean),
                  fallbackNumber: f.fallbackNumber.replace(/\s/g, '') || null,
                  qualityRubric: labels.map((label) => {
                    const existing = r.data!.qualityRubric.find((c) => c.label === label);
                    let key = existing?.key ?? slug(label);
                    while (used.has(key)) key = `${key.slice(0, 27)}_${used.size}`;
                    used.add(key);
                    return { key, label };
                  }),
                },
              });
              await r.reload();
            });
          }}
        >
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={f.recordingEnabled}
              onChange={(e) => setF({ ...f, recordingEnabled: e.target.checked })}
            />
            Record calls made and received through the CRM
          </label>
          <Field
            label="Announcement played before recording"
            hint="Required for consent (DPDP Act); in the UAE take legal advice first."
          >
            <Input
              disabled={!canEdit}
              value={f.consentText}
              onChange={(e) => setF({ ...f, consentText: e.target.value })}
            />
          </Field>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={f.analysisEnabled}
              onChange={(e) => setF({ ...f, analysisEnabled: e.target.checked })}
            />
            Analyse recorded calls with AI (summary, next step, suggested updates, quality score).
            The audio and transcript are sent to the speech-to-text service and to Anthropic.
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Keep recordings (days)">
              <Input
                type="number"
                min={7}
                max={3650}
                disabled={!canEdit}
                value={f.retentionDays}
                onChange={(e) => setF({ ...f, retentionDays: e.target.value })}
              />
            </Field>
            <Field label="Numbers students call (comma separated)">
              <Input
                disabled={!canEdit}
                placeholder="+914440000001"
                value={f.inboundNumbers}
                onChange={(e) => setF({ ...f, inboundNumbers: e.target.value })}
              />
            </Field>
            <Field label="Unknown callers ring">
              <Input
                disabled={!canEdit}
                placeholder="+919800000000"
                value={f.fallbackNumber}
                onChange={(e) => setF({ ...f, fallbackNumber: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Call script the AI checks (one step per line)">
            <textarea
              className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-brand-600"
              rows={7}
              disabled={!canEdit}
              value={f.rubric}
              onChange={(e) => setF({ ...f, rubric: e.target.value })}
            />
          </Field>
          {canEdit && (
            <Button type="submit" disabled={save.busy}>
              Save call settings
            </Button>
          )}
          <ErrorText error={save.error} />
        </form>
      )}
    </Card>
  );
}
