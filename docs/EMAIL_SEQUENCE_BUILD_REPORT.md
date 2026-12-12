# Email sequence build report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`

## Outcome

Enrollment is a real, persisted workflow, local only and not deployed:

- "Enroll in email" on lead cards puts the lead into a prewritten three-email requested-info sequence.
- A Sequences tab lists enrolled leads and their progress.
- Pause and remove controls are on both the cards and the Sequences tab.

Nothing is sent. No email provider is connected, so `configuredEmailSender()` returns `null` and every active enrollment reports delivery `pending_setup`. No send is scheduled or triggered anywhere. Nothing shows as sent, due, interested or booked unless a provider actually accepted a message.

Production needs `docs/schema-drafts/email-sequences.sql` installed (parent). Until then the APIs return 503 "Email sequences are not set up yet."

## What was built

### Schema draft (`docs/schema-drafts/email-sequences.sql`)

The draft is additive and private. Every table has RLS on with no policy, and all access is revoked from PUBLIC, `anon` and `authenticated`. It hasn't been installed anywhere except inside local test runs.

| Table | Purpose |
| --- | --- |
| `email_sequences` | One row per sequence; `requested-info` is the default. |
| `email_sequence_versions` | Immutable versions of the steps (jsonb). At most one version per sequence is marked current. |
| `email_enrollments` | Lead, enrolling actor, version, canonical recipient, state, stop reason, next step, next due time. Also holds a unique click key, plus a partial unique index so a canonical recipient can have only one active or paused enrollment. |
| `email_sends` | The send ledger: one row per enrollment step (unique), with a unique idempotency key. States are `claimed`, `sent` (provider accepted), `rejected`, `unknown` and `suppressed`. |
| `email_suppressions` | Canonical recipient with reason `opt_out`, `bounce` or `complaint`. |

Rollback: `DROP TABLE IF EXISTS email_sends, email_enrollments, email_suppressions, email_sequence_versions, email_sequences;`.

### Templates (`src/lib/sequences/templates.ts`)

There are three prewritten requested-info emails:

1. A concise overview of missed-call text-back and AI voice, sent at enrollment.
2. A useful follow-up three business days later.
3. A last note five business days after that, about a week later.

The copy is factual: no pricing, revenue or results claims, and no availability guarantees. Every email ends with a reply-"unsubscribe" opt-out line and the postal address.

Merge fields are first name, business, sender name, company and postal address. Rendering is all-or-nothing: a missing value holds the send as `pending_setup` instead of sending a broken email.

Admins change the copy by publishing a new version through `POST /api/sequences/versions` (admin only, strict steps). Existing enrollments keep their version.

### Store (`src/lib/sequences/store.ts`)

- **Enroll:** idempotent on the click key. A key reused by another lead or actor is a conflict. Suppressed addresses are refused, and a second live enrollment for the same canonical recipient on any lead is refused.
- **Pause, resume, remove:** resume refuses suppressed addresses.
- **List:** enrollments are listed with the last actual send time and the latest ledger state.
- **Stop events (`recordStopEvent`):** a reply stops live enrollments for the recipient. Bounce, opt-out and complaint also add a suppression.
- **Dispatcher (`dispatchEnrollment`):** tested, but not wired to any schedule.
  - With no sender it returns `pending_setup` and writes nothing.
  - It locks the enrollment, checks suppression and claims the ledger row before calling transport.
  - It checks suppression again immediately before transport.
  - An existing row for the step is never sent again, so an unknown outcome is held, not retried.
  - Accepted messages advance the step and schedule the next one in business days, or mark the enrollment completed.
  - A rejected message stops the enrollment with `send_rejected`.
  - It never writes `sdr_status`, segment or notes.
- **Sender (`src/lib/sequences/sender.ts`):** the `EmailSender` interface plus `configuredEmailSender()`, which returns `null`. No provider was invented.

### APIs

- `POST /api/sequences/enrollments`:
  - Checks same-site, auth, sales role and that the lead is in the caller's current assignment scope.
  - Body is strict: `{leadId, clientKey}`. The recipient is always the lead's saved email, canonicalized; the body can't supply it.
  - Refusals: DNC (409), trashed (409), missing or invalid email (422), suppressed or already enrolled (409).
  - Success: 201 on create, 200 on replay.
- `GET /api/sequences/enrollments[?leadIds=…]`:
  - Returns only enrollments whose lead is in the caller's current scope.
  - Delivery is reported separately from enrollment state.
  - `nextDueAt` is returned only when a sender is connected and the enrollment is genuinely schedulable.
- `PATCH /api/sequences/enrollments/[id]`: `{action: pause|resume|remove}`, scoped and strict. Invalid transitions get 409.
- `GET` and `POST /api/sequences/versions`: read the current template; publish a new version (admin only).

