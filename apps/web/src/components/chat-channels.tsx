'use client';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ErrorText,
  Field,
  Input,
  Select,
  Table,
  Td,
  useAction,
  useLoad,
} from '@/components/ui';
import { api } from '@/lib/api';
import type { LeadSource } from '@/lib/types';

interface ChannelRow {
  id: string;
  kind: 'WHATSAPP' | 'MESSENGER' | 'INSTAGRAM';
  externalId: string;
  wabaId: string | null;
  displayName: string;
  sourceId: string;
  status: 'ACTIVE' | 'PAUSED';
  lastMessageAt: string | null;
  lastError: string | null;
}

export const CHAT_KIND_LABEL: Record<string, string> = {
  WHATSAPP: 'WhatsApp',
  MESSENGER: 'Facebook Messenger',
  INSTAGRAM: 'Instagram DM',
};
const ID_LABEL: Record<string, string> = {
  WHATSAPP: 'Phone number ID',
  MESSENGER: 'Facebook page ID',
  INSTAGRAM: 'Instagram account ID',
};
const TOKEN_LABEL: Record<string, string> = {
  WHATSAPP: 'System user access token',
  MESSENGER: 'Page access token',
  INSTAGRAM: 'Page access token',
};
const empty = {
  kind: 'WHATSAPP' as ChannelRow['kind'],
  displayName: '',
  externalId: '',
  wabaId: '',
  sourceId: '',
  accessToken: '',
};

/** WhatsApp / Messenger / Instagram chat channels and the rules that turn chats into leads (A-054). */
export function ChatChannels({ brandId }: { brandId: string }) {
  const list = useLoad(
    () => api<ChannelRow[]>(`/messaging-channels?brandId=${brandId}`),
    [brandId],
  );
  const sources = useLoad(() => api<LeadSource[]>(`/lead-sources?brandId=${brandId}`), [brandId]);
  const settings = useLoad(
    () =>
      api<{ autoQualify: boolean; keywords: string[] }>(`/messaging-settings?brandId=${brandId}`),
    [brandId],
  );
  const [f, setF] = useState(empty);
  const { busy, error, run } = useAction();
  const save = useAction();
  const [keywords, setKeywords] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const kindSources = sources.data?.filter((s) => s.channel === f.kind && s.status === 'ACTIVE');

  return (
    <Card title="Chats: WhatsApp, Messenger and Instagram">
      <p className="mb-3 text-sm text-slate-600">
        Messages arrive through the same Meta webhook as Lead Ads (
        <code className="break-all">{origin}/api/v1/webhooks/meta</code>). Chats that name a course
        or use one of the keywords below become leads automatically; the rest wait in{' '}
        <a className="text-brand-700 underline" href="/messages">
          Messages
        </a>
        . Tokens are stored encrypted and never shown again. Set-up steps: docs/LEAD-SOURCES.md.
      </p>
      <ErrorText error={list.error} />
      <Table
        head={['Channel', 'Account', 'Source', 'Status', 'Last message', 'Last problem', '']}
        empty={!list.data?.length}
      >
        {list.data?.map((c) => (
          <tr key={c.id}>
            <Td>{CHAT_KIND_LABEL[c.kind]}</Td>
            <Td>
              <span className="font-medium">{c.displayName}</span>
              <span className="block font-mono text-xs text-slate-500">{c.externalId}</span>
            </Td>
            <Td>{sources.data?.find((s) => s.id === c.sourceId)?.name ?? '—'}</Td>
            <Td>
              <Badge tone={c.status === 'ACTIVE' ? 'green' : 'amber'}>{c.status}</Badge>
            </Td>
            <Td>{c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleString() : 'None yet'}</Td>
            <Td className="max-w-64 text-xs text-red-700">{c.lastError ?? '—'}</Td>
            <Td>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(`/messaging-channels/${c.id}`, {
                      method: 'PATCH',
                      body: { status: c.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE' },
                    });
                    await list.reload();
                  })
                }
              >
                {c.status === 'ACTIVE' ? 'Pause' : 'Resume'}
              </Button>
            </Td>
          </tr>
        ))}
      </Table>
      <form
        className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        aria-label="Connect a chat channel"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const { wabaId, ...rest } = f;
            await api('/messaging-channels', {
              method: 'POST',
              body: { ...rest, brandId, ...(f.kind === 'WHATSAPP' ? { wabaId } : {}) },
            });
            setF(empty);
            await list.reload();
          });
        }}
      >
        <Field label="Channel">
          <Select
            value={f.kind}
            onChange={(e) =>
              setF({ ...f, kind: e.target.value as ChannelRow['kind'], sourceId: '' })
            }
          >
            {Object.entries(CHAT_KIND_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name shown in the CRM">
          <Input
            required
            placeholder={f.kind === 'WHATSAPP' ? '+91 90000 00000' : 'Page or account name'}
            value={f.displayName}
            onChange={(e) => setF({ ...f, displayName: e.target.value })}
          />
        </Field>
        <Field label={ID_LABEL[f.kind]}>
          <Input
            required
            inputMode="numeric"
            value={f.externalId}
            onChange={(e) => setF({ ...f, externalId: e.target.value })}
          />
        </Field>
        {f.kind === 'WHATSAPP' && (
          <Field label="WhatsApp Business Account ID">
            <Input
              required
              inputMode="numeric"
              value={f.wabaId}
              onChange={(e) => setF({ ...f, wabaId: e.target.value })}
            />
          </Field>
        )}
        <Field label="Leads arrive as source">
          <Select
            required
            value={f.sourceId}
            onChange={(e) => setF({ ...f, sourceId: e.target.value })}
          >
            <option value="">Select…</option>
            {kindSources?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={TOKEN_LABEL[f.kind]}>
          <Input
            required
            type="password"
            autoComplete="off"
            value={f.accessToken}
            onChange={(e) => setF({ ...f, accessToken: e.target.value })}
          />
        </Field>
        <div className="flex items-end">
          <Button type="submit" disabled={busy}>
            Connect
          </Button>
        </div>
      </form>
      <div className="mt-2">
        <ErrorText error={error} />
      </div>

      {settings.data && (
        <div className="mt-6 space-y-3 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-semibold text-slate-800">When does a chat become a lead?</h3>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.data.autoQualify}
              disabled={save.busy}
              onChange={(e) =>
                void save.run(async () => {
                  await api(`/messaging-settings?brandId=${brandId}`, {
                    method: 'PATCH',
                    body: { autoQualify: e.target.checked },
                  });
                  await settings.reload();
                })
              }
            />
            Automatically, when a message names a course, uses a keyword, or the chat started from
            an ad (otherwise staff decide in Messages)
          </label>
          <Field
            label="Keywords (comma separated)"
            hint="Course names and codes always count. Greetings like “hi” never do."
          >
            <textarea
              className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-brand-600"
              rows={3}
              value={keywords ?? settings.data.keywords.join(', ')}
              onChange={(e) => setKeywords(e.target.value)}
            />
          </Field>
          <Button
            variant="secondary"
            disabled={save.busy || keywords === null}
            onClick={() =>
              void save.run(async () => {
                await api(`/messaging-settings?brandId=${brandId}`, {
                  method: 'PATCH',
                  body: {
                    keywords: (keywords ?? '')
                      .split(',')
                      .map((k) => k.trim().toLowerCase())
                      .filter((k) => k.length >= 2),
                  },
                });
                setKeywords(null);
                await settings.reload();
              })
            }
          >
            Save keywords
          </Button>
          <ErrorText error={save.error} />
        </div>
      )}
    </Card>
  );
}
