# Connecting lead sources — setup guide

Every source sends enquiries into the same intake pipeline. Each enquiry is validated and cleaned (phone in +91 / +971
format) and checked for duplicates. It is then credited to its source and campaign, allocated to an executive, and
given a first-call task and the first-response SLA. Bad data lands in **Leads → Rejected leads** for a person to fix.

All setup happens in **Sources & campaigns** (choose the brand first). It needs the `integration.manage` permission
(organization admins).

| Source                             | How leads arrive                                                                                     | Speed                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Website / landing page             | The form posts to the intake API                                                                     | Instant                                              |
| Google Ads lead forms              | Google calls the CRM webhook                                                                         | Instant                                              |
| Facebook / Instagram Lead Ads      | Meta calls the CRM webhook; the CRM fetches the lead                                                 | Within seconds (next scheduler run at most)          |
| Google Sheets / Google Forms       | A script in the sheet sends new rows                                                                 | Every 5 minutes, or at once for a linked Google Form |
| WhatsApp, Messenger, Instagram DMs | Meta calls the CRM webhook with each chat message; enquiries become leads, the rest wait in Messages | Within seconds (next scheduler run at most)          |
| Walk-in, phone, spreadsheets       | "New lead" or Import leads                                                                           | —                                                    |

## 1. Website / landing page

1. Intake keys → name it (e.g. "Main website form"), source **Website** → Create key. Copy the key; it is shown once.
2. Give your web developer the key and this call (also shown on screen):
   `POST https://<your CRM>/api/v1/intake/leads` with header `Authorization: Bearer <key>` and a JSON body:
   `name`, `phone`, `email`, `course`, `city`, `message`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`,
   `utm_content`, `landingPage`, `referrer`.
3. Keep the key on the web server (not in browser JavaScript), or post through your own form handler.

## 2. Google Ads lead forms

1. Intake keys → source **Google Ads** → Create key. The screen shows the webhook URL
   (`…/api/v1/webhooks/google-ads/<keyId>`).
2. Google Ads → the lead form asset → **Webhook integration**: paste the URL and the key → **Send test data**. The test
   lead appears marked as a test.
3. To credit campaigns, create the campaign in the CRM with its **External id** = the Google Ads campaign id.

## 3. Facebook / Instagram Lead Ads (direct)

One-time platform setup by whoever runs the CRM:

1. In Meta for Developers, create (or use) the organization's **Business app**. Add the **Webhooks** product, object
   **Page**, field **leadgen**. Callback URL: `https://<your CRM>/api/v1/webhooks/meta`; verify token: any long random
   text.
2. On the API's hosting (Vercel), set `META_APP_SECRET` (App settings → Basic → App secret), `META_VERIFY_TOKEN` (the
   same text as above) and `SECRETS_KEY` (32 random bytes, e.g. `openssl rand -hex 32`; it encrypts page tokens). Then
   redeploy.
3. Request **Advanced Access** for `leads_retrieval`, `pages_manage_metadata` and `pages_show_list` (Meta App Review),
   and set the app to **Live**.

For each Facebook page:

4. Get a **page access token** for the page with those permissions. Use a long-lived token, e.g. from a system user in
   Meta Business Settings with the page assigned.
5. Sources & campaigns → **Facebook & Instagram Lead Ads** → page name, Page ID, source **Meta Ads**, token →
   **Connect page**. The CRM checks the token with Meta and subscribes the page. If Meta refuses, the reason is shown.
6. In Meta's **Lead Ads Testing Tool**, create a test lead; it appears in the CRM within moments.
7. To credit campaigns, create the campaign in the CRM with **External id** = the Meta campaign id.

The table shows each page's last lead and last problem. **Replace token** when a token expires, and **Pause** to stop a
page. Facebook and Instagram leads are told apart (`utm_source` facebook / instagram). Custom form questions are
saved in the enquiry message.

## 4. Google Sheets (and Google Forms)

1. Intake keys → source **Google Sheets** → Create key. The screen shows a ready **Apps Script** with your CRM address
   and key filled in (copy it now; the key is shown once).
2. Open the sheet → **Extensions → Apps Script** → replace the code with the script → **Save** → choose **setup** →
   **Run** → allow access.
3. Row 1 must hold headers. Recognised: Name / Full name, Phone / Mobile / WhatsApp, Email, Course, City, Language,
   Message / Notes / Comments, utm_source, utm_medium, utm_campaign (or Campaign), utm_term, utm_content.
