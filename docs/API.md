# API

Base path `/api/v1`. Interactive OpenAPI docs: `http://localhost:4000/api/docs` (disabled in production unless `ENABLE_API_DOCS=true`).

Authentication: httpOnly cookies set by `POST /auth/login` (browser), or `Authorization: Bearer <accessToken>` (API clients).
Cookie-authenticated writes must send header `x-crm-client: web` (CSRF protection).

Errors: `{ "error": { "code", "message", "details?", "correlationId" } }`. Out-of-scope IDs return **404**; missing permission returns **403**.

| Method & path                                                                                     | Permission                                                 | Notes                                                                       |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /health`                                                                                     | public                                                     | DB + Redis status                                                           |
| `POST /auth/login`                                                                                | public                                                     | 10/min per IP; lockout after 5 failures                                     |
| `POST /auth/refresh`                                                                              | refresh cookie                                             | rotates; reuse of an old token revokes the session family                   |
| `POST /auth/logout`, `/auth/logout-all`                                                           | signed in                                                  | immediate revocation                                                        |
| `GET /auth/me`                                                                                    | signed in                                                  | user, organization, permissions by scope                                    |
| `POST /auth/password/forgot`                                                                      | public                                                     | always 202                                                                  |
| `POST /auth/password/reset`                                                                       | public                                                     | completes reset **and** invite acceptance                                   |
| `POST /auth/password/change`                                                                      | signed in                                                  | revokes other sessions                                                      |
| `GET/POST /platform/organizations`, `POST /platform/organizations/:id/suspend\|activate`          | platform admin                                             | create seeds 10 system roles + invites first admin                          |
| `GET /organization`                                                                               | org user                                                   | `PATCH` needs `organization.manage` (org scope)                             |
| `GET /brands`, `GET /brands/:id`                                                                  | `brand.read`                                               | filtered to visible brands                                                  |
| `POST /brands`                                                                                    | `brand.manage` at org scope                                |                                                                             |
| `PATCH /brands/:id`                                                                               | `brand.manage` on the brand                                |                                                                             |
| `GET /branches?brandId=`                                                                          | `brand.read`                                               |                                                                             |
| `POST /branches`, `PATCH /branches/:id`                                                           | `branch.manage` on the brand/branch                        |                                                                             |
| `GET /teams`, `GET /teams/:id`                                                                    | `team.read`                                                |                                                                             |
| `POST /teams`, `PATCH /teams/:id`, `POST /teams/:id/members`, `DELETE /teams/:id/members/:userId` | `team.manage`                                              | membership history kept                                                     |
| `GET /users?q=&status=&page=&pageSize=`, `GET /users/:id`                                         | `user.read`                                                |                                                                             |
| `POST /users`                                                                                     | `user.manage`                                              | sends invite; non-org managers must include `assignment` inside their scope |
| `PATCH /users/:id`, `POST /users/:id/status`, `POST /users/:id/resend-invite`                     | `user.manage` over all of the user's grants                | status change requires `reason`                                             |
| `GET /users/:id/role-assignments?includeRevoked=true`                                             | `user.read`                                                |                                                                             |
| `POST /users/:id/role-assignments`                                                                | `role.assign` + every permission of the role at that scope |                                                                             |
| `POST /role-assignments/:id/revoke`                                                               | `role.assign` at that scope                                | requires `reason`; last org admin protected                                 |
| `GET /roles`, `GET /permissions`                                                                  | `role.read` or `role.assign` / signed in                   |                                                                             |
| `POST /roles`, `PATCH /roles/:id`                                                                 | `role.manage` (org scope)                                  | system roles read-only                                                      |
| `GET /audit-logs`                                                                                 | `audit.read`                                               | brand-scoped for brand-level holders                                        |

## Phase 3 — catalogue and brand settings

| Method & path                                                                          | Permission                       | Notes                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `GET /course-categories?brandId=` · `POST` · `PATCH /:id`                              | `course.read` / `course.manage`  | code unique per brand                                          |
| `GET /courses?brandId=&status=&q=` · `GET /courses/:id` · `POST` · `PATCH /:id`        | `course.read` / `course.manage`  | `listFeeMinor` in paise/fils; currency = brand currency        |
| `GET /batches?brandId=&courseId=&status=` · `GET /batches/:id` · `POST` · `PATCH /:id` | `course.read` / `course.manage`  | dates `YYYY-MM-DD`; end ≥ start; capacity ≥ 0                  |
| `GET/PUT /brands/:id/working-hours`                                                    | `brand.read` / `settings.manage` | PUT replaces the week; overlapping shifts rejected             |
| `GET/POST /brands/:id/holidays` · `DELETE /holidays/:id`                               | `brand.read` / `settings.manage` | one per date                                                   |
| `GET/PUT /brands/:id/sla-policy`                                                       | `brand.read` / `settings.manage` | checkpoints strictly increasing; REASSIGN count ≤ max attempts |
| `GET /brands/:id/pipeline-stages` · `PATCH /pipeline-stages/:id`                       | `brand.read` / `settings.manage` | 8 fixed keys; label + required fields editable                 |
| `GET /brands/:id/calendar/preview?start=ISO&minutes=N`                                 | `brand.read`                     | calendar vs working due time                                   |

## Phase 4 — lead capture

| Method & path                                                                                                                                  | Auth / permission                                             | Notes                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /intake/leads`                                                                                                                           | `Authorization: Bearer crmk_…` (intake key)                   | 201 created/added · 200 replay · 202 queued as rejected. Body: name, phone, email, course/courseCode/courseId, city, message, utm\_\*, landingPage, referrer, adId, adsetId, formId, externalId, consentMarketing, consentText, receivedAt |
| `POST /webhooks/google-ads/:keyId`                                                                                                             | `google_key` in body = intake key                             | Google Ads lead-form webhook; always 200 for authenticated calls                                                                                                                                                                           |
| `GET /leads?brandId=&status=&q=&page=` · `GET /leads/:id`                                                                                      | `lead.read` or `lead.read_own`                                | phones/emails masked without `pii.view_full`                                                                                                                                                                                               |
| `POST /leads`                                                                                                                                  | `lead.create` (brand visible)                                 | manual entry; 400 with field errors if invalid                                                                                                                                                                                             |
| `GET/POST /lead-sources` · `PATCH /lead-sources/:id`                                                                                           | read: any lead/campaign permission · write: `campaign.manage` |                                                                                                                                                                                                                                            |
| `GET/POST /campaigns` · `PATCH /campaigns/:id`                                                                                                 | same                                                          | `utmCampaign` auto-links enquiries                                                                                                                                                                                                         |
| `GET/POST /intake-keys` · `DELETE /intake-keys/:id`                                                                                            | `integration.manage`                                          | key returned once; only SHA-256 stored                                                                                                                                                                                                     |
| `GET /intake-exceptions?status=` · `POST /:id/resolve` · `POST /:id/discard`                                                                   | `lead.import`                                                 | resolve runs the corrected lead through the pipeline                                                                                                                                                                                       |
| `POST /lead-imports/validate` · `POST /lead-imports` · `POST /lead-imports/:id/rows` · `POST /lead-imports/:id/complete` · `GET /lead-imports` | `lead.import`                                                 | ≤ 500 rows per request; rows idempotent per import + row number                                                                                                                                                                            |

