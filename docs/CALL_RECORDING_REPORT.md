# Call recording — implementation report

Task: `docs/CALL_RECORDING_TASK.md`. Session: `c5d7fe33-e18e-4f94-99f2-3c6632c0cf31`.

Status: implemented and verified locally. **Not active anywhere.** No deploy, no production writes, no provider changes, no migration executed, no calls placed, no git operations. Everything is gated behind the flags below and the additive SQL draft.

## Behavior

- Calls always start unrecorded. Nothing auto-starts; there is no blanket toggle.
- **Record call** appears in the manual `SingleLeadCall` page and in the sequential dialer's lead panel. It is enabled only while the owner's recipient leg is confirmed connected for that exact lead.
- Pressing Record opens a required acknowledgment ("I asked, and the recipient agreed to be recorded on this call."). **Start recording** stays disabled until it is checked.
- The server starts Telnyx `record_start` on the recipient (child) leg with `format: mp3`, `channels: dual`, `recording_track: both`, and a stable `command_id` (the recording row id). Recording is not retroactive.
- **Stop recording** sends `record_stop` with `command_id = <row id>:stop`. One recording per call; no restart after stop.
- Uncertain outcomes (timeout, 408/429/5xx, network) show **Retry start / Retry stop**, which resends the same `command_id` so Telnyx ignores duplicates. A rejected start is final.
- Retention is decided server-side from **recipient-connected time** = child-leg answered `occurred_at` → child-leg hangup `occurred_at` (ringing excluded; neither total dial time nor recording length is used).
  - `> 60 000 ms`: retained, bound to the exact intent, lead and user.
  - `<= 60 000 ms` (including exactly 60 s): every provider recording for that leg/session is deleted via `DELETE /recordings/{id}`, then the row is marked `deleted`.
  - Missing or inconsistent timing: held `pending`, never guessed; re-evaluated when the timing arrives or by the sweep.
  - More than one provider recording for a retained call: `review` (manual follow-up, nothing deleted).
- Provider listing (`GET /recordings`) filters on all four identities of the exact recipient leg (`call_leg_id`, `call_session_id`, `call_control_id`, `connection_id`), first page only. The response must match the SDK contract `{ data, meta: { page_number: 1, total_pages } }`. Any item missing `id`/`call_leg_id`/`call_session_id`, or carrying a different leg, session, control id, connection, `source` or `record_type`, throws ("filters not applied"). So do non-2xx responses, malformed bodies and multi-page results. A throwing listing is a retry, never evidence of absence.
- "Saved but not listed" becomes `deleted` only after **3 validated empty listings** (`absent_checks`), spaced by backoff. Failed, malformed or unfiltered listings do not count. If a listing later finds the recording, it is deleted normally.
- A `call.recording.saved` that arrives after the row settled as `none` (or `deleted` before any saved event) reopens it (`pending` / `delete_pending`, counters reset), so a late recording is retained or deleted rather than orphaned. Duplicate saved deliveries are deduplicated by event id, and a row that already had a saved event is not reopened.
- Stale claims: a `starting`/`stopping` row older than 60 seconds (the provider request timeout is 10 seconds) is downgraded to `start_uncertain`/`stop_uncertain` on the next read, start or stop by its owner. Only an operator **Retry** resends, with the same `command_id` (`<row id>` / `<row id>:stop`). Reads never start anything. While the server reports `starting`/`stopping`, the panel re-reads state (GET only) every 5 seconds until it is confirmed or uncertain.
- Hangup, auto-next and manual notes are untouched. The notes panel is mounted exactly once. Sibling components that shared `key={lead.id}` were given distinct keys: the recording control and the recordings list in both dialer panels, the recordings list on Lead Details, and the sequential `InlineLeadWork` notes editor, which an earlier uncommitted change left sharing its key with `EmailSentMarker`. Focused runs now emit no duplicate-key warnings.
- Playback: Lead Details and the dialer lead panel list retained recordings for that lead only. Audio is streamed through `/api/recordings/{id}/audio`, which re-checks authentication and lead scope on every request. Provider URLs never reach client props or logs.
  - Only a single `bytes=start-[end]` range is accepted; suffix ranges, multi-ranges and other units get 416 before any lookup. The upstream request is capped at 4,000,000 bytes.
  - A 206 must return a `Content-Range` that starts at the requested byte and ends inside the requested window, and the body is read with a hard byte bound and must match it exactly.
  - A 200 that ignored the range is served only if it starts at 0 and the whole body fits in 4,000,000 bytes (declared length checked, read bounded). Otherwise the response is 502.
  - `Content-Length`/`Content-Range` are set from the validated bytes, and the upstream fetch has a 20 second timeout covering headers and body.

## Changed files

