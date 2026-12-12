# CRM Onboarding — build report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`. Source only. No production database, provider, env, deploy or Git writes; no purchases, calls or messages; no phone routing changes; no secrets. Existing call, email, SMS inbox and Zoho code is untouched apart from one link on the lead page and one nav entry.

## What it does
- A new **Onboarding** tab (sales roles only: admin, sales_manager, sales_rep, closer, hybrid) lists onboarding records in the viewer's current lead scope. It shows pipeline counts by stage, each record's next step, and a business-name search to start or open a lead's record. The page is usable on mobile.
- Each lead has **one onboarding record**, keyed by the existing lead ID. You reach it from the lead workspace (new "Onboarding" button) or from the tab. A new record is prefilled from the lead's own name, contact, phone, email and website, and nothing is saved until the operator presses Save.
- **Fields** (minimized):
  - legal and public name, business postal address, time zone, website
  - owner name, phone and email
  - existing phone, provider and phone type
  - route plan: existing hosted SMS / forward unanswered calls to a dedicated number / new advertised number / port later
  - response number
  - current voicemail setup and business hours
  - inbox recipient or operator
  - reply copy plus a "client approved" flag
  - services: missed-call text-back, AI voice, website form, reviews, custom (with a description)
  - website platform and website access **status** only
  - registration status and provider reference ID
  - setup meeting date and time, test checklist
  - go-live status and date
  - trial start and end, **entered only by the operator**
- **Sensitive data is refused:**
  - Unknown keys such as `password`, `ein` or `cardNumber` are rejected.
  - Free text is rejected if it contains a Luhn-valid card number, a full EIN pattern, or `password:`-style credentials.
  - There is no password or file input.
- **Stage** (intake → setup → registration → testing → live → trial ended) is derived only from the saved record:
  - **Intake** until name, time zone, owner contact, services, route plan and existing phone are complete (route plan and existing phone only when voice services are selected).
  - **Setup** until the setup meeting has been held or registration has started.
  - **Registration** until registration is approved, or marked not required when there's no texting.
  - **Testing** until it's marked live.
  - **Trial ended** once the operator-entered trial end has passed.
  
  Next steps are listed. The stage shown always reflects the saved record (with its version), not unsaved edits.
- **Live is gated** (HTTP 422). It requires the go-live date, a complete intake, approved registration when texting services are selected, approved reply copy for missed-call text-back, and every required test passed. Required tests come from the selected services and route plan; for example, the caller-ID and voicemail-order tests are required when calls are forwarded. Trial end must be on or after trial start, and an end date requires a start date. Nothing bills or starts a trial.
- **Advisory warnings** (never block a save):
  - cellular numbers generally can't be hosted for SMS
  - hosted SMS doesn't detect missed voice calls
  - don't promise a port date or zero downtime
  - a trial recorded before go-live (recommended start is at confirmed, usable go-live)
  - an inquiry form doesn't give consent to text every missed caller
- **Saving and drafts:**
  - Saves are an idempotent per-lead upsert with optimistic versioning.
  - A retried save with identical data is a replay, not a duplicate.
  - A stale editor gets 409 with the current record and can "Load latest" or "Save mine over it".
  - Field errors (400), readiness errors (422), conflicts and network failures all keep the operator's entries.
  - Unsaved edits are kept in this tab's `sessionStorage` and restored after a reload, with a Discard option. The draft is cleared on a successful save.
- **The setup guide is always on the same screen.** It's a sticky side panel on desktop; on mobile it's reached by an "Open setup guide" link, and every form section has a "Guide for this step" link to its section. It covers:
  - the setup-call checklist
  - getting forwarding steps from the client's own provider (no guessed star or dial codes)
  - conditional forwarding must keep the original caller ID and must be tested
  - voicemail can answer before the forward and defeat missed-call detection
  - hosted SMS doesn't detect missed calls
  - existing cellular numbers are generally not eligible for split hosting
  - no port or no-outage promises
  - website access: minimum access, only approved changes, confirm a backup first
  - an optional SMS opt-in form needs policies and recorded consent; an inquiry form alone doesn't justify texting every missed caller
  - the client number may sit under the agency's provider account but must be registered to the client's own brand and campaign, and never an agency or other client's campaign
  - trial costs fall on the agency even when free to the client; recommended 30 days from confirmed, usable go-live
  - the CRM never bills a trial