## Phase 5 — duplicates and lead workspace

| Method & path                                    | Permission                               | Notes                                                                                                                          |
| ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /leads/:id`                                 | lead visible                             | adds `mergedInto`, `mergedLeads`, `openDuplicateSuggestions`, `originalAttribution`, `canEdit`; enquiries include merged leads |
| `GET /leads/:id/timeline`                        | lead visible                             | enquiries + lead events, newest first                                                                                          |
| `POST /leads/:id/notes`                          | `lead.edit` in the lead's brand          | append-only NOTE event                                                                                                         |
| `PATCH /leads/:id/profile`                       | `lead.edit` in the lead's brand          | fullName, phone, email, city, language, courseId; 409 `PHONE_BELONGS_TO_OTHER_PERSON` (+ suggestion)                           |
| `GET /duplicates?status=OPEN\|MERGED\|DISMISSED` | `lead.merge` over all brands of the pair |                                                                                                                                |
| `GET /duplicates/:id?survivor=A\|B`              | same                                     | preview with merge plan                                                                                                        |
| `POST /duplicates/:id/merge`                     | same                                     | `{ survivor, fields: {fullName, phone, email, city}, note? }`                                                                  |
| `POST /duplicates/:id/dismiss`                   | same                                     | `{ note }`                                                                                                                     |
| `POST /duplicates/scan`                          | `lead.merge` at organization scope       | re-scan all people                                                                                                             |

## Phase 6 — allocation

| Method & path                                                                                     | Permission                                             | Notes                                                                  |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `GET/PATCH /allocation/settings?brandId`                                                          | view\*; edit: `allocation.manage`                      | enabled, respectWorkingHours, defaultStrategy                          |
| `GET/POST /allocation/rules`, `PATCH/DELETE /allocation/rules/:id`, `PUT /allocation/rules/order` | view\*; changes: `allocation.manage` in the brand      | each change bumps the rule version                                     |
| `GET /allocation/queue?brandId`                                                                   | view\*                                                 | unassigned active leads                                                |
| `POST /allocation/queue/allocate?brandId&ignoreWorkingHours`                                      | `lead.assign`                                          | drain the queue                                                        |
| `GET /allocation/executives?brandId`                                                              | view\*                                                 | load, capacity, languages, availability, leave                         |
| `GET /allocation/runs?brandId`                                                                    | view\*                                                 | recent decisions with exclusion reasons                                |
| `POST /leads/:id/allocate`                                                                        | `lead.assign` in the lead's brand                      | retry automatic allocation                                             |
| `POST /leads/:id/assign`                                                                          | `lead.assign` (no owner) / `lead.reassign` (has owner) | `{ userId, reason }`; team leaders only within their team              |
| `GET /leads/:id/assignments`                                                                      | lead visible                                           | ownership history, newest first; `GET /leads/:id` now includes `owner` |
| `GET/PUT /me/availability`                                                                        | signed in                                              | `{ isAvailable }`                                                      |
| `GET/POST /users/:id/leaves`, `DELETE /leaves/:id`                                                | self, or `user.manage` over the user                   | `{ startDate, endDate, reason? }`                                      |
| `GET /notifications?unread`, `POST /notifications/read`, `POST /notifications/:id/read`           | signed in                                              | own notifications only                                                 |

view\* = any of `lead.assign`, `lead.reassign`, `allocation.manage` in the brand (otherwise 404).

## Phase 7 — tasks and SLA

| Method & path                                                     | Permission                                                      | Notes                                                                           |
| ----------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET /tasks?view=mine\|team&status&due&dueBefore&ownerId&brandId` | own tasks; `view=team` needs `task.manage` (brand or own teams) | sorted by due time; `overdue` flag, `allowedOutcomes`                           |
| `GET /leads/:id/tasks`, `POST /leads/:id/tasks`                   | lead visible; create needs `lead.edit` (own) or `task.manage`   | `{ type, dueAt, title?, priority?, notes?, ownerId? }`                          |
| `POST /tasks/:id/complete`                                        | task owner or `task.manage` over it (else 404)                  | `{ outcome, notes?, nextTask? }`; 400 `INVALID_OUTCOME`, `NEXT_ACTION_REQUIRED` |
| `POST /tasks/:id/reschedule`                                      | same                                                            | `{ dueAt, reason? }`                                                            |
| `POST /tasks/:id/cancel`                                          | same                                                            | `{ reason, nextTask? }`                                                         |
| `POST /leads/:id/hold`, `POST /leads/:id/resume`                  | `lead.edit` in the lead's brand                                 | hold `{ reason, until? }` pauses the SLA; resume `{ nextTask? }`                |
| `GET /leads/:id/sla`                                              | lead visible                                                    | `{ current: instance + elapsed (working, calendar) + events \| null }`          |
| `GET /sla/overview?brandId`                                       | `task.manage` or `allocation.manage` in the brand               | active counts, last 30 days, priority queue, watch list                         |
| `GET /ops/jobs?status`, `POST /ops/jobs/:id/retry`                | `settings.manage` or `allocation.manage`                        | failed (DEAD) jobs and requeue                                                  |
| `GET\|POST /internal/tick`                                        | `Authorization: Bearer $CRON_SECRET`                            | runs due jobs and drains queues; for schedulers only                            |

