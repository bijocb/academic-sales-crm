'use client';
import Link from 'next/link';
import { useState } from 'react';
import {
  Badge,
  Button,
  ErrorText,
  Field,
  Input,
  Select,
  useAction,
  useLoad,
} from '@/components/ui';
import { CHAT_KIND_LABEL } from '@/components/chat-channels';
import { api } from '@/lib/api';
import type { Course } from '@/lib/types';

export interface ConversationView {
  id: string;
  brandId: string;
  channel: { id: string; kind: string; displayName: string } | null;
  contactName: string | null;
  contactPhone: string | null;
  status: 'OPEN' | 'LEAD' | 'DISMISSED';
  leadId: string | null;
  qualification: { qualified: boolean; reasons: string[]; courseName: string | null } | null;
  fromAd: boolean;
  firstMessageAt: string;
  lastMessageAt: string;
  replyWindowOpen: boolean;
  dismissReason: string | null;
}
export interface ConversationDetail extends ConversationView {
  messages: Array<{
    id: string;
    direction: 'IN' | 'OUT';
    text: string | null;
    status: string;
    error: string | null;
    at: string;
    sentBy: string | null;
  }>;
}

export const contactLabel = (c: ConversationView) =>
  c.contactName ?? c.contactPhone ?? `${CHAT_KIND_LABEL[c.channel?.kind ?? ''] ?? 'Chat'} user`;

