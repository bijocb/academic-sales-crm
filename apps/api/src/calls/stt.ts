/** Speech-to-text for call recordings (A-055). The provider is the owner's choice (O-06 / A-055). */
export abstract class SpeechToText {
  abstract readonly name: string;
  /** `languages`: hints such as ['en', 'ml', 'hi', 'ar']. */
  abstract transcribe(
    audio: Buffer,
    contentType: string,
    languages: string[],
  ): Promise<{ text: string; language: string | null }>;
}

/**
 * SANDBOX — development and tests only, never in production. Audio produced by the sandbox telephony provider is
 * UTF-8 text ("SANDBOX-AUDIO:" + transcript), so tests can choose what was "said".
 */
export class SandboxSpeechToText extends SpeechToText {
  readonly name = 'sandbox-stt';
  async transcribe(audio: Buffer) {
    const s = audio.toString('utf8');
    if (s.startsWith('SANDBOX-AUDIO:')) return { text: s.slice(14), language: 'en' };
    return {
      text: 'Executive: Hello, this is the admissions team. Student: I want to know the fees for the course.',
      language: 'en',
    };
  }
}

export function buildSpeechToText(nodeEnv: string): SpeechToText | null {
  // No real provider until the owner chooses one; production then has recordings without analysis.
  return nodeEnv === 'production' ? null : new SandboxSpeechToText();
}
