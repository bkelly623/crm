# Email promotion — review fixes (self-test release)

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`. Local only: no schema install, deploy, env change, Git, or real send/message was performed. No secrets are in code, logs or this report.

## Outcome

- **Self-test is usable now** (after schema install + Zoho connected): an admin can send each of the 3 emails to the verified sender mailbox only, even before a postal address exists (a visible placeholder is shown) and even without mailbox folder access.
- **Automatic prospect delivery stays held.** Release requires a postal address, a usable Zoho connection, the `ZohoMail.folders.READ` scope, and a complete sync of every incoming folder with nothing awaiting review. The current production connection was authorized without the folder scope, so release is blocked with a clear message until Zoho Mail is reconnected.

## Changes

### Sender profile and copy
- Signature phone defaults to **(610) 300-3001** (published on get247roi.com) when blank; an admin can override it. Profile now reports `phoneIsDefault`.
- New optional **demo phone** (validated, normalized). Only when set, email 1 adds "Call {{demo_phone}} to try our AI voice demo." and email 3 adds "You can also call {{demo_phone}} to try our AI voice demo." No automatic SMS demo is promised. Templates support optional `{{#field}}…{{/field}}` blocks.
- Postal address: not invented. It is required for prospect delivery only; tests and previews show "[Postal address not set: required before any prospect email]".
- All 3 previews verified in tests: subjects match the approved copy, the signature block is Brendan / 247ROI / phone / https://www.get247roi.com / brendan@get247roi.com, the trial terms state card required + automatic billing unless cancelled before the trial ends, $97/month MCTB, AI voice from $297/month confirmed before signup. No "no commitment / no card / no automatic billing", no discount, end date or guarantee, no unrendered `{{`.

### Dispatcher (claim and immediately before transport)
`eligibility()` in `src/lib/sequences/store.ts` re-reads current facts:
- enrollment must still be `active` (paused/stopped/removed → claim released, nothing sent);
- global delivery release must still be on (held → claim released, enrollment untouched);
- recipient not suppressed (→ stopped with the suppression reason);
- lead exists, not DNC (`sdr_status = 'dnc'`), not trashed, and its saved email still canonicalizes to the enrolled recipient (→ stopped `lead_ineligible`);
- the enrolling user is admin/sales_manager or still the lead's setter/closer (→ stopped `assignment_changed`).

It runs inside the claim transaction, again before the token request, and again inside `ZohoEmailSender.send` **after the token refresh and sender check, right before the provider POST** (`PreTransportGuard`). A blocked guard returns `not_sent`; the claim row is deleted so no ledger entry is left.

### Mailbox coverage (official docs)
- The list API ([get-emails-list](https://www.zoho.com/mail/help/api/get-emails-list.html)) does not document which folder is read when `folderId` is omitted, so the code no longer relies on it.
- Folders are listed via `GET /api/accounts/{accountId}/folders` ([get-all-folder-details](https://www.zoho.com/mail/help/api/get-all-folder-details.html), scope `ZohoMail.folders.READ`). Every folder except types Sent/Drafts/Templates/Outbox is scanned by explicit `folderId` (Inbox, Spam, Trash, Snoozed, custom folders, unknown types). An Inbox folder must exist; any folder/list failure or malformed shape fails the sync (delivery held). `folders_scanned` is recorded.
- Missing folder scope → `folder_scope_missing`; release returns "Automatic delivery needs mailbox folder access … Reconnect Zoho Mail to grant it." The templates page shows the same blocker and says test emails still work.
- `ZOHO_SCOPES` now requests `ZohoMail.folders.READ` in addition to accounts.READ, messages.CREATE, messages.READ.

### Historical mail
- A message from an enrolled address counts as a **reply** only if an enrollment for that address existed when it was received; replies stop only enrollments created at or before the received time. Older mail is ignored.
- **Opt-outs and bounces are honored regardless of date** (address suppressed).

### Test send target
Unchanged contract, re-verified: recipient is always the verified connection mailbox (`token.sender`); the request body accepts only `{clientKey, step}`; all test-send ledger rows have that single recipient.

## Changed files (this turn)
- `src/lib/sequences/templates.ts`, `src/lib/sequences/sender.ts`, `src/lib/sequences/store.ts`, `src/lib/sequences/delivery.ts`
- `src/lib/zoho/config.ts`, `src/lib/zoho/oauth.ts`, `src/lib/zoho/sender.ts`, `src/lib/zoho/mailbox.ts`
- `src/app/api/sequences/sender-profile/route.ts`, `src/app/dashboard/sequences/templates/page.tsx`, `src/components/sequences/template-admin.tsx`
- `docs/schema-drafts/email-sequences.sql`
- Tests: `tests/sequence-template-admin.test.tsx`, `tests/zoho-connection.test.ts`, `tests/local-db/email-delivery.integration.ts`, `tests/local-db/email-sequences.integration.ts`, `tests/local-db/zoho-connection.integration.ts`
- This report.

## Tests executed
- `npx tsc --noEmit` — clean.
- `npm run lint` — clean (0 warnings).
- `npx vitest run` — 90 files, 1082 tests passed.
- `vitest --config tests/local-db/vitest.config.ts` on email-delivery, email-sequences, zoho-connection, sms-inbox, lead-activities, lead-history — 6 files, 11 tests passed (local staging `127.0.0.1:55437/crm_local_staging` only).
- `npm run build` — success.

New local-DB coverage in `email-delivery.integration.ts`:
- For DNC, trashed, email changed, reassigned (non-manager enroller no longer setter/closer), suppression, pause and global hold, each change is injected **during a slow token refresh** after the claim. The result is `not_sent` every time, with no provider send, no ledger row, and the right stop or hold. A DNC set before dispatch is stopped at claim without any token use.
- Mutation check: with the transport guard disabled, the test fails at the first case.
- Without the folder scope, release is refused and self-tests still send, including the demo-line render. When the folder listing fails (403), release is refused. With the scope, only Inbox, Spam and the custom folder are read, `folders_scanned = 3`, and losing the scope later holds the scheduler.
- A historical (pre-enrollment) message is ignored. A post-enrollment reply in a custom folder stops the enrollment. A pre-enrollment opt-out still suppresses. A bounce in Spam suppresses.

## Production install and seed (parent-owned, in order)
1. SQL (Supabase SQL editor, as the owner role), in this order:
   1. `docs/schema-drafts/zoho-mail.sql`
   2. `docs/schema-drafts/email-sequences.sql`
   Both are idempotent `CREATE TABLE IF NOT EXISTS` with RLS enabled, no policies, and revokes from PUBLIC/anon/authenticated. If an **earlier draft** of `email-sequences.sql` was already applied, also run:
   ```sql
   ALTER TABLE email_sender_profile ADD COLUMN IF NOT EXISTS demo_phone text CHECK (demo_phone IS NULL OR demo_phone ~ '^\([0-9]{3}\) [0-9]{3}-[0-9]{4}$');
   ALTER TABLE email_mailbox_sync ADD COLUMN IF NOT EXISTS folders_scanned integer NOT NULL DEFAULT 1 CHECK (folders_scanned > 0);
   ALTER TABLE email_mailbox_sync ALTER COLUMN folders_scanned DROP DEFAULT;
   ALTER TABLE email_enrollments DROP CONSTRAINT IF EXISTS email_enrollments_stop_reason_check;
   ALTER TABLE email_enrollments ADD CONSTRAINT email_enrollments_stop_reason_check CHECK (stop_reason IN ('reply','bounce','opt_out','complaint','send_rejected','lead_ineligible','assignment_changed'));
   ```
2. Vercel env (Production) via `scripts/sync-vercel-env.sh`. Names only, values are never pasted in chat:
   - `ZOHO_OAUTH_BASE_URL=https://crm-sepia-xi.vercel.app`
   - `ZOHO_MAIL_SENDER=brendan@get247roi.com`
   - `ZOHO_TOKEN_ENCRYPTION_KEY`: 32 random bytes, base64.
   - `EMAIL_DISPATCH_SECRET`: at least 32 characters. Needed only when a scheduler is wired.
3. Deploy.
4. Zoho API console: the redirect URI must be exactly `https://crm-sepia-xi.vercel.app/api/integrations/zoho/callback`. Enter the Client ID and secret in Settings → Email (admin), then **Connect / Reconnect Zoho Mail** to grant the four scopes, including `ZohoMail.folders.READ`.
5. Sequences → Templates (admin):
   1. Press "Load approved promotion copy", review the 3 previews, and publish (becomes version 2).
   2. Leave the signature phone blank to use (610) 300-3001.
   3. Enter the demo phone only once it is confirmed to route to the AI voice demo.
   4. Enter the postal address once the user provides it.
6. Press "Send test to myself" for each email and check the received messages in brendan@get247roi.com. The parent accepts the actual Zoho send response shape here.
7. Keep delivery **held**. Release only after the postal address is set, the folder-scope reconnect is done, the self-tests are accepted, and the user approves.

## Blockers / open items
- **Postal address:** it is not published on the website, so the user must supply it. Prospect delivery cannot be released without it.
- **Folder-scope reconnect:** the existing Zoho authorization lacks `ZohoMail.folders.READ`. Automatic release stays blocked until Zoho Mail is reconnected.
- **Send response shape:** the success response for Zoho's send endpoint is not documented. A send is recorded as `accepted` only with a numeric `data.messageId`; anything else is recorded as `unknown` and held. The parent's acceptance of a real self-test confirms the shape.
- **(610) 300-3001 routing:** the internal handoff associates this number with reception and the AI and missed-call text-back demos, but current public routing has not been handset-tested. Confirm it before setting it as the demo phone.
- **No scheduler is wired:** `/api/sequences/dispatch` requires the bearer `EMAIL_DISPATCH_SECRET`, and nothing calls it yet. Prospect email is sent only once a cron is added and delivery is released.
- **Reply detection is heuristic:** it uses sender address, subject and summary. Bounces that cannot be attributed hold delivery until an admin reviews them.