New:
- `docs/schema-drafts/call-recordings.sql` — additive migration draft (review only).
- `src/lib/voice/recording-policy.ts` — flags, 60 s rule, retry backoff.
- `src/lib/telnyx/recordings.ts` — provider calls, owned start/stop, settle (retain/delete), sweep, signed-webhook handling, scoped list/playback.
- `src/app/api/dialer/intents/[id]/recording/route.ts` — GET state, POST start/stop (same-origin, strict body).
- `src/app/api/leads/[id]/recordings/route.ts` — scoped retained list.
- `src/app/api/recordings/[id]/audio/route.ts` — authorized range-capped audio proxy.
- `src/app/api/cron/call-recordings/route.ts` — `CRON_SECRET`-protected durable sweep.
- `src/components/dialer/call-recording-control.tsx`, `src/components/leads/lead-recordings.tsx`.
- Tests: `tests/call-recording-policy.test.ts`, `tests/call-recording-routes.test.ts`, `tests/call-recording-list-contract.test.ts`, `tests/call-recording-ui.test.tsx`, `tests/call-recording-sequential-ui.test.tsx`, `tests/local-db/call-recordings.integration.ts`.

Modified (recording additions only; other pending work preserved):
- `src/lib/telnyx/call-lifecycle.ts` — `applyTelnyxLeg` stores child answered/ended timestamps, only when `TELNYX_RECORDING_SCHEMA_READY=true`.
- `src/lib/telnyx/voice-webhook.ts` — routes `call.recording.*` to the recording handler; passes `occurred_at`; settles after child-leg events when the schema flag is on.
- `src/components/dialer/browser-dialer.ts` — read-only `connectedIntent` getter.
- `src/components/dialer/browser-call-controls.tsx` — recording status copy.
- `src/components/dialer/single-lead-call.tsx`, `src/components/dialer/dialer-panel.tsx` — mount the control and recordings list (distinct keys); `dialer-panel.tsx` also keys `InlineLeadWork` as `notes-${lead.id}`.
- `src/app/dashboard/dialer/page.tsx`, `src/app/dashboard/call/[id]/page.tsx`, `src/app/dashboard/leads/[id]/page.tsx` — pass the mode / show recordings.

## Tests executed (all passing)

Latest run, after the parent review fixes:
- Focused unit/UI regression: 25 files, 320 tests. That is the 24 files below plus `call-recording-list-contract` (4 tests). `call-recording-routes` now has 13 tests: bounded playback, a wide or misaligned upstream range, an oversized or unknown-length 200, unsupported ranges, timeout, and the per-range authorization recheck. `call-recording-ui` now has 8, adding the stale claim that turns into Retry start with no automatic start.
- After the `InlineLeadWork` key fix: `sequential-dialer-ui`, `dialer-workflow`, `inline-lead-work`, `call-recording-sequential-ui`, `manual-call-notes` and `lead-detail-page` were re-run: 6 files, 106 tests, 0 duplicate-key warnings.
- Local DB rehearsal: 3 files, 15 tests. `call-recordings.integration.ts` now has 13 scenarios, adding:
  - the retained CHECK rejecting a NULL (and a 60,000 ms) `connected_ms`;
  - absence proven only by 3 validated empty listings, with 500, malformed and unfiltered listings not counted, and exact four-identity filters asserted;
  - a recording that reappears during the absence checks being deleted;
  - a late saved event after `none` reopening the row and deleting the provider copy;
  - stale `starting`/`stopping` claims downgraded by age, with same-command-id retries and no starts from reads.
- `npx tsc --noEmit -p .` clean; `npx next lint` no warnings or errors.

Earlier run:
- Focused unit/UI regression (24 files, 310 tests): `call-recording-policy`, `call-recording-routes`, `call-recording-ui`, `call-recording-sequential-ui`, `manual-call-notes`, `call-notes-timeout`, `individual-call-start`, `individual-lead-call-ui`, `individual-lead-call`, `individual-call-telnyx-hang`, `sequential-dialer-ui`, `sequential-session`, `telnyx-webhook`, `telnyx-call-flow`, `telnyx-corrections`, `telnyx-owner-hangup`, `telnyx-hangup-idempotent`, `browser-dialer`, `lead-detail-page`, `inline-lead-work`, `dialer-workflow`, `live-hangup-repro`, `telnyx-remote-audio`, `telnyx-ringback`.
- Local DB rehearsal (`npx vitest run --config tests/local-db/vitest.config.ts ...`), 3 files, 10 tests: `call-recordings.integration.ts` (8), `telnyx-schema.integration.ts`, `call-notes.integration.ts`.
  - `call-recordings.integration.ts` applies `telnyx-voice-review-only.sql` then `call-recordings.sql` to the guarded local staging Postgres inside a transaction that is always rolled back, delivers Ed25519-signed webhooks through the real handler, and uses a fake Telnyx HTTP layer (no network). It covers: owner/lead/leg-scoped start with the documented body and idempotency; uncertain retry with the same `command_id`; rejected start is final; retain at 61 s with scoped list/playback and duplicate-delivery no-op; delete at exactly 60 s including the provider copy and no re-delete on later events; ringing excluded (30 s ring + 45 s connected → deleted); missing duration held pending then resolved; delete failure retried by the sweep until gone; bad signature, wrong leg/session/connection, another intent's `client_state` and schema-flag-off all rejected without touching the row. It asserts `call_recordings` does not exist after rollback.
