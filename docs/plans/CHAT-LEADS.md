# Chat leads: WhatsApp, Facebook Messenger and Instagram DMs (A-054)

Owner request (2026-11-29): read WhatsApp, Facebook and Instagram messages and turn the qualified ones into leads.
Owner choices:

- **Rules plus a review inbox.** Messages that name a course or ask about admission, fees, eligibility or dates become
  leads automatically. Everything else waits in a Messages inbox, where staff convert or dismiss it.
- **All three channels:** WhatsApp Business (Cloud API), Facebook Messenger and Instagram DMs.
- **Replies from inside the CRM.**

## Flow

1. **Webhook.** Meta posts every message to the existing signed endpoint `POST /webhooks/meta`, using the same app and
   `X-Hub-Signature-256` check as Lead Ads. Events are routed by object:
   - `page` with `messaging[]`: Messenger;
   - `instagram` with `messaging[]`: Instagram;
   - `whatsapp_business_account` with `changes[].value.messages[]`: WhatsApp.

   Each inbound message becomes one job, `meta.message:<message id>`, so it is idempotent, retried, then
   dead-lettered. Messages from unknown or paused channels are ignored, as are echoes of the page's own messages
   (`is_echo`) and WhatsApp delivery statuses (not used in v1).

2. **Job.**
   - Find the connected channel, using the WhatsApp phone number id, the page id or the Instagram account id.
   - Upsert the conversation (channel + sender) and store the message. Messages are append-only and keyed by
     message id.
   - If the conversation is already linked to a lead: add the message to the lead timeline (activity), notify the
     owner, and treat STOP as an opt-out, as in A-036.
   - Otherwise run the qualification rules. Qualified (and auto-qualify on): **convert**. Not qualified: the
     conversation stays in the inbox (`OPEN`).
3. **Convert.** The conversation goes through the normal intake, so allocation, SLA, duplicate detection and
   attribution all apply.
   - Channel WHATSAPP, MESSENGER or INSTAGRAM; source = the channel's lead source.
   - Name = profile name (WhatsApp contact name; Messenger or Instagram profile via the Graph API, with a fallback).
   - Phone = the WhatsApp number (none for Messenger and Instagram).
   - Message = the conversation text so far; course = the course found by the rules.
   - Dedup key `chat:<conversation id>`.

   A WhatsApp number that matches an existing person attaches to their lead in the usual way. The earlier chat
   messages are added to the lead timeline with their original times, and the conversation is linked
   (`LEAD`).

4. **Inbox.** `OPEN` conversations by brand. Staff can read, reply, **Convert to lead** (with name, phone and course
   changeable) or **Dismiss** (with a reason). These actions need `lead.create` in the brand.
5. **Reply.** `POST /conversations/:id/reply`, as free text.
   - Who: anyone who can edit the linked lead, or `lead.create` for an inbox conversation.
   - Meta's 24-hour rule: free text is only allowed within 24 hours of the person's last message. After that the
     reply is refused with `WINDOW_CLOSED`, and the CRM explains to use an approved WhatsApp template (follow-up,
     O-06) or wait for the person to write.
   - Opted-out persons are blocked.
   - The reply is recorded as an outbound message and a lead activity.

## Qualification rules (pure, ASSUMED defaults, editable per brand)

A conversation is qualified when any inbound message:

- names one of the brand's active courses (name or code, whole words, case-insensitive), so the course is set; or
- contains one of the brand's keywords. The default set covers admission, admissions, course, courses, fee, fees,
  eligibility, eligible, apply, join, enrol, enroll, batch, classes, syllabus, duration, scholarship, placement, demo,
  counselling, certificate, diploma and degree; or
- came from a click-to-message ad (Meta `referral`: the person clicked an ad).

STOP words never qualify. Greetings only ("hi", "hello") do not qualify and stay in the inbox. Settings per brand
(`messaging_settings`): `autoQualify` (default on) and `keywords`, filled from the brand defaults on deploy.

## Data (migration, RLS on all)

| Table                   | Notes                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messaging_channels`    | brand, kind WHATSAPP / MESSENGER / INSTAGRAM, external id (unique per kind), display name, lead source, `token_sealed` (AES-256-GCM), WABA id (WhatsApp), status, last message / error  |
| `conversations`         | channel, sender id, name, phone (WhatsApp), lead (nullable), status OPEN / LEAD / DISMISSED, qualification, ad referral, first / last message, last inbound (24-hour window), dismissal |
| `conversation_messages` | **append-only**: direction IN / OUT, Meta message id (unique per conversation), text, kind, sender user, status RECEIVED / SENT / FAILED, error, time                                   |
| `messaging_settings`    | per brand: `auto_qualify`, `keywords[]`                                                                                                                                                 |

New enum values: `LeadChannel` MESSENGER and INSTAGRAM, `ActivityType` MESSENGER and INSTAGRAM. Every brand gets
"Facebook Messenger" and "Instagram DM" lead sources; the existing "WhatsApp" source already exists.

## Intake change

The intake gains an origin flag, `socialContact`, set only by chat conversion. It allows a lead with neither phone
nor e-mail when it comes from a Messenger or Instagram conversation. The lead page shows that the contact is reachable
in the chat; the executive asks for the number there. Every other intake path is unchanged.

## Meta set-up (documented in LEAD-SOURCES.md)

- Permissions: `whatsapp_business_messaging`, `whatsapp_business_management`, `pages_messaging`,
  `instagram_manage_messages`, `instagram_basic` and `pages_manage_metadata`, through App Review.
- Webhook fields:
  - Page: `messages`, plus `leadgen` for Lead Ads;
  - Instagram: `messages`;
  - WhatsApp Business Account: `messages`.
- Tokens:
  - WhatsApp: a system-user token with access to the WABA;
  - Messenger and Instagram: the page token.

  All are stored encrypted and write-only, like Lead Ads.

- Connecting subscribes the app: the page with `messages`, or the WABA through `subscribed_apps`.
- A labelled sandbox client replaces Meta outside production.

## Tests

- Unit: the qualification rules.
- Integration:
  - signature checks;
  - qualified WhatsApp message → lead with phone and course;
  - greeting → inbox, then a later qualifying message converts;
  - existing person → linked to their lead;
  - Messenger → lead without phone;
  - ad referral → qualified;
  - duplicate webhook → one message;
  - STOP → opt-out;
  - manual convert, dismiss, and brand scope (404);
  - reply within the window, after it (409) and when opted out (409);
  - channel connect: token never returned, subscription failure refused.
- e2e: Messages inbox with a sandbox message, converted to a lead; channel set-up form.

## Not in v1

Images, voice notes and attachments are recorded as "[image]" and similar, with no download. WhatsApp templates
through the Cloud API (outside the 24-hour window) and delivery or read receipts for chat replies are left for
later. There is no AI classification (owner chose rules).