4. The script adds a **CRM status** column and writes "Sent …" or "Rejected …: reason" for each row. Rows with a status
   are never sent again. To resend a fixed row, clear its status cell. A **CRM → Send new rows now** menu sends
   at once.
5. If the sheet receives Google Form responses, new rows go out the moment the form is submitted.

The script uses the first tab of the spreadsheet. Anyone who can edit the sheet's script can see the key, so share edit
access carefully. If the key leaks, revoke it and create a new one.

## 5. WhatsApp, Facebook Messenger and Instagram DMs (chat leads, A-054)

When someone messages your WhatsApp Business number, Facebook page or Instagram account:

- **Chats become leads automatically** when a message names one of the brand's courses (name or code), uses a
  keyword (admission, fees, eligibility, batch and others, editable), or the chat started from a click-to-message
  ad. The lead gets the course, the WhatsApp number (Messenger and Instagram give no number; the executive asks for
  it in the chat), source **WhatsApp**, **Facebook Messenger** or **Instagram DM**, and the chat so far in the
  timeline. Then the usual allocation, first-call task and SLA apply.
- **Everything else** ("hi", job seekers, existing students) waits in **Messages**. Staff with `lead.create` read
  it, reply, **Convert to lead** (name, phone and course can be corrected) or **Dismiss** it with a reason.
- **A WhatsApp number that already has a lead** links to that lead, so its messages appear in that lead's timeline,
  and the owner is notified.
- **Replies** go from the CRM: from Messages, or from the **Chats** card on the lead. Meta allows free text only
  within 24 hours of the person's last message. After that the CRM explains that only an approved template is
  allowed (template sending through the Cloud API is a later step, O-06). STOP opts the person out.

### Meta set-up (once, by the organization's Meta Business admin)

Use the same Meta app as Lead Ads (§3), with the same callback URL `https://<your-crm-domain>/api/v1/webhooks/meta`.

1. **WhatsApp:**
   1. In the Meta app, add the **WhatsApp** product.
   2. Register the business phone number in the WhatsApp Business Account (WABA).
   3. Create a **system user** in Business Settings. Give it the app and the WABA, then generate a permanent token
      with `whatsapp_business_messaging` and `whatsapp_business_management`.
   4. In the app's Webhooks, subscribe the **WhatsApp Business Account** object to `messages`.
2. **Messenger:** subscribe the **Page** object to `messages` and `messaging_referrals`, and keep `leadgen` if
   you use Lead Ads. The page token needs `pages_messaging`, `pages_manage_metadata` and `pages_show_list`.
3. **Instagram:** the Instagram professional account must be linked to the Facebook page. Subscribe the
   **Instagram** object to `messages`. The page token also needs `instagram_basic` and `instagram_manage_messages`.
   In the Instagram app, turn on _Settings → Privacy → Messages → Allow access to messages_.
4. Send the app through **App Review** for these permissions (Advanced Access), then switch it to Live.

### In the CRM

1. Go to Sources & campaigns, choose the brand, and open **Chats: WhatsApp, Messenger and Instagram**.
2. Fill in the form for each channel:
   - **Channel** and **Name shown in the CRM**.
   - The id: for WhatsApp, the **Phone number ID** and the **WhatsApp Business Account ID** (WhatsApp Manager → API
     setup); for Messenger, the **Facebook page ID**; for Instagram, the **Instagram account ID**.
   - The lead source, and the token.
3. Click **Connect**. The CRM subscribes the app and stores the token encrypted; it is never shown again.
4. Review the **keywords**, or switch off automatic leads if staff should decide every chat.
5. Test: send "hi" from a phone and it appears in Messages. Then send "fees for <course>" and it becomes a lead
   within a minute.

Not yet handled: images, voice notes and documents are shown as "[image]" and similar, without the file. Delivery and
read ticks for replies are not tracked.

## Limits and monitoring

- Each intake key accepts 120 leads per minute (`INTAKE_PER_MINUTE`).
- A lead that cannot be fetched from Meta is retried several times, then shows as a failed job. The scheduler alert
  e-mails when that happens (`docs/RUNBOOK.md`).
- Reports → breakdown by **source** or **campaign** shows leads, contact rate, admissions and (with ad spend entered)
  cost per lead and per admission for every source.