- `npx tsc --noEmit -p .`: clean. `npx next lint`: no warnings or errors.

The jsdom "Not implemented: HTMLMediaElement.prototype.pause" stderr lines are pre-existing teardown noise from the Telnyx adapter and do not affect results.

## Production prerequisites and migration path (parent-owned)

1. Back up the production database.
2. Ensure the Telnyx voice schema is applied first: `docs/schema-drafts/telnyx-voice-review-only.sql` (adds the Telnyx intent columns and `telnyx_webhook_events`, which recording depends on). Skip if already applied.
3. Apply `docs/schema-drafts/call-recordings.sql`. It is additive: two nullable `call_intents` columns, and a new `call_recordings` table that includes `absent_checks`. Its retained CHECK requires a non-NULL `connected_ms > 60000`. RLS is enabled, and anon/authenticated access is revoked. If an earlier draft of this file was ever applied anywhere, drop and recreate `call_recordings` from the current draft instead; the table was never used in production. Rehearse locally first with:
   `npx vitest run --config tests/local-db/vitest.config.ts tests/local-db/call-recordings.integration.ts`
4. Telnyx Call Control App (the one in `TELNYX_CALL_CONTROL_APP_ID`): confirm its webhook URL is `https://<production-host>/api/telnyx/voice` so `call.recording.saved` and `call.recording.error` arrive there, signed with the existing `TELNYX_PUBLIC_KEY`. No number or routing changes are needed.
5. Set `CRON_SECRET` (at least 16 characters) and schedule the durable sweep (below).
6. Set `TELNYX_RECORDING_SCHEMA_READY=true` and deploy. This enables child-leg timing writes, recording webhooks, the sweep and playback; Record stays hidden.
7. Verify on a preview: lead pages load, a normal call with no recording behaves as before, and the sweep returns `{ claimed: 0 }`.
8. Set `TELNYX_RECORDING_ENABLED=true` (with `VOICE_PROVIDER=telnyx`) and deploy to show the Record button.

Rollback: unset `TELNYX_RECORDING_ENABLED` to hide Record. Keep `TELNYX_RECORDING_SCHEMA_READY=true` until no rows are `pending` / `delete_pending`, so already-started recordings still reach retain-or-delete.

## Environment flags

| Variable | Purpose |
| --- | --- |
| `TELNYX_RECORDING_SCHEMA_READY=true` | Schema applied: timing writes, recording webhooks, sweep, playback. |
| `TELNYX_RECORDING_ENABLED=true` | Shows Record (also requires the schema flag and `VOICE_PROVIDER=telnyx`). |
| `CRON_SECRET` | Bearer secret for the sweep route (min 16 chars). |
| Existing: `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `TELNYX_CALL_CONTROL_APP_ID`, `TELNYX_CONNECTION_ID` | Unchanged; used for commands, list/delete/media and webhook verification. |

## Durable worker scheduling

Retention is durable DB state (`call_recordings.retention`, `attempts`, `next_attempt_at`, backoff `min(2^attempts, 360)` minutes), not a browser timer. Webhooks settle inline; the sweep picks up anything deferred or failed (missing timing, saved event not yet arrived, failed deletes). It claims due rows with `FOR UPDATE SKIP LOCKED`, so concurrent runs are safe.

Invocation:

```bash
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<production-host>/api/cron/call-recordings
```

Vercel cron (not added; `vercel.json` left untouched for the parent):

```json
{ "crons": [{ "path": "/api/cron/call-recordings", "schedule": "*/15 * * * *" }] }
```

On a Hobby plan, cron is limited to daily (`"0 9 * * *"`); short calls would then keep their provider copy until the next run if the inline settle failed. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET` is set.

## Operations and gates

- Monitor rows in `pending`, `delete_pending` and `review`; `review` needs a human decision. Repeated `last_error = 'list_uncertain'` means the provider listing is failing validation; it never results in `deleted`.
- Range responses are capped at 4,000,000 bytes to stay under Vercel's 4.5 MB response limit. If the media host ignores Range requests for files larger than that, playback returns 502 instead of streaming an unbounded body. Verify seeking and playback on a preview before enabling.
- Get legal review of the consent wording and process (Pennsylvania and other all-party-consent states).

## Blockers / not verified

- No live Telnyx verification: real `record_start`/`record_stop`, `call.recording.saved` delivery, list filtering and delete were exercised only against the documented contracts with a fake HTTP layer, because test calls were not permitted.
- The migration has not been applied to any shared or production database.
- Sweep scheduling is not configured.
