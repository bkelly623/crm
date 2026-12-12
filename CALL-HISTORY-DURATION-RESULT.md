# CALL-HISTORY-DURATION result

Status: complete (code only). No calls, SMS, recording, provider config, DB writes, migrations, deploy or git operations were performed.

## Pre-flight
- `.hermes-cursor-worker.lock` (session `d06b988b-…`, writer `cursor-telnyx`, started 2026-10-11) is stale: no process matches it. The only cursor process is the generic IDE agent worker. The lock was left untouched. Dirty tree preserved; only the files below were edited or added.

## Behaviour
Each attempt now carries `answer: "answered" | "not-answered" | "unknown"` and `talkSeconds: number | null`.
- `talkSeconds` is the recipient leg's answered-to-ended time. It is never ringing or total time, and never comes from a browser timer.
- `0` is returned only when evidenced. `null` means unavailable or unknown. The UI shows "Connected 0s" versus "Connected time unavailable".
- "Answered" is provider connection evidence and can include voicemail. A note in the UI says so, and the copy never claims a conversation.
- Display strings: `Answered · Connected 2m 05s`, `Answered · Connected 0s`, `Answered · Connected time unavailable`, `Not answered`, `Answer status unknown`.

Rules (`src/lib/leads/attempt-history.ts`):
1. Telnyx answer window: `call_intents.telnyx_child_answered_at` and `telnyx_child_ended_at`, joined to the call by `telnyx_child_call_control_id = calls.provider_call_id` on the same lead. When answered_at exists the call is answered. Talk is `round(ended − answered)` when ended exists and is not before answered, otherwise null.
2. Statuses `no_answer`, `busy`, `failed` and `canceled` give not-answered, unless rule 1 shows an answer. Talk is `0` only if the persisted `duration_seconds` is exactly 0, otherwise null.
3. Twilio rows (`twilio_call_sid` set): `completed` gives answered with `calls.duration_seconds` (CallDuration) as talk, so 0 stays 0 and null stays null. `in_progress` gives answered with talk null.
4. Telnyx rows without answer timestamps: `in_progress` gives answered, talk null. Anything else is unknown. `completed` is not trusted, because `normal_clearing` maps to completed and `call_duration` includes ringing. Telnyx `duration_seconds` is never used as talk time.
5. Old rows with no provider id, or with a non-terminal status, are unknown.
6. Intent-only attempts (not matched to a call row) use `child_status` and the Telnyx answer window. An attempt with no recipient leg and outcome `not-dialed` is not-answered. Other attempts without a leg are unknown.

## Known DB fields used
- `calls`: `status`, `started_at`, `duration_seconds`, `twilio_call_sid`, `provider_call_id`.
- `call_intents`: `child_status`, `child_call_sid`, `telnyx_child_call_control_id`, `telnyx_child_answered_at`, `telnyx_child_ended_at` (the last two are from `docs/schema-drafts/call-recordings.sql`).
- These columns are written by `applyTelnyxLeg` only when `recordingSchemaReady()` (`TELNYX_RECORDING_SCHEMA_READY=true`) and the provider event carries `occurred_at`.

## Data limitations
- The Telnyx answer window exists only for calls made after the recording-schema columns were applied and the flag set. Earlier Telnyx `completed` calls show "Answer status unknown". They are not back-filled or guessed.
- Reads are guarded by an `information_schema` probe (`src/lib/leads/answer-evidence.ts`, cached 10 min when present and 30 s when absent). If the answer columns or `child_status` are missing, history still loads and answers are unknown or status-based. There is no 503.
- The Twilio duration rule assumes `CallDuration` is the answered-leg length. Whether the stored value came from `DialCallDuration`, which may include ringing, was not verified. The parent should spot-check a few legacy Twilio rows.
- Answer-window precision is whole seconds from webhook `occurred_at`. A re-delivered event keeps the earliest answered_at and the first ended_at.

## Changed files
- Modified: `src/lib/leads/attempt-history.ts`, `src/lib/leads/history-page.ts`, `src/app/api/leads/route.ts`, `src/components/leads/lead-history.tsx`, `src/components/leads/leads-board.tsx`, `src/app/dashboard/call-history/page.tsx`.
- Added: `src/lib/leads/attempt-display.ts`, `src/lib/leads/answer-evidence.ts`, `tests/call-history-duration.test.ts`, `tests/call-history-duration-ui.test.tsx`, this report.
- Renderings covered: lead detail history (`LeadHistory`, including paginated `readPage`, which now keeps both fields and maps malformed values to unknown), leads board attempt cards (the `/api/leads` payload), and the Call log page.
- The dialer inline workspace and lead workspace show no call history, only a link to it, so they were not changed. Authorization, lifecycle and dialer behaviour were not touched, and the layout stays mobile-safe (text only, wrapped).

## Tests (test-first: both new files failed before implementation)
- Passing: `call-history-duration` (6), `call-history-duration-ui` (2), `lead-attempt-history`, `lead-activities-history-api` (15, includes keyset paging), `email-marker-history-ui`, `leads-board`, `leads-list-api`, `list-queue-api`, `dashboard-read-access`, `dashboard-truthful-copy`, `lead-detail-page`. In total 11 files, 132 tests.
- `tsc --noEmit` is clean and ESLint on the touched paths is clean.
- Not run: full `next build`, and `tests/local-db/lead-history.integration.ts` (needs a local DB). The new SQL (scalar subqueries on `calls`, conditional columns on `call_intents`) is covered by types only. The parent should run that integration test and one read-only check against the live DB.

## Deployment needs
- No migration is required by this change.
- For Telnyx answer and duration data on new calls, the production DB must have `call-recordings.sql` applied and `TELNYX_RECORDING_SCHEMA_READY=true` (existing parent-owned release steps).
- Run the local-db integration test and a read-only live DB check of the joined subquery before release.