## Phase 8 — engagement

| Method & path                                                                               | Permission                                                        | Notes                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /engagement/providers`                                                                 | signed in                                                         | which channels are live (`sandbox` true only outside production)                                                                                                                  |
| `POST /leads/:id/calls`                                                                     | `lead.edit` on a visible lead                                     | `{ direction, startedAt, durationSec?, outcome, notes?, providerRef? }`; outbound resolves the SLA                                                                                |
| `POST /leads/:id/calls/dial`                                                                | same                                                              | click-to-call; 409 `TELEPHONY_NOT_CONFIGURED`                                                                                                                                     |
| `GET /leads/:id/messages`, `POST /leads/:id/messages`                                       | lead visible / `lead.edit`                                        | `{ channel: WHATSAPP\|EMAIL, templateId?, subject?, body? }`; 409 `OPTED_OUT`, `WHATSAPP_NOT_CONFIGURED`; 400 `TEMPLATE_REQUIRED`, `TEMPLATE_NOT_APPROVED`, `TEMPLATE_INCOMPLETE` |
| `POST /leads/:id/contact-preference`                                                        | `lead.edit`                                                       | `{ doNotContact, reason }`                                                                                                                                                        |
| `GET /message-templates?brandId`, `POST`, `PATCH /:id`                                      | read: `brand.read`; write: `campaign.manage` or `settings.manage` | status DRAFT / APPROVED / ARCHIVED                                                                                                                                                |
| `GET /appointments?mine&status&from&to`                                                     | own; `mine=false` needs `task.manage`                             |                                                                                                                                                                                   |
| `GET /leads/:id/appointments`, `GET /leads/:id/counsellors`, `POST /leads/:id/appointments` | lead visible / `lead.edit`                                        | `{ counsellorId, startsAt, durationMinutes, mode, location? }`; 409 `APPOINTMENT_CONFLICT`                                                                                        |
| `POST /appointments/:id/complete\|reschedule\|cancel`                                       | counsellor, lead owner, creator or `task.manage`                  | complete `{ attended, summary, nextTask? }`                                                                                                                                       |
| `POST /webhooks/sandbox/whatsapp`                                                           | none — **dev/test only**, 404 in production                       | simulates receipts `{type:'status', providerRef, status}` and replies `{type:'inbound', brandId, from, text}`                                                                     |

## Phase 9 — pipeline

| Method & path                                      | Permission                                                       | Notes                                                                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /leads/:id/stage`                             | lead visible                                                     | stages with required fields (present/missing) and `canEnter`                                                                   |
| `POST /leads/:id/stage-transitions`                | `pipeline.transition` + `lead.edit`; backward also `task.manage` | `{ toStage, reason? }`; 400 `STAGE_REQUIREMENTS_MISSING` (details.missing), `SYSTEM_STAGE`, `REASON_REQUIRED`, `LEAD_NOT_OPEN` |
| `POST /leads/bulk-transition`                      | same, per lead                                                   | `{ leadIds (≤100), toStage, reason? }` → `{ moved, refused, results[] }`                                                       |
| `GET /pipeline?brandId&ownerId&courseId&mine`      | lead visibility                                                  | open leads by stage with counts                                                                                                |
| `GET /leads?stage&ownerId=me\|none\|uuid&courseId` | lead visibility                                                  | new list filters                                                                                                               |
| `GET/PUT /leads/:id/qualification`                 | visible / `lead.edit`                                            | changed fields logged and audited                                                                                              |
| `POST /leads/:id/counselling`                      | `lead.edit`                                                      | record a past session `{ counsellorId, heldAt, mode, attended, summary, nextTask? }`                                           |
| `GET/POST /leads/:id/quotations`                   | visible / `lead.edit` + `pipeline.transition`                    | `{ courseId, batchId?, discountMinor, discountReason?, validDays }`                                                            |
| `POST /quotations/:id/accept\|reject`              | same                                                             | reject `{ reason }`; 400 `QUOTATION_EXPIRED`                                                                                   |
| `GET/POST /saved-views`, `DELETE /saved-views/:id` | own views only                                                   | `{ page: leads\|pipeline, name, filters }`                                                                                     |

