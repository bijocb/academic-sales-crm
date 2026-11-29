import { placeholderFor } from './qualify';

/** One inbound chat message from a Meta webhook (A-054), in a channel-independent shape. */
export interface ChatEvent {
  kind: 'WHATSAPP' | 'MESSENGER' | 'INSTAGRAM';
  /** WhatsApp phone number id, page id or Instagram account id that received the message. */
  channelExternalId: string;
  /** WhatsApp number (wa_id), PSID or IGSID of the sender. */
  contactId: string;
  contactName: string | null;
  messageId: string;
  type: string;
  text: string;
  /** ISO time the person sent it. */
  at: string;
  /** Click-to-message ad details when the chat started from an ad. */
  referral: Record<string, string> | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function cleanReferral(r: unknown): Record<string, string> | null {
  const o = obj(r);
  const out: Record<string, string> = {};
  for (const k of [
    'source',
    'source_type',
    'source_id',
    'source_url',
    'ad_id',
    'ref',
    'headline',
    'type',
  ])
    if (str(o[k])) out[k] = str(o[k]).slice(0, 300);
  return Object.keys(out).length ? out : null;
}

const iso = (seconds: unknown, ms: unknown) => {
  const t = str(ms) ? Number(str(ms)) : str(seconds) ? Number(str(seconds)) * 1000 : NaN;
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : '';
};

/**
 * Reads inbound chat messages out of a Meta webhook body. Echoes of the business's own messages, delivery statuses,
 * reactions and read receipts are left out. Unknown shapes are ignored, never thrown.
 */
export function parseChatEvents(body: unknown): ChatEvent[] {
  const b = obj(body);
  const out: ChatEvent[] = [];
  if (b.object === 'whatsapp_business_account') {
    for (const e of arr(b.entry))
      for (const c of arr(obj(e).changes)) {
        const ch = obj(c);
        if (ch.field !== 'messages') continue;
        const v = obj(ch.value);
        const phoneNumberId = str(obj(v.metadata).phone_number_id);
        const names = new Map(
          arr(v.contacts).map((x) => [str(obj(x).wa_id), str(obj(obj(x).profile).name)]),
        );
        for (const m of arr(v.messages)) {
          const msg = obj(m);
          const type = str(msg.type) || 'unknown';
          if (type === 'reaction' || type === 'unsupported' || type === 'system') continue;
          const text =
            type === 'text'
              ? str(obj(msg.text).body)
              : type === 'button'
                ? str(obj(msg.button).text)
                : type === 'interactive'
                  ? str(obj(obj(msg.interactive).button_reply).title) ||
                    str(obj(obj(msg.interactive).list_reply).title)
                  : str(obj(msg[type]).caption) || placeholderFor(type);
          const from = str(msg.from);
          if (!phoneNumberId || !from || !str(msg.id)) continue;
          out.push({
            kind: 'WHATSAPP',
            channelExternalId: phoneNumberId,
            contactId: from,
            contactName: names.get(from) || null,
            messageId: str(msg.id),
            type,
            text: text.slice(0, 4000),
            at: iso(msg.timestamp, undefined),
            referral: cleanReferral(msg.referral),
          });
        }
      }
    return out;
  }
  if (b.object === 'page' || b.object === 'instagram') {
    const kind = b.object === 'page' ? 'MESSENGER' : 'INSTAGRAM';
    for (const e of arr(b.entry)) {
      const entry = obj(e);
      for (const it of arr(entry.messaging)) {
        const item = obj(it);
        const message = obj(item.message);
        if (!str(message.mid) || message.is_echo || message.is_deleted) continue;
        const atts = arr(message.attachments).map((a) => str(obj(a).type));
        const text =
          str(message.text) || (atts.length ? atts.map((t) => placeholderFor(t)).join(' ') : '');
        const contactId = str(obj(item.sender).id);
        const channelId = str(obj(item.recipient).id) || str(entry.id);
        if (!contactId || !channelId) continue;
        out.push({
          kind,
          channelExternalId: channelId,
          contactId,
          contactName: null,
          messageId: str(message.mid),
          type: str(message.text) ? 'text' : atts[0] || 'unknown',
          text: text.slice(0, 4000),
          at: iso(undefined, item.timestamp),
          referral: cleanReferral(item.referral) ?? cleanReferral(message.referral),
        });
      }
    }
  }
  return out;
}
