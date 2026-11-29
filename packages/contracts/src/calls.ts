import { z } from 'zod';

/** Call recording and AI analysis (A-055). */
export const DEFAULT_CONSENT_TEXT = 'This call may be recorded for quality and training purposes.';

/** ASSUMED default call-script criteria the AI scores calls against; editable per brand. */
export const DEFAULT_QUALITY_RUBRIC = [
  { key: 'greeting', label: 'Greeting and introduction (name, institute)' },
  { key: 'needs', label: "Understood the student's background and goal" },
  { key: 'course', label: 'Explained the right course clearly' },
  { key: 'fees', label: 'Explained fees and payment options clearly' },
  { key: 'objections', label: 'Handled objections or questions' },
  { key: 'next_step', label: 'Agreed a concrete next step (counselling, visit, call-back)' },
  { key: 'close', label: 'Polite close' },
] as const;

export const CALL_OBJECTIONS = [
  'FEES',
  'TIMING',
  'LOCATION',
  'ELIGIBILITY',
  'TRUST',
  'OTHER',
] as const;

const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Use the international format, e.g. +919812345678');

export const TelephonySettingsSchema = z
  .object({
    recordingEnabled: z.boolean(),
    consentText: z.string().trim().min(10).max(300),
    analysisEnabled: z.boolean(),
    retentionDays: z.number().int().min(7).max(3650),
    inboundNumbers: z.array(e164).max(20),
    fallbackNumber: e164.nullable(),
    qualityRubric: z
      .array(
        z.object({
          key: z
            .string()
            .trim()
            .regex(/^[a-z_]{2,30}$/),
          label: z.string().trim().min(3).max(120),
        }),
      )
      .min(1)
      .max(15),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

/** Apply the AI's suggestions after a check by the executive; each part is optional. */
export const ApplyCallAnalysisSchema = z.object({
  courseId: z.uuid().optional(),
  interestLevel: z.enum(['HOT', 'WARM', 'COLD']).optional(),
  followUp: z
    .object({
      type: z.enum(['CALL_BACK', 'WHATSAPP', 'COUNSELLING', 'PAYMENT_FOLLOW_UP', 'CUSTOM']),
      dueAt: z.iso.datetime({ offset: true }),
      title: z.string().trim().max(200).optional(),
    })
    .optional(),
});