## Phase 10 — recovery

| Method & path                                     | Permission                                                                                      | Notes                                                                                                                                |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /leads/:id/lost`                            | `lead.edit` + `pipeline.transition`; plan CLOSE on a recoverable reason needs `recovery.manage` | `{ lossReasonId, notes, plan: RECOVER\|CLOSE }`; 409 `OPTED_OUT`, 400 `REASON_NOT_RECOVERABLE`, `RECOVERY_DISABLED`, `LEAD_NOT_OPEN` |
| `GET /leads/:id/recovery`                         | lead visible                                                                                    | cases with attempts, status history                                                                                                  |
| `GET /recovery?view=mine\|all&status&brandId`     | own cases; `view=all` needs `recovery.manage`                                                   | queue with due / awaiting-manager flags                                                                                              |
| `POST /recovery/:id/start`                        | `recovery.manage`                                                                               | start before the cooldown ends; 400 `OUTSIDE_WORKING_HOURS`                                                                          |
| `POST /recovery/:id/attempts`                     | recovery owner or `recovery.manage`                                                             | `{ channel, outcome, notes?, offeredCourseId?, nextAttemptAt?, nextTask? }` (nextTask required for INTERESTED)                       |
| `POST /recovery/:id/close`                        | `recovery.manage`                                                                               | `{ reason }` → lead CLOSED_LOST                                                                                                      |
| `GET/PUT /recovery/policy?brandId`                | read: brand visible; write: `settings.manage`                                                   |                                                                                                                                      |
| `GET /loss-reasons?brandId`, `POST`, `PATCH /:id` | read: brand visible; write: `settings.manage`                                                   | `{ brandId, code, label, recoverable }`                                                                                              |

## Phase 11 — admissions and documents

| Method & path                                           | Permission                                                 | Notes                                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `POST /leads/:id/admission`                             | `lead.edit` + `pipeline.transition`, or `admission.manage` | `{ courseId?, batchId?, quotationId?, legalName? }` (defaults from the accepted quotation); 409 `ADMISSION_EXISTS` |
| `GET /leads/:id/admission`, `GET /admissions/:id`       | lead visible                                               | checklist, files (only with `document.view`), history, seats, handover                                             |
| `GET /admissions?status&brandId`                        | `admission.manage`                                         | queue                                                                                                              |
| `PATCH /admissions/:id/student`                         | as start                                                   | student profile; audit logs field names only                                                                       |
| `POST /admissions/:id/documents/:typeId`                | as start                                                   | multipart `file` (PDF/JPG/PNG/WEBP, ≤ 4 MB); 400 `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`                         |
| `POST /admission-documents/:id/verify\|reject`          | `admission.manage`                                         | reject `{ reason }`                                                                                                |
| `POST /document-files/:id/link`                         | `document.view`                                            | → `{ url, expiresAt }` (5 minutes)                                                                                 |
| `GET /documents/download?token=`                        | signed token                                               | attachment; 410 `LINK_EXPIRED`; audited                                                                            |
| `POST /admissions/:id/approve`                          | `admission.manage` (+ `course.manage` for an override)     | `{ overrideCapacityReason? }`; 400 `DOCUMENTS_INCOMPLETE`, 409 `BATCH_FULL`                                        |
| `PATCH /admissions/:id/batch`                           | `admission.manage`                                         | `{ batchId, overrideCapacityReason? }`                                                                             |
| `POST /admissions/:id/defer\|resume\|cancel`            | `admission.manage`                                         | defer/cancel `{ reason }`; 400 `USE_REFUND_FLOW` for confirmed                                                     |
| `POST /lms-handovers/:id/mark-done`                     | `admission.manage`                                         | manual handover                                                                                                    |
| `GET /batches/:id/seats`                                | `course.read`                                              | capacity, used, available                                                                                          |
| `GET/POST /document-types`, `PATCH /document-types/:id` | read: brand visible; write: `settings.manage`              |                                                                                                                    |
| `GET/PUT /courses/:id/document-requirements`            | read: brand visible; write: `settings.manage`              | `{ requirements: [{ documentTypeId, required }] }`                                                                 |
| `GET/PUT /admission-settings?brandId`                   | read: brand visible; write: `settings.manage`              | `{ numberFormat, requireApprovalToConfirm }`                                                                       |

Confirmation has no endpoint in this phase: per D-006 it is triggered by the first verified payment (Phase 12).

## Phase 12 — payments and finance

| Method & path                                                | Permission                                            | Notes                                                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /admissions/:id/finance`                                | `payment.read`, or sales working the lead             | plan (created on first view), schedule with paid/due, payments, refunds, links                                   |
| `PUT /fee-plans/:id/schedule`                                | `payment.record`; sales only before the first payment | `{ mode: EQUAL, count, firstDueDate, intervalDays }` or `{ mode: CUSTOM, instalments }`; 400 `SCHEDULE_MISMATCH` |
| `POST /fee-plans/:id/adjustments`                            | `payment.record`                                      | `{ amountMinor (signed), reason }`                                                                               |
| `POST /fee-plans/:id/payment-links`                          | sales working the lead                                | `{ amountMinor? }` → attempt with `checkoutUrl`; 409 `GATEWAY_NOT_CONFIGURED`                                    |
| `GET /payment-attempts/:id`, `POST …/check`                  | as finance view                                       | `check` asks the gateway server-side                                                                             |
| `POST /fee-plans/:id/payments`                               | `payment.record`                                      | manual verified payment `{ amountMinor, method, reference?, receivedAt }`; 400 `OVERPAYMENT`                     |
| `GET /payments/:id/receipt`                                  | as finance view                                       | receipt (not a tax invoice)                                                                                      |
| `POST /payments/:id/refunds`                                 | `refund.request`                                      | `{ amountMinor, reason }`; 400 `REFUND_TOO_LARGE`                                                                |
| `POST /refunds/:id/approve\|reject\|paid`                    | `refund.approve` (approver ≠ requester)               | paid `{ method, reference, paidOn }`                                                                             |
| `GET /finance/refunds?status`, `GET /finance/reconciliation` | `payment.read` / `refund.approve`                     |                                                                                                                  |
| `POST /admissions/:id/confirm`                               | `admission.manage`                                    | retry a blocked confirmation; 400 `NO_VERIFIED_PAYMENT`                                                          |
| `GET/PUT /finance-settings?brandId`                          | read: brand visible; write: `settings.manage`         |                                                                                                                  |
| `POST /webhooks/payments/:provider`                          | gateway signature over the raw body                   | 401 `INVALID_SIGNATURE`; duplicates ignored                                                                      |
| `GET /sandbox/checkout/:orderId`, `POST …/complete`          | none — **development/test only**, 404 in production   | sandbox hosted page that sends a signed webhook                                                                  |