### UI

- **Lead cards (`leads-board.tsx`):** "Enroll in email", or the persisted status: state, step N of 3, version, last actual send, and the delivery note "Delivery pending setup: no email sender is connected, so nothing has been sent."
  - Pause/Resume and Remove (with confirmation).
  - A retry after a lost response reuses the same key.
  - Status comes from one status read per page, so it survives reloads.
- **Sequences page (`/dashboard/sequences`):** a mobile list of business, contact, email, status, step, last actual send, and next due only when scheduled, with the same controls. A banner says no sender is connected. The nav "Sequences (planned)" link now goes here.
- Dialer and audio code are unchanged.

## Tests

- `tests/email-sequences-api.test.ts` (12):
  - Auth, role, assignment scope, same-site, strict body (recipient/actor injection rejected).
  - DNC, trashed and email refusals; dedup, suppression and key-reuse 409s; replay 200; 503 when tables are missing.
  - GET scope filter and pause/resume/remove transitions; admin-only versioning.
  - Copy rules, business days and that no sender is configured.
- `tests/email-sequences-ui.test.tsx` (5):
  - Enroll shows the persisted pending-setup state, with no sent or due claims.
  - Same-key retry, and a server refusal that starts a fresh key.
  - Pause and remove apply only the server's row.
  - Cards show enrollment after a reload from one status read per page.
  - Sequences list states and its retry.
- `tests/local-db/email-sequences.integration.ts` (2, real local Postgres):
  - **Schema:** RLS, zero policies and no client grants on all five tables, even with Supabase-style default grants present; fully rolled back.
  - **Persisted workflow:**
    - Enrollment: enroll, replay, recipient dedup across leads, key conflict, and listing after reload.
    - Dispatch: no-sender `pending_setup` with zero ledger rows, a missing merge value held, and pause blocking dispatch.
    - Ledger: an accepted send with the correct merged content and next due date, then an unknown outcome held and not resent.
    - Stops and suppression: bounce stops and suppresses, a claim-time suppression stops without sending, a rejected send stops, and a reply stops without suppressing.
    - Versioning, re-enrolling after remove, and confirmation that lead disposition and segment are unchanged.
  - The test creates and drops the tables and its fixture leads.
- Updated:
  - `tests/leads-board.test.tsx`: reads the last `/api/leads?` call instead of the last fetch.
  - `tests/navigation-access.test.tsx`: nav label is now "Sequences".
- Full suite: 87 files, 1072 tests, all passed. Lint, typecheck and build passed. The previous local-DB activity and history tests also pass (6 tests across the three files).

The local test found and fixed a real schema bug: removing a stopped enrollment violated a too-strict stop-reason check.

## Blockers and open items

- **No email provider or sender identity.** Delivery activation belongs to the parent and needs:
  - a provider adapter implementing `EmailSender`;
  - a verified sending domain;
  - sender name, company and postal address;
  - provider bounce, complaint and reply webhooks calling `recordStopEvent`;
  - a scheduler that calls `dispatchEnrollment` for due enrollments.
  None of this exists yet, and nothing is scheduled.
- **Schema install** of `email-sequences.sql` in production, plus the role/grant preflight: the Prisma connection role must own the tables or have BYPASSRLS.
- **Held unknown outcomes** need a person to resolve them; there's no resolution UI yet. Opt-out is reply-based until a provider unsubscribe link exists.
- **Pre-transport suppression check:** the code runs it, but no test injects a suppression between claim and transport. The claim-time check is tested.
- **Template version seeding:** the first `GET /api/sequences/versions` or first enrollment seeds version 1, after install.
- **Templates admin page:** none. Publishing is API-only.
- **Business days** don't account for holidays.
- **Out of scope this pass:** SMS, the text inbox, and provider discovery.
- **Local-DB caveat:** older local-DB files still fail at setup because local staging lacks `leads.call_notes`.

## Changed files

- New:
  - `docs/schema-drafts/email-sequences.sql`
  - `src/lib/sequences/templates.ts`, `sender.ts`, `store.ts`, `view.ts`
  - `src/app/api/sequences/enrollments/route.ts`, `src/app/api/sequences/enrollments/[id]/route.ts`, `src/app/api/sequences/versions/route.ts`
  - `src/components/sequences/enrollment-controls.tsx`, `sequences-list.tsx`
  - `src/app/dashboard/sequences/page.tsx`
  - `tests/email-sequences-api.test.ts`, `tests/email-sequences-ui.test.tsx`, `tests/local-db/email-sequences.integration.ts`
  - this report
- Modified:
  - `src/components/leads/leads-board.tsx` (enroll control and status read per page)
  - `src/lib/nav.ts` (Sequences link)
  - `tests/leads-board.test.tsx`, `tests/navigation-access.test.tsx`