/** A chat with the reply box; in the inbox also Convert to lead and Dismiss (A-054). */
export function ConversationThread({
  conv,
  onChanged,
}: {
  conv: ConversationDetail;
  onChanged: () => void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState<'none' | 'convert' | 'dismiss'>('none');
  const [form, setForm] = useState({ name: '', phone: '', courseId: '', reason: '' });
  const send = useAction();
  const act = useAction();
  const courses = useLoad(
    () =>
      mode === 'convert'
        ? api<Course[]>(`/courses?brandId=${conv.brandId}`)
        : Promise.resolve([] as Course[]),
    [mode, conv.brandId],
  );
  const kind = conv.channel?.kind ?? '';
  const canReply = conv.status !== 'DISMISSED' && conv.replyWindowOpen;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="blue">{CHAT_KIND_LABEL[kind] ?? kind}</Badge>
        <span className="text-sm text-slate-600">to {conv.channel?.displayName}</span>
        {conv.fromAd && <Badge tone="green">From an ad</Badge>}
        {conv.qualification?.qualified && conv.status === 'OPEN' && (
          <Badge tone="green">Looks like an enquiry</Badge>
        )}
        {conv.leadId && (
          <Link className="text-sm text-brand-700 underline" href={`/leads/${conv.leadId}`}>
            Open lead
          </Link>
        )}
      </div>
      {conv.qualification && conv.qualification.reasons.length > 0 && (
        <p className="text-xs text-slate-600">Why: {conv.qualification.reasons.join(' · ')}</p>
      )}
      <ol
        className="max-h-96 space-y-2 overflow-y-auto rounded-md bg-slate-50 p-3 ring-1 ring-slate-200"
        aria-label="Messages"
      >
        {conv.messages.map((m) => (
          <li
            key={m.id}
            className={`flex ${m.direction === 'OUT' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[80%] rounded-lg px-3 py-2 text-sm whitespace-pre-line ${
                m.direction === 'OUT'
                  ? m.status === 'FAILED'
                    ? 'bg-red-50 text-red-800 ring-1 ring-red-200'
                    : 'bg-brand-600 text-white'
                  : 'bg-white text-slate-800 ring-1 ring-slate-200'
              }`}
            >
              {m.text}
              <span
                className={`mt-1 block text-[11px] ${m.direction === 'OUT' && m.status !== 'FAILED' ? 'text-brand-100' : 'text-slate-500'}`}
              >
                {new Date(m.at).toLocaleString()}
                {m.sentBy ? ` · ${m.sentBy}` : ''}
                {m.status === 'FAILED' ? ` · not sent: ${m.error ?? ''}` : ''}
              </span>
            </div>
          </li>
        ))}
      </ol>

      {conv.status !== 'DISMISSED' && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send.run(async () => {
              await api(`/conversations/${conv.id}/reply`, { method: 'POST', body: { text } });
              setText('');
              onChanged();
            });
          }}
        >
          <label className="block text-sm font-medium text-slate-700" htmlFor={`reply-${conv.id}`}>
            Reply on {CHAT_KIND_LABEL[kind] ?? 'chat'}
          </label>
          <textarea
            id={`reply-${conv.id}`}
            className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-brand-600 disabled:bg-slate-100"
            rows={2}
            maxLength={4000}
            disabled={!canReply}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {!conv.replyWindowOpen && (
            <p className="text-xs text-amber-800">
              More than 24 hours since their last message: Meta only allows an approved template
              now. Reply when they write again, or call them.
            </p>
          )}
          <Button type="submit" disabled={!canReply || send.busy || !text.trim()}>
            Send
          </Button>
          <ErrorText error={send.error} />
        </form>
      )}

      {conv.status === 'OPEN' && (
        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setForm({
                  ...form,
                  name: conv.contactName ?? '',
                  phone: conv.contactPhone ?? '',
                });
                setMode('convert');
              }}
            >
              Convert to lead
            </Button>
            <Button variant="secondary" onClick={() => setMode('dismiss')}>
              Dismiss
            </Button>
          </div>
          {mode === 'convert' && (
            <form
              className="grid gap-3 sm:grid-cols-3"
              aria-label="Convert to lead"
              onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => {
                  await api(`/conversations/${conv.id}/convert`, {
                    method: 'POST',
                    body: {
                      ...(form.name.trim() ? { name: form.name.trim() } : {}),
                      ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
                      ...(form.courseId ? { courseId: form.courseId } : {}),
                    },
                  });
                  setMode('none');
                  onChanged();
                });
              }}
            >
              <Field label="Name">
                <Input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </Field>
              <Field label="Phone (if they shared it)">
                <Input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </Field>
              <Field label="Course">
                <Select
                  value={form.courseId}
                  onChange={(e) => setForm({ ...form, courseId: e.target.value })}
                >
                  <option value="">{conv.qualification?.courseName ?? 'Not chosen'}</option>
                  {courses.data?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-3">
                <Button type="submit" disabled={act.busy}>
                  Create lead
                </Button>
              </div>
            </form>
          )}
          {mode === 'dismiss' && (
            <form
              className="flex flex-wrap items-end gap-2"
              aria-label="Dismiss chat"
              onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => {
                  await api(`/conversations/${conv.id}/dismiss`, {
                    method: 'POST',
                    body: { reason: form.reason },
                  });
                  setMode('none');
                  onChanged();
                });
              }}
            >
              <Field label="Reason">
                <Input
                  required
                  minLength={3}
                  placeholder="e.g. job seeker, existing student, spam"
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              </Field>
              <Button type="submit" variant="secondary" disabled={act.busy}>
                Dismiss chat
              </Button>
            </form>
          )}
          <ErrorText error={act.error} />
        </div>
      )}
      {conv.status === 'DISMISSED' && (
        <p className="text-sm text-slate-600">Dismissed: {conv.dismissReason}</p>
      )}
    </div>
  );
}

/** Chats linked to a lead (lead page). Hidden when the lead has none. */
export function LeadChats({ leadId, onChanged }: { leadId: string; onChanged: () => void }) {
  const r = useLoad(() => api<ConversationDetail[]>(`/leads/${leadId}/conversations`), [leadId]);
  if (!r.data?.length) return null;
  return (
    <section className="rounded-lg bg-white shadow-sm ring-1 ring-slate-200" aria-label="Chats">
      <header className="border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-800">Chats</h2>
      </header>
      <div className="space-y-6 p-4">
        {r.data.map((c) => (
          <ConversationThread
            key={c.id}
            conv={c}
            onChanged={() => {
              void r.reload();
              onChanged();
            }}
          />
        ))}
      </div>
    </section>
  );
}
