# Email promotion and Zoho send report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`
Status: **local only.** Not deployed, schema not installed, no real email sent, no Zoho call made by the worker. All provider behavior below was exercised against an intercepted fake using the documented request shapes.

## Completed

### Approved copy, as a new version (never rewrites history)
- `src/lib/sequences/templates.ts`: `PROMOTION_STEPS` (3 emails: day 0, +3 business days, +5 business days ≈ a week later) and `TRIAL_TERMS`:
  > Both come with a 30-day free trial. There's no payment up front, but a card is required to start, and billing begins automatically when the trial ends unless you cancel before then. Missed-call text-back is $97/month after the trial. AI voice starts at $297/month; the actual price depends on your setup, and we confirm the exact price with you before you sign up.
- Signature: Brendan / 247ROI / `{{signature_phone}}` / https://www.get247roi.com / `{{sender_email}}` (the verified mailbox). Footer: unsubscribe line + `{{postal_address}}`.
- No "no card", "no commitment", discounts, end dates or guarantees (asserted in tests).
- Version 1 (original copy) stays as-is. The approved copy becomes current only when an admin loads it and publishes it as a new version. Existing enrollments keep their version.

### Admin preview/edit — `/dashboard/sequences/templates` (admin only; linked from Sequences)
- Shows the terms, all emails editable (subject, body, delay) with a live rendered preview using sample lead data and the real sender details.
- Missing signature phone or postal address shows "Preview incomplete: missing …" and sends hold.
- "Load approved promotion copy" → "Publish as new version" → confirm.
- Sender details form: signature phone (validated 10-digit US, normalized to `(610) 300-3001` form; blank allowed but blocks sending) and postal address (required for every email). No phone is assumed; the parent must enter the verified demo/signature number.
- "Send test to myself (brendan@get247roi.com)" per email, enabled only for the published version with a verified connection.
- Delivery release / hold with confirmation; list of mailbox messages needing review.