## Phase 13 — reports, targets and incentives

Report filters (all reports): `from`, `to` (YYYY-MM-DD, brand or organization time zone), `brandId?`, `teamId?`,
`userId?`, `courseId?`, `sourceId?`, `campaignId?`, `mine=true|false`. Every response repeats the period, time zone and
date basis. Definitions: `docs/KPI.md`.

| Method & path                                           | Permission                                                         | Notes                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reports/summary`                                  | `report.read` (scope of the grant); otherwise own numbers only     | metrics, funnel, revenue and outstanding per currency; 404 for a brand / person outside scope                                                 |
| `GET /reports/breakdown?by=`                            | as summary                                                         | `executive\|course\|source\|campaign\|brand`; campaign and source rows add spend, CPL and CPA                                                 |
| `GET /reports/drilldown?metric=`                        | as summary                                                         | the records behind a number (`leadsCreated`, `assigned`, `contacted`, `lost`, `recovered`, `admissionsConfirmed`, `payments`, `overdueTasks`) |
| `GET /reports/export?report=`                           | `report.export` + as summary                                       | CSV of `summary`, `breakdown` (`by`) or `drilldown` (`metric`); audited `report.exported`                                                     |
| `GET /targets?periodStart&periodEnd&brandId`            | own targets; others with `report.read` / `target.manage`           | each with `achieved` (same KPI records)                                                                                                       |
| `POST /targets`, `PATCH /targets/:id`                   | `target.manage` over the brand (organization targets: org-wide)    | `{ scope, brandId?, teamId?, userId?, courseId?, metric, periodStart, periodEnd, value, currency? }`; PATCH `{ value }`; audited              |
| `GET /ad-spend?brandId`, `POST /ad-spend`               | read: `campaign.manage` or `report.read`; write: `campaign.manage` | `{ campaignId, month: YYYY-MM, amountMinor }` — one row per campaign and month (upsert), brand currency                                       |
| `GET /incentive-rules?brandId`, `POST /incentive-rules` | read: `report.read` or `target.manage`; write: `target.manage`     | same name → next version (append-only)                                                                                                        |
| `GET /incentive-runs?brandId`, `POST /incentive-runs`   | as rules                                                           | `{ ruleId, periodStart, periodEnd }` → DRAFT preview with lines and inputs; 400 `RULE_NOT_EFFECTIVE`                                          |
| `GET /incentive-runs/:id`                               | as rules (404 otherwise)                                           | run with lines (EARNED / CLAWBACK)                                                                                                            |
| `POST /incentive-runs/:id/approve`                      | `target.manage`, not the creator                                   | locks the run; 409 `RUN_APPROVED`                                                                                                             |

## Phase 14 — AI assistance

Advisory and in-house (A-045, `docs/AI-REVIEW.md`). Off by default per brand.

| Method & path                                                | Permission                                                         | Notes                                                                                                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /leads/:id/ai`                                          | can see the lead (404 otherwise)                                   | `{ enabled:false }` or score (method, model version, probability, band, confidence, prior, factors, fallback reason, degraded), override, effective band, suggestions |
| `POST /leads/:id/ai/override`                                | `lead.edit` on the lead's brand                                    | `{ band: HIGH\|MEDIUM\|LOW, reason (≥ 5 chars) }`; audited `lead_priority.overridden`; 400 `AI_DISABLED`                                                              |
| `POST /leads/:id/ai/suggestions/:kind/accept`                | `lead.edit`                                                        | creates a task (or, for `SUGGEST_COURSE`, sets the course — audited); 400 `SUGGESTION_NOT_AVAILABLE`, `UNKNOWN_SUGGESTION`                                            |
| `POST /leads/:id/ai/suggestions/:kind/dismiss`               | `lead.edit`                                                        | `{ reason? }`; hidden for 7 days                                                                                                                                      |
| `GET /ai-settings?brandId`, `PUT /ai-settings?brandId`       | read: `settings.manage` or `report.read`; write: `settings.manage` | `{ enabled, scoringEnabled, nextActionsEnabled, highThresholdBp, mediumThresholdBp, minTrainingSize }`; audited                                                       |
| `POST /ai-settings/:brandId/train`, `GET /ai-models?brandId` | `settings.manage`                                                  | train now (new version); model history                                                                                                                                |
| `GET /leads?sort=priority`                                   | as lead list                                                       | effective priority (override, else score) first; each row has `priority: { band, score }`                                                                             |