## Access
- Uses the existing `salesLeadScope`. Managers (admin, sales_manager) see all leads. Reps (sales_rep, closer, hybrid) see only leads where they are currently the setter or closer.
- Access is checked on every request, so a reassigned lead's record leaves the previous rep's list, GET and PUT (404). The client role gets 403.
- Writes require a strict same-origin request.

## Migration (parent installs)
Run `docs/schema-drafts/onboarding.sql` once, as the table owner (Supabase SQL editor). It is additive, depends only on the existing `leads` and `profiles` tables, and creates:
- `lead_onboarding`:
  - `lead_id text PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE`
  - the fields above, with CHECKs (US E.164 phones, enumerated route plan, phone type, statuses, services and tests, length limits, trial order, live requires `went_live_on`)
  - `version`, `created_by`, `updated_by`, `created_at`, `updated_at`
- index `lead_onboarding_updated_idx`.
- RLS enabled with no policies, `REVOKE ALL FROM PUBLIC`, and a revoke from `anon`/`authenticated` where those roles exist. The app uses its owner Prisma connection.
- Rollback: `DROP TABLE IF EXISTS lead_onboarding;`

There are no Prisma schema changes, env variables or seed data. Until the table is installed, the pages show "Onboarding records are not set up yet." and the API returns 503.

## Routes
- `GET /api/leads/[id]/onboarding` returns `{ record: null }` or `{ record, stage, next, warnings }`.
- `PUT /api/leads/[id]/onboarding` takes the body `{ expectedVersion: number | null, data: {...all fields} }`. Responses:
  - 201 created
  - 200 updated, or `replayed: true`
  - 400 with `fields` (one message per field)
  - 403 cross-site or client role
  - 404 lead not in scope
  - 409 with `current`
  - 422 with `errors` (readiness)
  - 503 table not installed
- Page `/dashboard/onboarding`: the tab (list, pipeline counts, search, guide).
- Page `/dashboard/onboarding/[leadId]`: the editor plus guide.
- Lead workspace `/dashboard/leads/[id]`: new "Onboarding" button.

## Changed files
- New:
  - `docs/schema-drafts/onboarding.sql`
  - `src/lib/onboarding/model.ts`
  - `src/lib/onboarding/store.ts`
  - `src/app/api/leads/[id]/onboarding/route.ts`
  - `src/app/dashboard/onboarding/page.tsx`
  - `src/app/dashboard/onboarding/[leadId]/page.tsx`
  - `src/components/onboarding/onboarding-editor.tsx`
  - `src/components/onboarding/onboarding-guide.tsx`
  - `tests/onboarding.test.ts`
  - `tests/onboarding-editor.test.tsx`
  - `tests/local-db/onboarding.integration.ts`
  - this report
- Edited:
  - `src/lib/nav.ts` (Onboarding entry and icon name)
  - `src/components/layout/sidebar.tsx` (icon)
  - `src/app/dashboard/leads/[id]/page.tsx` (link)

## Checks run
- `npx tsc --noEmit`: clean.
- `npm run lint` (`--max-warnings 0`): clean.
- `npx vitest run`: 92 files, 1095 tests passed. New: `onboarding.test.ts` (9) covers validation, sensitive text, readiness, stages, warnings, nav, and route scope, origin, 400/422/409/201/replay/503. `onboarding-editor.test.tsx` (4) covers prefill and save, errors keeping entries, reload restore, conflict, guide content and links, and 44px touch targets.
- `vitest --config tests/local-db/vitest.config.ts` on onboarding, lead-activities and lead-history: 3 files, 6 tests passed, on the guarded local staging DB only. The onboarding file covers RLS, no grants and rollback, CHECK rejections, create, reload, replay (one row), versioned update, stale conflict, the 422/400 cases leaving the row unchanged, and reassignment removing rep access while the manager keeps it and the client gets 403.
- `npm run build`: success (`/api/leads/[id]/onboarding`, `/dashboard/onboarding`, `/dashboard/onboarding/[leadId]`).

## Blockers / notes for the parent
- **The table isn't installed in production.** Run the migration above, then deploy.
- **Today is UTC:** the trial-ended stage uses the UTC date. A per-client time zone cutoff isn't applied.
- **The list is capped at the 200 most recently updated records,** and lead search returns 20 matches. There's no pagination yet.
- **No audit history:** only `updated_by` and `updated_at` record who last saved.
- **Drafts in `sessionStorage`:** unsaved drafts stay in the browser tab's storage until saved, discarded or the tab closes. They hold only the same business fields; no secrets can be entered.
- **The guide content needs owner review.** The wording follows the task brief; have Brendan confirm it before client use.