### Zoho sender adapter — `src/lib/zoho/sender.ts`
- `POST https://mail.zoho.com/api/accounts/{accountId}/messages` with `fromAddress` = verified mailbox, `toAddress`, `subject`, `content`, `mailFormat: "plaintext"`, `encoding: "UTF-8"`, `Authorization: Zoho-oauthtoken …` (docs: https://www.zoho.com/mail/help/api/post-send-an-email.html).
- Token from `zohoAccessToken()` (serial refresh, client-fingerprint and sender checks from the setup work) on every send.
- Outcomes: `accepted` only with `status.code 200` and a numeric-string `data.messageId`. The doc page shows no sample response, so any other 2xx shape is **unknown and held**, never "sent". 5xx/timeout/network → unknown. 401/429/sender mismatch → `not_sent` (claim released, step stays due). Other 4xx → rejected.
- Parent's first real test confirms the success response contains `data.messageId`; if it does not, test sends will show "unclear" and nothing is marked sent.

### TEST send — `POST /api/sequences/test-send`
- Admin, strict same-origin (Origin required). Body only `{clientKey, step}`; recipient is always the verified sender mailbox, never from the request.
- Subject `[TEST] …`, body begins "TEST EMAIL: sample lead data, sent only to … Not sent to any lead."
- Separate ledger `email_test_sends`; same client key replays without resending; one test per 30 seconds; never touches leads, enrollments or `email_sends`.

### Delivery gate and activation
- `email_sender_profile.delivery_released_at`: release requires complete sender details and a usable verified connection; hold is immediate.
- `email_enrollments.activated_at`: enrollments created before release (all current `pending_setup` rows) stay inert ("Awaiting activation") until an admin activates each one individually (`PATCH …/enrollments/{id}` `{action:"activate"}`, admin only; keeps its version). No bulk activation exists. Enrollments created by a button click after release are activated at enrollment.

### Scheduler — `GET|POST /api/sequences/dispatch`
- `Authorization: Bearer <EMAIL_DISPATCH_SECRET>` (≥32 chars, timing-safe); 503 if unset, 401 if wrong.
- Order: released → sender details complete → connection usable → **mailbox sync succeeds** → no unreviewed mailbox events → up to 10 due, active, activated enrollments. Unknown, not_sent or missing merge field stops the batch.
- Each dispatch: claim ledger row (unique per step) → suppression check at claim → re-check suppression and enrollment state immediately before transport (paused/stopped/removed releases the claim) → send → settle. Unknown held, never retried.

### Reply / opt-out / bounce detection — `src/lib/zoho/mailbox.ts`
- `GET https://mail.zoho.com/api/accounts/{accountId}/messages/view?start=…&limit=200&sortBy=date&sortorder=false` (docs: https://www.zoho.com/mail/help/api/get-emails-list.html), sender mailbox only, newest first, back to a stored watermark minus 6 h overlap (first run: 14 days or oldest live enrollment). More than 1,000 new messages, any HTTP error or unexpected shape → sync fails → delivery holds.
- Classification (idempotent by Zoho messageId, `email_mailbox_events`):
  - From an enrolled recipient: opt-out words (unsubscribe, opt out, remove me, take me off, stop) in the subject or the unquoted part of the summary → suppress + stop; otherwise reply → stop.
  - From mailer-daemon/postmaster or a bounce-like subject: exactly one enrolled address mentioned → bounce suppression + stop; otherwise **needs_review**, which holds all delivery until an admin marks it reviewed.
  - Anything else is recorded as ignored.

### Schema (draft, not installed) — `docs/schema-drafts/email-sequences.sql`
Added `activated_at/activated_by` on enrollments and tables `email_sender_profile`, `email_test_sends`, `email_mailbox_events`, `email_mailbox_sync`, all RLS on with revokes from PUBLIC/anon/authenticated. Install after or together with `zoho-mail.sql`.

## Files
- New: `src/lib/sequences/delivery.ts`, `src/lib/zoho/sender.ts`, `src/lib/zoho/mailbox.ts`, `src/app/api/sequences/{dispatch,test-send,sender-profile,mailbox-review}/route.ts`, `src/app/dashboard/sequences/templates/page.tsx`, `src/components/sequences/template-admin.tsx`, `tests/local-db/email-delivery.integration.ts`, `tests/sequence-template-admin.test.tsx`, this report.
- Modified: `src/lib/sequences/{templates,sender,store,view}.ts`, `src/app/api/sequences/enrollments/route.ts`, `src/app/api/sequences/enrollments/[id]/route.ts`, `src/components/sequences/enrollment-controls.tsx`, `src/app/dashboard/sequences/page.tsx`, `docs/schema-drafts/email-sequences.sql`, `tests/local-db/email-sequences.integration.ts`, `tests/email-sequences-api.test.ts`, `tests/email-sequences-ui.test.tsx`.
- Not touched: dialer, audio, 30-second rule, SMS, Zoho OAuth setup.

## Tests executed
- `tests/local-db/email-delivery.integration.ts` (real local Postgres, both schema drafts, fake Zoho): approved copy terms and banned phrases; v1 preserved after publishing v2; early enrollment stays on v1 unactivated; sender-profile auth/origin/phone validation/normalization; missing phone blocks tests and release; TEST send admin/origin/no recipient override, token refresh, exact request body, `[TEST]` subject, full signature and terms, replay, 30 s limit; no-messageId/5xx/network → unknown, 401 → not_sent, 400 → rejected; sender mismatch → not ready; test sends never touch `email_sends`; dispatch secret 503/401; held until released; early enrollment not sent after release; post-release enrollment activated and sent with v2 after a sync, ledger has numeric messageId; mailbox sync failure holds; reply before first send stops (quoted footer not treated as opt-out); opt-out and bounce suppress; unattributable bounce holds until reviewed (rep cannot review); missing phone holds; unknown outcome held and not retried; paused not sent; explicit activation sends v1 copy; hold stops delivery; only Zoho origins contacted.
- `tests/sequence-template-admin.test.tsx` (2): three emails and terms shown, missing phone preview alert, phone save updates preview with signature, explicit publish posts the approved steps, test send body is only `{clientKey, step}`, buttons disabled when unpublished/not connected, release needs confirmation.
- Updated: `tests/local-db/email-sequences.integration.ts` (activation gate, new tables in RLS check), `tests/email-sequences-api.test.ts`, `tests/email-sequences-ui.test.tsx`.
- Full suite 90 files / 1082 tests passed; local DB (delivery, zoho, sms, sequences, activities, history) 6 files / 11 tests passed; typecheck, lint, build pass.

## Blockers / not done
- **Real send unverified**: Zoho's send success shape is not shown in the docs; first real TEST send by the parent must confirm `data.messageId`.
- **List-view folder**: the docs do not state which folder `messages/view` returns without `folderId`. Reading folders needs a scope we did not request. Parent must confirm on the real mailbox that replies and bounces appear; if they don't, detection needs `folderId` (and possibly `ZohoMail.folders.READ`).
- Reply detection is heuristic on sender address, subject and Zoho's summary; unattributable bounces hold delivery for review rather than being guessed.
- Scheduler is not wired to a cron. Parent sets `EMAIL_DISPATCH_SECRET` and a Vercel cron/caller (e.g. every 15 min) after review.
- Signature/demo phone not set: parent enters the verified number on the templates page. Postal address must also be entered.
- No bulk activation; existing `pending_setup` enrollments need per-row activation (and stay on their original version).
- Pause between claim and transport is guarded by a re-check right before the provider call; a pause landing during the HTTP call itself cannot be stopped.
- Parent owns schema install (both drafts), deploy, env, and any real send.
