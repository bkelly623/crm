# Discovery report bridge — isolated, not deployed

New files only; no existing OAuth, dialer, configuration, Prisma schema or production database changes. No live Zoho requests were made. No new worker was launched.

## Contract decisions
- `envelope.to` is a one-element array, matching client-platform/lib/report-mail.mjs (the prose says one bare mailbox). All other fields, subject/text/PDF filename match that formatter.
- Enable only with `DISCOVERY_REPORT_BRIDGE_ENABLED=true` and service-specific `DISCOVERY_REPORT_BRIDGE_SECRET` >=32 UTF-8 bytes. No values were provisioned. HTTPS POST, no Origin, exact-body HMAC timestamp ±60 seconds, 524288-byte streaming limit. Errors use generic text.
- Resolver imported from existing Zoho OAuth module; fixed sender and CREATE scope enforced. Re-resolve before upload and again before send, account fenced against the original. US host only; redirects rejected; provider response bounded. No token storage/copy/logging.
- A durable reservation commits before upload. All reservations, including failures, consume fixed UTC-day budgets: 30 overall, 3 per lowercased-recipient hash. Single dedicated PostgreSQL advisory transaction lock serializes admission. Same ID/different raw body is 409; same ID pending/unknown never resends. Failed and accepted receipts replay.
- Upload failure is terminal failed, with no send. Any send ambiguity is unknown. Receipt persistence failure returns unknown, leaving a no-resend reservation.
- `discovery_report_purge()` is an explicit maintenance hook, NOT scheduled. It clears terminal recipient hashes and provider receipts after 30 days; retains UUID/body-hash tombstones to prevent resending old IDs. Expired duplicates return unknown. Reserved/unknown remain until manual reconciliation. This retained tombstone policy requires parent approval if “purge metadata” means removing every identifier; deleting the dedup identity would undermine no-resend safety.

## Verification executed
`DISCOVERY_REPORT_LOCAL_DB_TEST=true ./node_modules/.bin/vitest run tests/discovery-report-ledger.test.ts tests/discovery-report-bridge.test.ts`
Result: 2 files passed, 36 tests passed (35 boundary/transport; 1 multi-assertion real PostgreSQL integration). Real database test uses existing exact loopback staging allowlist on port 55437, refuses pre-existing bridge objects, creates only bridge objects and removes them afterward. Covers actual concurrent reservations, collisions, quotas, receipts, RLS/public grants and purge safety. All provider interactions mocked.
`./node_modules/.bin/tsc --noEmit --incremental false`: exit 0.
Scoped eslint over new modules, route and both tests: exit 0, zero warnings.
No full suite/build/deployment was run, to avoid overlap with active CRM writer.

## Parent review/deployment gate
1. Review these exact new files and SQL; confirm one-element to array, environment flag spelling, fixed quotas, tombstone retention, and provider upload receipt shape with official docs.
2. Coordinate with the active CRM writer. Do NOT deploy the current dirty working tree blindly. Assemble the reviewed bridge files on the intended approved CRM release base with its existing Zoho modules; run full release checks there.
3. Apply reviewed additive SQL explicitly as the existing CRM server table-owner role (no Prisma push). Verify owner/RLS/function privileges and real database concurrency on the release environment. Do not rerun CREATE blindly.
4. Deploy disabled. Provision only the new bridge-specific signing secret securely on each service; do not move Zoho credentials. Confirm authentication/default-disable rejection in production before enabling.
5. Parent alone enables and authorizes one synthetic self-email. Require matching mailbox readback, PDF attachment/name validation and dedup replay without a second message before calling delivery verified. Unknown outcomes need manual reconciliation, never an automatic resend/new ID workaround.
6. Schedule the reviewed terminal-metadata purge separately; nothing schedules it here. Turning off the enable flag stops new provider operations at rechecks, not a provider request already in flight.

Official references consulted:
https://www.zoho.com/mail/help/api/post-upload-attachments.html
https://www.zoho.com/mail/help/api/post-send-email-attachment.html
https://www.zoho.com/mail/help/api/post-send-an-email.html
