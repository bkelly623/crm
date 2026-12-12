# Manual individual-lead redial: 24h lockout removed

Date: 2026-11-06. Session: d06b988b-e083-4e45-9ff6-5278c5224e29 (from the existing wrapper lock file).

## Root cause
`GET /api/dialer/leads/[id]` counted `failed`/`busy`/`no_answer`/`canceled` calls from the last 24h and returned `reason: "cooldown"`, so the single-lead call page did not offer a call.

## Change
- `src/app/api/dialer/leads/[id]/route.ts`: removed the 24h call-history count. Only the active-lease check (`reserved`) remains after the eligibility checks.
- `src/lib/dialer/individual-lead.ts`: removed the `cooldown` message, which also removes it from the `IndividualCallReason` type.

Unchanged: auth (401), role scope (403), ownership scope (404), id/query validation (400), the DNC/status/inactive/phone reasons, the `reserved` lease check, caller selection, and the response shape.

## POST path trace (no other manual history restriction)
- `POST /api/dialer/intents` calls `issueTelnyxCallIntent` or `issueCallIntent` (Twilio).
- Both check only scope, eligible segment/status (which excludes DNC), phone format, owned caller, expired-intent cleanup, the user/lead lease (`reserved`), and the caller advisory lock. Neither queries `calls` history.
- `markListAttempt` (list-pass protection) runs only when `listId`/`passId`/`passVersion` are supplied. Manual individual calls send none, so it is untouched.
- Sequential queue and list-pass filtering were not modified.

## Tests
- `tests/individual-lead-call.test.ts`: replaced the old "keeps a cooldown" test with RED regressions for `failed`, `busy`, `no_answer`, and `canceled` history. Each expects `reason: null` and no history query. Added checks that `reserved` and DNC still block when there is recent failed history.
- `tests/telnyx-call-flow.test.ts`: added a POST test that issues a fresh manual intent (201, lease inserted) with no query against `calls`.
- RED proof: with the old history gate temporarily restored, the 4 new regressions failed. With the fix restored, all 17 tests in the file passed.

Commands:
- `npx vitest run tests/individual-lead-call.test.ts tests/telnyx-call-flow.test.ts tests/individual-lead-call-ui.test.tsx tests/individual-call-start.test.tsx tests/individual-call-telnyx-hang.test.tsx tests/production-manual-calling.test.ts tests/list-pass-rules.test.ts tests/voicemail-disposition.test.ts`: 8 files, 106 tests passed. Existing jsdom `HTMLMediaElement.pause` stderr noise appears; it is not a failure.
- `npx tsc --noEmit -p .`: exit 0.
- `npx eslint` on the 4 touched source/test files: exit 0.

## Not done (parent)
Full test suite, build, deploy. No DB, env, provider, or real-call changes were needed.

## Lock note
`.hermes-cursor-worker.lock` is an `fcntl.flock` lock held by `~/.hermes/workspace/cursor-task.py`. Its text (writer `cursor-telnyx`, started 2026-10-11) is stale metadata. The lock is released when the holding process exits, so it was not deleted.
