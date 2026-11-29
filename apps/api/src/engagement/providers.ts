import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/** A provider call failed. `permanent` = retrying will not help (invalid number, rejected template…). */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly permanent: boolean,
  ) {
    super(message);
  }
}

export interface WhatsAppSend {
  to: string; // E.164
  templateName: string;
  language: string;
  body: string; // rendered text (providers that need parameters derive them from the template)
  clientRef: string; // our message id — idempotency key where the provider supports one
}

/** Official WhatsApp Business provider (Meta Cloud API or a BSP). Real adapters arrive with O-06. */
export abstract class WhatsAppProvider {
  abstract readonly name: string;
  abstract send(m: WhatsAppSend): Promise<{ providerRef: string }>;
}

export interface SmsSend {
  to: string; // E.164
  body: string;
  /** Registered template (India DLT) — required by most SMS providers; null for free text where allowed. */
  templateName: string | null;
  clientRef: string;
}

/** SMS provider (India: DLT-registered templates; UAE: registered sender id). Real adapters arrive with O-06. */
export abstract class SmsProvider {
  abstract readonly name: string;
  abstract send(m: SmsSend): Promise<{ providerRef: string }>;
}

/** A finished call as reported by the telephony provider (A-055). */
export interface CallEvent {
  /** The provider's id of the call. */
  callId: string;
  /** Our reference for calls we placed (click-to-call); null for incoming calls. */
  clientRef: string | null;
  direction: 'OUT' | 'IN';
  /** Student's number (E.164). */
  customerPhone: string;
  /** The provider number that was called (incoming) or shown (outgoing), E.164. */
  businessNumber: string | null;
  /** The executive's phone that answered or placed the call, E.164. */
  agentPhone: string | null;
  startedAt: string;
  durationSec: number;
  status: 'ANSWERED' | 'NO_ANSWER' | 'BUSY' | 'FAILED';
  recordingUrl: string | null;
  /** The provider played the recording announcement before connecting. */
  consentAnnounced: boolean;
}

/** Click-to-call, routing of incoming calls, call events and recordings (cloud telephony, A-055). */
export abstract class TelephonyProvider {
  abstract readonly name: string;
  /** Rings the agent first, then bridges to the customer; records (with the announcement) when asked. */
  abstract dial(c: {
    agentPhone: string | null;
    customerPhone: string;
    clientRef: string;
    record?: boolean;
    consentText?: string | null;
  }): Promise<{
    providerRef: string;
  }>;
  /** Checks the provider's signature on a webhook request. */
  abstract verify(raw: Buffer | undefined, headers: Record<string, string | undefined>): boolean;
  /** Reads a call-ended event; null for events the CRM does not use. */
  abstract parseEvent(body: unknown): CallEvent | null;
  /** Downloads a recording from the provider. */
  abstract fetchRecording(url: string): Promise<{ body: Buffer; contentType: string }>;
}

/**
 * SANDBOX — DEVELOPMENT AND TESTS ONLY. Never registered when NODE_ENV=production (rule 10).
 * Simulates a WhatsApp provider: numbers ending in 0000 are rejected permanently;
 * `failNext` makes the next N sends fail temporarily (used by provider-failure tests).
 */
export class SandboxWhatsAppProvider extends WhatsAppProvider {
  readonly name = 'sandbox-whatsapp';
  failNext = 0;
  readonly sent: WhatsAppSend[] = [];
  async send(m: WhatsAppSend) {
    if (m.to.endsWith('0000')) throw new ProviderError('Recipient is not a WhatsApp user', true);
    if (this.failNext > 0) {
      this.failNext--;
      throw new ProviderError('Sandbox provider temporarily unavailable', false);
    }
    this.sent.push(m);
    return { providerRef: `sbx-wa-${randomUUID()}` };
  }
}

/** SANDBOX — DEVELOPMENT AND TESTS ONLY. Records SMS instead of sending; numbers ending in 0000 fail permanently. */
export class SandboxSmsProvider extends SmsProvider {
  readonly name = 'sandbox-sms';
  readonly sent: SmsSend[] = [];
  async send(m: SmsSend) {
    if (m.to.endsWith('0000')) throw new ProviderError('Number cannot receive SMS', true);
    this.sent.push(m);
    return { providerRef: `sbx-sms-${randomUUID()}` };
  }
}