## Phase 15 — operations

| Method & path              | Auth                                | Notes                                                                                                         |
| -------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /internal/status`     | `Authorization: Bearer CRON_SECRET` | 200 when healthy, 503 with `problems` (overdue, stuck or dead-lettered jobs); counts only (`docs/RUNBOOK.md`) |
| `GET /leads?sort=priority` | as lead list                        | (Phase 14)                                                                                                    |

Rate limits (429): 300 requests/min per signed-in session (`THROTTLE_PER_MINUTE`), 3,000/min per IP
(`THROTTLE_IP_PER_MINUTE`), sign-in and password routes 10/min per IP + e-mail and 100/min per IP, intake 120/min per
key (`INTAKE_PER_MINUTE`).

## Dashboard performance report (D-008)

| Method & path             | Permission                                               | Notes                                                                                                                                                                                                                     |
| ------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reports/me?from&to` | any user who works leads (`lead.read` / `lead.read_own`) | own `current` and `previous` metrics (previous = same number of days before `from`), `trend` per local day, `funnel`, `teamAverage` (aggregates only; `{ members, hidden: true }` under 3 members; `null` without a team) |

## Lead source connections (A-047, A-048)

| Method & path                        | Auth                                            | Notes                                                                                                                                                                                           |
| ------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /webhooks/meta`                 | `hub.verify_token` = `META_VERIFY_TOKEN`        | Meta subscription check; returns `hub.challenge`; 404 when Meta is not configured                                                                                                               |
| `POST /webhooks/meta`                | `X-Hub-Signature-256` (HMAC-SHA256, app secret) | `leadgen` changes → one job per lead (`meta.lead:<id>`); unknown or paused pages ignored; 401 bad signature                                                                                     |
| `GET /meta-connections?brandId`      | `integration.manage`                            | pages with status, last lead, last error; the token is never returned                                                                                                                           |
| `POST /meta-connections`             | `integration.manage`                            | `{ brandId, sourceId, pageId, pageName, accessToken }`; subscribes the page; 400 `META_SUBSCRIBE_FAILED`, 409 `PAGE_ALREADY_CONNECTED` / `META_NOT_CONFIGURED` / `SECRETS_KEY_MISSING`; audited |
| `PATCH /meta-connections/:id`        | `integration.manage`                            | `{ status?: ACTIVE\|PAUSED, pageName?, sourceId?, accessToken? }`; audited                                                                                                                      |
| `POST /intake/leads` (Google Sheets) | intake key of a GOOGLE_SHEETS source            | same as website intake; the generated Apps Script sends `externalId` = sheet:tab:row (idempotent)                                                                                               |

## Quick messages (A-049)

| Method & path                             | Permission                    | Notes                                                                                                                         |
| ----------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `GET /leads/:id/messages/quick?category=` | can edit the lead (404 / 403) | per channel (WHATSAPP, EMAIL, SMS): `ready`, template, recipient, rendered subject/body, or `code` + `reason`                 |
| `POST /leads/:id/messages/quick`          | can edit the lead             | `{ category, channels[] }` → one queued message per ready channel; `results` per channel; 400 `NOTHING_SENT` when none can go |
| `POST/PATCH /message-templates`           | unchanged                     | + `category` (COURSE_DETAILS, COLLEGE_DETAILS, FOLLOW_UP, FEE_DETAILS, GENERAL); channel SMS                                  |
| `PATCH /brands/:id`                       | `brand.manage`                | + `contactPhone`, `contactEmail`, `website`, `address` (used in messages)                                                     |

## Mobile app (A-050)

| Method & path                                         | Permission                    | Notes                                                                                                                                                     |
| ----------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/login`, `POST /auth/refresh`              | public                        | with header `x-crm-client: mobile`: the body carries `refreshToken` (+ expiry), no cookies; refresh takes `{ refreshToken }` and rotates it (reuse → 401) |
| `POST /me/push-devices`                               | signed in                     | `{ token: ExponentPushToken[…], platform: ios\|android\|web, appVersion? }`; registers or moves the phone to this user; 400 on a malformed token          |
| `POST /me/push-devices/remove`                        | signed in                     | `{ token }` → `{ removed }`; on sign-out                                                                                                                  |
| `GET /leads/:id/messages/personal-whatsapp?category=` | can edit the lead (404 / 403) | `{ ready, recipient, body, url: https://wa.me/<digits>?text=… }` or `{ ready: false, code: NO_TEMPLATE \| OPTED_OUT \| NO_PHONE …, reason }`              |
| `POST /leads/:id/messages/personal-whatsapp`          | can edit the lead             | `{ category }` → `{ activityId }`: outbound WHATSAPP activity, provider `personal-whatsapp`; 409 when opted out                                           |
| job `push.send` (key `push:<notificationId>`)         | system                        | sends a new notification to the user's active phones through Expo; retried, then dead-lettered                                                            |

