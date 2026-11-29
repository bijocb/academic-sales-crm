'use client';
import { useState } from 'react';
import { Badge, Card, ErrorText, PageHeader, Select, useLoad } from '@/components/ui';
import { CHAT_KIND_LABEL } from '@/components/chat-channels';
import {
  contactLabel,
  ConversationDetail,
  ConversationThread,
  ConversationView,
} from '@/components/conversation';
import { api } from '@/lib/api';
import type { Brand } from '@/lib/types';

type Row = ConversationView & {
  lastMessage: { text: string | null; direction: string; occurredAt: string } | null;
  leadNumber: string | null;
};
const TABS = [
  ['OPEN', 'Inbox'],
  ['LEAD', 'Became leads'],
  ['DISMISSED', 'Dismissed'],
] as const;

/** Messages inbox (A-054): chats that did not qualify by themselves, for staff to convert or dismiss. */
export default function MessagesPage() {
  const [status, setStatus] = useState<(typeof TABS)[number][0]>('OPEN');
  const [brandId, setBrandId] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const brands = useLoad(() => api<Brand[]>('/brands'));
  const list = useLoad(
    () => api<Row[]>(`/conversations?status=${status}${brandId ? `&brandId=${brandId}` : ''}`),
    [status, brandId],
  );
  const detail = useLoad(
    () =>
      selected ? api<ConversationDetail>(`/conversations/${selected}`) : Promise.resolve(null),
    [selected],
  );
  const refresh = () => {
    void list.reload();
    void detail.reload();
  };

  return (
    <>
      <PageHeader
        title="Messages"
        description="WhatsApp, Messenger and Instagram chats. Enquiries become leads automatically; the rest wait here."
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <nav aria-label="Chat lists" className="flex gap-1">
          {TABS.map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={status === k}
              onClick={() => {
                setStatus(k);
                setSelected(null);
              }}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                status === k
                  ? 'bg-brand-600 text-white'
                  : 'bg-white text-slate-700 ring-1 ring-slate-300'
              }`}
            >
              {l}
            </button>
          ))}
        </nav>
        {(brands.data?.length ?? 0) > 1 && (
          <Select aria-label="Brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
            <option value="">All my brands</option>
            {brands.data!.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <ErrorText error={list.error} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Card title={`${TABS.find((t) => t[0] === status)![1]} (${list.data?.length ?? 0})`}>
          {list.data && !list.data.length && (
            <p className="text-sm text-slate-600">
              {status === 'OPEN'
                ? 'No chats waiting. New enquiries became leads by themselves.'
                : 'Nothing here.'}
            </p>
          )}
          <ul className="divide-y divide-slate-200" aria-label="Chats">
            {list.data?.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setSelected(c.id)}
                  aria-current={selected === c.id ? 'true' : undefined}
                  className={`w-full px-2 py-3 text-left hover:bg-slate-50 ${selected === c.id ? 'bg-slate-50' : ''}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900">{contactLabel(c)}</span>
                    <Badge>{CHAT_KIND_LABEL[c.channel?.kind ?? ''] ?? 'Chat'}</Badge>
                    {c.qualification?.qualified && c.status === 'OPEN' && (
                      <Badge tone="green">Enquiry?</Badge>
                    )}
                    {c.leadNumber && <Badge tone="blue">{c.leadNumber}</Badge>}
                  </span>
                  <span className="mt-1 block truncate text-sm text-slate-600">
                    {c.lastMessage?.direction === 'OUT' ? 'You: ' : ''}
                    {c.lastMessage?.text ?? ''}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {new Date(c.lastMessageAt).toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={detail.data ? contactLabel(detail.data) : 'Chat'}>
          <ErrorText error={detail.error} />
          {detail.data ? (
            <ConversationThread conv={detail.data} onChanged={refresh} />
          ) : (
            <p className="text-sm text-slate-600">Choose a chat on the left.</p>
          )}
        </Card>
      </div>
    </>
  );
}
