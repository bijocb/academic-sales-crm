# Call recording and AI call analysis (A-055)

Owner request (2026-11-29): record every incoming and outgoing call and analyse it with AI. Owner choices:

- **Cloud telephony** connects and records the calls.
- Audio and transcripts may go to a speech-to-text service and to Anthropic, **with consent** (an announcement on
  every recorded call).
- Results: **summary and next step, lead updates, call quality score, team coaching report**.
- Retention: **12 months**.

This replaces A-036's "no call recordings are stored" for brands that switch recording on. It also widens A-052's
"aggregates only" rule for this feature: recorded calls with the consent announcement only.

## Providers (owner to pick; labelled sandboxes until then)

| Need              | Interface                                                         | Candidates (to confirm)                                                                | Until chosen                                       |
| ----------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Cloud telephony   | `TelephonyProvider`: dial, signed call events, recording download | India: Exotel, Ozonetel, Knowlarity, MyOperator. UAE: a licensed local operator.       | `SandboxTelephonyProvider` (dev/test only)         |
| Speech-to-text    | `SpeechToText.transcribe(audio, languages)`                       | Services covering English, Malayalam, Hindi and Arabic (e.g. Sarvam, Deepgram, Google) | `SandboxSpeechToText` (returns a fixed transcript) |
| Analysis          | Claude (`claude-opus-5-5`, structured output, refusal fallback)   | Anthropic (A-052 key)                                                                  | the A-052 sandbox provider pattern                 |
| Recording storage | `RecordingStorage`: put, signed URL, delete                       | S3-compatible bucket (AWS S3, Cloudflare R2), private, with signed links               | in-memory sandbox (dev/test only)                  |

Production without a telephony provider behaves exactly as today: manual call logging. Without storage, calls are
logged but the recording is not kept. Without the AI or speech-to-text service, recordings are kept but not
analysed.

## Flow

1. **Outgoing call.** The executive presses "Call" (web or mobile app): `POST /leads/:id/calls/dial`. The provider
   rings the executive's phone (`users.phone`), then the student, plays the consent announcement, and records.
   The dial creates a `call_sessions` row: lead, user, direction OUT, client reference.
2. **Incoming call.** The student calls a brand number (`telephony_settings.inbound_numbers`). The provider asks the
   CRM who should answer: `GET /webhooks/telephony/:provider/route`. The answer is the owner's phone if the caller
   matches a lead, else a configured fallback number. Unknown callers become a lead after the call (channel CALL,
   source "Walk-in / Phone call", name "Caller +91…"; ASSUMED).
3. **Call ended.** The provider sends a signed event to `POST /webhooks/telephony/:provider` with: reference,
   direction, numbers, agent, start time, duration, status (answered, no answer, busy, failed) and the recording
   URL.
   - The CRM logs the call activity automatically: outcome mapped (answered → CONNECTED, no-answer → NO_ANSWER,
     busy → BUSY, failed → SWITCHED_OFF), duration, provider reference.
   - The first-response SLA resolves for outgoing calls, as with manual logging.
   - The CRM queues `call.recording:<activity>`. This is idempotent: provider retries do not log twice.
4. **Recording.** The job downloads the audio from the provider and stores it in the bucket at
   `org/brand/yyyy/mm/<activity>.<ext>`, private. It records `call_recordings` with size, duration, `delete_after`
   (now + retention days) and `consent_announced`. If analysis is on and consent was announced, it queues
   `call.analyze`.
5. **Analysis.**
   - Speech-to-text produces the transcript.
   - Claude returns structured JSON: a summary (≤ 80 words), the next step, a suggested follow-up (type and due in
     hours), a suggested course (from the brand's course list), interest level (HOT, WARM or COLD), objections
     (fees, timing, location, eligibility, other) and a quality score against the brand's call-script rubric
     (criteria met or not, with a comment, and a score of 0–100).
   - The result goes in `call_analyses`. The executive is notified and the lead's call card shows it.
   - Suggestions are only applied by one click ("Apply"), through the normal lead, task and qualification
     endpoints, so their rules and history still apply. Nothing changes the lead on its own.
6. **Playback.** `GET /calls/:activityId/recording` is for anyone who can see the lead. It returns a 5-minute signed
   link (S3) or the audio (sandbox). Every playback is audited.
7. **Retention.** A daily job deletes audio past `delete_after`: it deletes the object and sets `deleted_at`, and the
   row is kept. Transcripts and analyses are deleted with the audio (ASSUMED); summaries already copied to the
   timeline stay.
8. **Coaching report.** `GET /reports/call-quality`, in report scope, by executive:
   - analysed calls, average score and the rate each criterion was met;
   - connected minutes;
   - the most common objections.

   It is a new **Call quality** tab under Reports. The weekly insights digest adds a "low call quality" insight
   (average < 60 over ≥ 5 calls; ASSUMED).

## Settings per brand (`telephony_settings`, back-filled)

- `recording_enabled` (default **off**; turning it on is audited, by `settings.manage`).
- `consent_text`: default "This call may be recorded for quality and training purposes."
- `analysis_enabled` (default off).
- `retention_days` (default 365).
- `inbound_numbers[]` and `fallback_number`.
- `quality_rubric`: the default script criteria are greeting and introduction, need and background understood,
  course explained, fees explained clearly, objection handled, next step agreed, and a polite close (ASSUMED,
  editable).

## Data (migration, RLS)

- `telephony_settings`.
- `call_sessions`: outgoing dial attempts and incoming routings; reference to activity.
- `call_recordings`: storage key, size, `delete_after`, `deleted_at`; one per activity.
- `call_analyses`: status, transcript, summary, suggestions, quality, model, tokens, error; `applied` set when
  applied.

`activities` stays append-only: a call activity is written once, when the call ends.

## Tests

- Unit:
  - outcome mapping and the event signature;
  - rubric scoring helpers;
  - the analysis prompt and parsing with a fake client.
- Integration:
  - dial creates a session; the call-ended event logs one activity even when repeated; SLA resolves;
  - the recording is stored, and nothing is stored when recording is off;
  - incoming known and unknown callers;
  - analysis is stored, the notification is sent, and Apply goes through the normal rules;
  - no analysis without consent or when analysis is off;
  - playback scope (404) and audit;
  - retention deletes;
  - the coaching report scope.
- e2e: the lead's call card with player and analysis (sandbox); the Call quality report.
- Mobile app: "Call now" uses click-to-call when telephony is on.

## Owner to provide before real use

1. A telephony provider account, numbers and the webhook secret.
2. A speech-to-text provider and key.
3. An S3-compatible bucket and keys.
4. The Anthropic key (A-052).
5. Legal: the consent wording, and the UAE position on recording.
