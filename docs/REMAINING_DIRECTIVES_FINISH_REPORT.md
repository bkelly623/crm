# Remaining directives — finish report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`

## Outcome

The manual Email Sent marker and paginated call history work end to end in code and tests. Production won't have the marker until the additive table is installed (see the migration section below). Until then the routes return 503 and the UI shows "Manual email marking is not available yet." Calling, audio and the 30-second behavior are unchanged, and so is recording playback.

## Manual Email Sent marker

- **Persistence:** `lead_activities` table, defined in `docs/schema-drafts/lead-activities.sql`.
  - The only allowed kind is `email_sent_manual`.
  - Each click carries a browser-generated `client_key uuid UNIQUE`.
  - `src/lib/leads/activities.ts` inserts with `ON CONFLICT (client_key) DO NOTHING` and then reads back the exact row by key.
  - If the key exists for a different lead or actor, the result is `conflict`.
- **API:** `src/app/api/leads/[id]/activities/route.ts`. GET lists markers; POST creates one.
  - Access: 401 if not signed in, 403 for roles without lead access, 404 if the lead is outside the current assignment scope (so a reassigned lead is no longer readable or markable by its previous owner).
  - POST is same-site only (403 otherwise).
  - The body is strict, `{kind, clientKey}` only, so extra fields such as `userId` or `send` get 400.
  - The actor is always the signed-in profile.
  - Responses: 503 if the table is missing, 409 if the key is reused, 201 when created, 200 on a replay of the same key.
- **Wording:** markers display as "Email sent elsewhere — marked manually (not sent by the CRM)". Nothing is sent, and no sequence or campaign UI was added.
- **UI:** `src/components/leads/email-sent-marker.tsx`.
  - Shows load, failure and retry states.
  - Success is shown only after the persisted marker is read back from GET.
  - After a lost response or a 5xx, the click's key is kept, so "Retry marking email sent" replays the same key and can't create a duplicate.
  - Requests time out after 10 seconds.
- **Placement:**
  - Lead detail page: an "Email activity" section that loads on mount.
  - Dialer lead section: makes no request until the rep clicks "Show email activity" or marks, so dialing traffic is unchanged. It has no call, session or queue callbacks, so a failed save can't trigger auto-next.

## History pagination

- **Paging:** `src/lib/leads/history-page.ts` `leadHistoryPage` does keyset paging in exactly the order `leadAttempts` uses (`at` descending, then `id`).
  - Each source fetches limit+1 strictly older rows plus every row in the cursor's millisecond, so rows tied across calls and intents, and across pages, are neither skipped nor repeated.
  - An intent whose recipient leg is stored as a call row on another page is dropped.
  - Data access goes through an injectable `HistorySource`; Prisma is the default.
- **API:** `src/app/api/leads/[id]/history/route.ts`. Same access checks and scope as above; an invalid cursor gets 400 and a read failure gets 503.
- **One contract for every page:** the lead page server-renders its first page by calling `leadHistoryPage(lead.id, null)`, which is the same function and limit the API uses.
  - `src/components/leads/lead-history.tsx` loads older pages only from the server's `next` cursor, with failure and retry states.
  - If the server render failed, it loads the first page from the API.
  - The old split top-50 call and intent lists were removed.
- **No recording URLs:** attempts carry only `recording: "none" | "not-authorized"`, and the client drops any other fields.

## Production migration (not applied)

Apply `docs/schema-drafts/lead-activities.sql` (additive only). To roll back: `DROP TABLE IF EXISTS lead_activities;`. Neither has been run against production.

## Blockers

- **Email sequences:** there is no integration. There's no provider, domain authentication, content, unsubscribe handling or tables, so no button or campaign was added. The parent task owns dependency discovery.
- **Recording playback:** unchanged. The recording-off restriction stays in place, and `/api/twilio/recording` still returns 403.

## Changed files (this task)

- New:
  - `src/lib/leads/activities.ts`, `src/lib/leads/history-page.ts`
  - `src/app/api/leads/[id]/activities/route.ts`, `src/app/api/leads/[id]/history/route.ts`
  - `src/components/leads/email-sent-marker.tsx`, `src/components/leads/lead-history.tsx`
  - `docs/schema-drafts/lead-activities.sql`
  - `tests/lead-activities-history-api.test.ts`, `tests/email-marker-history-ui.test.tsx`, `tests/local-db/lead-activities.integration.ts`
  - this report
- Modified:
  - `src/app/dashboard/leads/[id]/page.tsx`: shared first page, history component, marker.
  - `src/components/dialer/dialer-panel.tsx`: one line to mount the lazy marker.
  - `tests/lead-detail-page.test.tsx`: added a `call.findMany` mock; the truncation assertion now checks the "Load older attempts" control and the 25-row first page.

## Tests executed

- Focused tests:
  - `tests/lead-activities-history-api.test.ts`: 11 passed.
  - `tests/email-marker-history-ui.test.tsx`: 7 passed.
  - `tests/lead-detail-page.test.tsx`: 11 passed.
  - Dialer and queue regressions: 23 passed.
- Local database: `tests/local-db/lead-activities.integration.ts` passed 2 tests against the local staging container only. The table was created and dropped inside the test.
- Full suite (`npx vitest run`): 85 files, 1048 tests, all passed.
- `npm run lint`, `npm run typecheck` and `npm run build` all passed.

No external calls, email, production writes, schema install, git operations, deploys or secrets were involved.