## Management insights and assistant (A-051, A-052)

| Method & path                                  | Permission                                              | Notes                                                                                                                                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /insights?from&to&brandId&teamId`         | `report.read` at team level or above (403 for own-only) | insights in scope vs the previous period of the same length; default last 7 days; `{ period, previous, counts, insights[{ key, kind, severity, subject, title, detail, evidence, action }], headline }`         |
| `GET /assistant`                               | signed in                                               | `{ enabled, briefEnabled, monthlyQuestionLimit, usedThisMonth, configured, provider, sandbox, canAsk, canManage }`                                                                                              |
| `PATCH /assistant/settings`                    | `settings.manage` at organization scope                 | `{ enabled?, briefEnabled?, monthlyQuestionLimit? }`; audited                                                                                                                                                   |
| `POST /assistant/ask`                          | `report.read` at team level or above                    | `{ question, history? }` → `{ id, status, answer, toolsUsed, usage, provider, sandbox }`; 409 `ASSISTANT_OFF` / `ASSISTANT_NOT_CONFIGURED`, 429 `ASSISTANT_LIMIT`, 502 `ASSISTANT_FAILED`; recorded and audited |
| `GET /assistant/questions?all=`                | own; `all=true` needs `settings.manage` (organization)  | last 50 questions and briefs with tools used and tokens                                                                                                                                                         |
| jobs `insights.digest`, `insights.digest.user` | system                                                  | Mondays from 08:00 organization time; keys `insights.digest:<org>:<date>`, `insights.digest.user:<user>:<date>`; notification `INSIGHTS_DIGEST` (pushed) + e-mail, with the AI brief when on                    |

## MQL report (A-053)

| Method & path                                         | Permission                            | Notes                                                                                                                                                                                                                               |
| ----------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reports/mql?from&to&brandId&teamId&userId&mine` | `report.read` (scope as every report) | `{ definition, dateBasis, totals { leadsCreated, leadsCreatedNowMql, mqlRatePct, mqls, admitted, mqlToAdmissionPct, cost[] }, previous, trend { granularity, points }, breakdowns { source, campaign, course, brand, executive } }` |
| `GET /reports/export?…&report=mql`                    | `report.export`                       | CSV: totals and every breakdown; audited                                                                                                                                                                                            |
| assistant tool `get_mql`                              | as `/assistant/ask`                   | same figures for "Ask the CRM"                                                                                                                                                                                                      |
