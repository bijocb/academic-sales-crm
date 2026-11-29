import { STOP_WORDS } from '../common/stop-words';

/**
 * Chat qualification rules (A-054), pure: does a conversation look like a course enquiry? No AI; the owner chose
 * rules plus a review inbox. Keywords are per brand; course names and codes always count.
 */

export interface QualifyInput {
  /** Inbound texts of the conversation so far, oldest first. */
  texts: string[];
  keywords: string[];
  courses: Array<{ id: string; name: string; code: string }>;
  /** The person clicked a click-to-message ad. */
  fromAd: boolean;
}

export interface Qualification {
  qualified: boolean;
  reasons: string[];
  courseId: string | null;
  courseName: string | null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();

/** Whole-word (or whole-phrase) match in normalized text. */
const contains = (text: string, phrase: string) => {
  const p = norm(phrase);
  if (!p) return false;
  return ` ${text} `.includes(` ${p} `);
};

export function qualify(i: QualifyInput): Qualification {
  const texts = i.texts.filter((t) => t && !STOP_WORDS.test(t)).map(norm);
  const all = texts.join(' ');
  const reasons: string[] = [];
  let course: { id: string; name: string } | null = null;
  // Longest names first, so "Data Science Advanced" wins over "Data Science".
  for (const c of [...i.courses].sort((a, b) => b.name.length - a.name.length)) {
    if (contains(all, c.name) || (c.code.length >= 2 && contains(all, c.code))) {
      course = c;
      reasons.push(`course: ${c.name}`);
      break;
    }
  }
  const words = [...new Set(i.keywords.map((k) => k.toLowerCase()))].filter((k) =>
    contains(all, k),
  );
  if (words.length) reasons.push(`keywords: ${words.slice(0, 5).join(', ')}`);
  if (i.fromAd) reasons.push('came from an ad');
  return {
    qualified: reasons.length > 0,
    reasons,
    courseId: course?.id ?? null,
    courseName: course?.name ?? null,
  };
}

/** A short text for media and other non-text messages. */
export function placeholderFor(type: string): string {
  const known: Record<string, string> = {
    image: '[image]',
    video: '[video]',
    audio: '[voice note]',
    document: '[document]',
    sticker: '[sticker]',
    location: '[location]',
    contacts: '[contact card]',
  };
  return known[type] ?? `[${type || 'message'}]`;
}