/** Development/test only: the sandbox telephony webhooks are signed with this. */
export const SANDBOX_TELEPHONY_SECRET = 'sandbox-telephony-secret-dev-only';

/**
 * SANDBOX — DEVELOPMENT AND TESTS ONLY. Pretends to place calls, accepts events signed with
 * SANDBOX_TELEPHONY_SECRET (`x-sandbox-signature: <hex HMAC-SHA256 of the raw body>`) and serves recordings from
 * memory (`sandbox://<name>`).
 */
export class SandboxTelephonyProvider extends TelephonyProvider {
  readonly name = 'sandbox-telephony';
  readonly dials: Array<{
    agentPhone: string | null;
    customerPhone: string;
    clientRef: string;
    record?: boolean;
    consentText?: string | null;
  }> = [];
  readonly recordings = new Map<string, Buffer>();
  failNext = 0;
  async dial(c: {
    agentPhone: string | null;
    customerPhone: string;
    clientRef: string;
    record?: boolean;
    consentText?: string | null;
  }) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new ProviderError('Agent phone unreachable (sandbox)', false);
    }
    this.dials.push(c);
    return { providerRef: `sbx-call-${randomUUID()}` };
  }
  verify(raw: Buffer | undefined, headers: Record<string, string | undefined>) {
    const sig = headers['x-sandbox-signature'];
    if (!raw || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
    const want = createHmac('sha256', SANDBOX_TELEPHONY_SECRET).update(raw).digest();
    return timingSafeEqual(Buffer.from(sig, 'hex'), want);
  }
  parseEvent(body: unknown): CallEvent | null {
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.event !== 'call.ended') return null;
    return {
      callId: String(b.callId),
      clientRef: b.clientRef ? String(b.clientRef) : null,
      direction: b.direction === 'IN' ? 'IN' : 'OUT',
      customerPhone: String(b.customerPhone),
      businessNumber: b.businessNumber ? String(b.businessNumber) : null,
      agentPhone: b.agentPhone ? String(b.agentPhone) : null,
      startedAt: String(b.startedAt),
      durationSec: Number(b.durationSec ?? 0),
      status: (['ANSWERED', 'NO_ANSWER', 'BUSY', 'FAILED'].includes(String(b.status))
        ? b.status
        : 'FAILED') as CallEvent['status'],
      recordingUrl: b.recordingUrl ? String(b.recordingUrl) : null,
      consentAnnounced: b.consentAnnounced === true,
    };
  }
  async fetchRecording(url: string) {
    const name = url.replace(/^sandbox:\/\//, '');
    // A fixed sample for manual testing and e2e (separate processes cannot share the in-memory map).
    if (name === 'sample')
      return {
        body: Buffer.from(
          'SANDBOX-AUDIO:Executive: Good morning, greeting from the admissions team. Student: I would like to join a course but the fee is high. Executive: the fees can be paid in instalments. Next step: a counselling session tomorrow.',
        ),
        contentType: 'audio/mpeg',
      };
    const body = this.recordings.get(name);
    if (!body) throw new ProviderError('Recording not found (sandbox)', false);
    return { body, contentType: 'audio/mpeg' };
  }
}

/** Which channels are live. `null` = not configured (manual logging still works). */
export abstract class ProviderRegistry {
  abstract readonly whatsapp: WhatsAppProvider | null;
  abstract readonly sms: SmsProvider | null;
  abstract readonly telephony: TelephonyProvider | null;
  abstract readonly sandbox: boolean;
}

export function buildProviderRegistry(nodeEnv: string): ProviderRegistry {
  const sandbox = nodeEnv !== 'production';
  return {
    sandbox,
    whatsapp: sandbox ? new SandboxWhatsAppProvider() : null,
    sms: sandbox ? new SandboxSmsProvider() : null,
    telephony: sandbox ? new SandboxTelephonyProvider() : null,
  };
}
