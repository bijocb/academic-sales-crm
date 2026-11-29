import { z } from 'zod';

/** Chat leads (A-054): WhatsApp Business (Cloud API), Facebook Messenger, Instagram DMs. */
export const MESSAGING_KINDS = ['WHATSAPP', 'MESSENGER', 'INSTAGRAM'] as const;
export type MessagingKind = (typeof MESSAGING_KINDS)[number];

/** ASSUMED default qualification keywords (A-054), editable per brand. Course names and codes always count. */
export const DEFAULT_CHAT_KEYWORDS = [
  'admission',
  'admissions',
  'course',
  'courses',
  'fee',
  'fees',
  'eligibility',
  'eligible',
  'apply',
  'join',
  'enrol',
  'enroll',
  'batch',
  'classes',
  'syllabus',
  'duration',
  'scholarship',
  'placement',
  'demo',
  'counselling',
  'certificate',
  'diploma',
  'degree',
] as const;

const metaId = z
  .string()
  .trim()
  .regex(/^\d{5,30}$/, 'Use the numeric id from Meta');

export const MessagingChannelSchema = z
  .object({
    brandId: z.uuid(),
    sourceId: z.uuid(),
    kind: z.enum(MESSAGING_KINDS),
    /** WhatsApp phone number id, Facebook page id or Instagram account id. */
    externalId: metaId,
    displayName: z.string().trim().min(1).max(120),
    /** WhatsApp Business Account id (WhatsApp only). */
    wabaId: metaId.optional(),
    /** System-user token (WhatsApp) or page token (Messenger / Instagram). Write-only. */
    accessToken: z.string().trim().min(10).max(1000),
  })
  .refine((v) => v.kind !== 'WHATSAPP' || !!v.wabaId, {
    message: 'The WhatsApp Business Account id is required',
    path: ['wabaId'],
  });

export const UpdateMessagingChannelSchema = z
  .object({
    status: z.enum(['ACTIVE', 'PAUSED']),
    displayName: z.string().trim().min(1).max(120),
    sourceId: z.uuid(),
    accessToken: z.string().trim().min(10).max(1000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

export const MessagingSettingsSchema = z
  .object({
    autoQualify: z.boolean(),
    keywords: z.array(z.string().trim().toLowerCase().min(2).max(40)).max(100),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

export const ConversationListQuerySchema = z.object({
  brandId: z.uuid().optional(),
  status: z.enum(['OPEN', 'LEAD', 'DISMISSED']).default('OPEN'),
});

/** Turn an inbox conversation into a lead; the chat's values are the defaults. */
export const ConvertConversationSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(254).optional(),
  courseId: z.uuid().optional(),
});

export const DismissConversationSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export const ConversationReplySchema = z.object({
  text: z.string().trim().min(1).max(4000),
});
