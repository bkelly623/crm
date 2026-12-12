# Dialer workflow repair

Status: **NOT READY**. Named-list Start still fails closed until `docs/schema-drafts/list-passes.sql` is applied on the database the parent chooses. This session did not apply that draft, did not deploy, and did not place a call. Manual `/dashboard/call/[id]` does not use the pass. Telnyx issuance, hangup provenance, and remote audio were not rolled back.

## Review blockers in source

1. Named-list Start does not dial the review lead that is on screen before the server pass loads. `sessionNext` returns that lead only when it is bound to the current pass id, version, and list. Switching lists clears the pass. `SequentialSession` refuses a named list with a missing or partial pass and does not dial. The intent body always sends `listId`, `passId`, and `passVersion` together.
2. Explicit Confirm restart calls `resetPass(passId, version)` only while the session is idle. That clears `attempted` and `advancedIntents` for the new pass. Pause and End do not. Cancel restart does not POST and does not reset. An empty queue or a refresh does not call `resetPass`.
3. Resume, skip, mark, and restart lock the profile row first, then read the lease, then lock the pass. Two first resumes with no open row share one pass: the unique-violation loser re-reads the winner instead of returning 500. Restart waits behind an issuance transaction that holds the profile lock.
4. Skip reads the lead inside the transaction and keeps it only when the actor is a manager or the lead’s current setter or closer. A reassigned lead on an owned list does not change progress. The initial seed stores the canonical `call_intents.destination` and that intent id, not the lead’s current phone.
5. Skip and Confirm restart ignore a response after the list selection or operation generation changes. A thrown timeout or network error sets an alert and leaves the current lead and pass version in place. A second click while one operation is in progress does not start another.
6. Name save requires the following GET `contactName` to equal the trimmed value that was written. A mismatch keeps the draft. If the call settles while the name is dirty, continuation uses the lead ref cleared before the next start, and it starts once. Leave removes the notes `beforeunload` and click listeners before `location.assign`. End call and leave hangs up; it does not say the call stayed up.

## Verified this session

- `npm test` (`vitest run`, default config, no file exclusions) — 74 files, 942 tests passed. One earlier full run under parallel lint/typecheck timed out `tests/queue-review-integration.test.tsx` at its 15s limit; that file alone then passed (3 tests), and the later full run passed.
- `npx eslint . --max-warnings 0` — exit 0. After that, `sequential-session.ts` narrowed `passVersion` to `number` before `dialer.start`. `npx eslint` on that file and the fixture edits — exit 0.
- `npx tsc --noEmit --incremental false` — exit 0 after that narrowing. The first typecheck failed on `passVersion` being `number | undefined`.
- `npm run build` — exit 0. `/dashboard/dialer` and `/dashboard/call/[id]` both built.
- `npx vitest run --config tests/local-db/vitest.config.ts tests/local-db/list-pass.integration.ts` — 3 passed on local staging. Rollback: attempt A, a new read returns B, skip B returns C, the duplicate phone is not next, a failed call inside 24 hours is `heldBack` and restart is `not-exhausted`. Committed fixture: one visit under concurrent attempt and skip, other-rep list 404, client 403, another actor’s skip rejected, restart refused without confirm and while a lease exists, one of two concurrent confirms opens the next version. Third test: two resumes with no existing pass return one open row; skip of a reassigned lead is rejected; seed stores the dialed destination `+12025550999` and that intent id while the lead’s current phone stays callable; restart stays blocked until the issuance transaction that holds the profile lock commits, then rejects because a lease exists.
- Chrome headless at 390×844, `tests/workflow-mobile-harness.test.ts`, synthetic fetch only: Load list and Office caller, Start, Add name “Ada”, Save, page shows “Name: Ada”, stored readback is “Ada”, the intent POST is `{leadId:"lead-1", passId, passVersion:1}`, notes become dirty, a leads link opens **Stay on call**, Stay closes the dialog, and the synthetic call is not disconnected. The dialog appears on the React commit after the click; the harness waits for that button. This is not a provider call and not a page reload.

## Not verified

- The draft is not installed on production. Named-list Start still stops with “List progress is not available until the list-pass schema is installed.” There is no localStorage fallback.
- The Chrome script did not click Skip, Discard drafts and leave, or Confirm restart, and it did not reload the page. A reload of that page would reset the in-memory fetch and would not prove a durable server pass. Skip, discard-before-redirect, and confirm-restart are covered by the jsdom workflow tests. Durable resume, scope, destination seed, and concurrency are covered by the local database tests above, not by a second browser tab.
- Physical phone audio, PSTN ringback, and a live Telnyx call.

## Blocker

Until the SQL draft is applied, **Start session on a named list stops** with the 503 sentence above. After the parent applies the draft, a real refresh on an installed list is still required before calling this ready. No deployment was made.

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`.
