# Telnyx voice implementation report

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`
Writer: `cursor-telnyx`
Date: 2026-10-11

This slice adds a default-off Telnyx path beside the existing Twilio dialer. Twilio remains the provider when `VOICE_PROVIDER` is unset or `twilio`. A correction pass then fixed the deployment blockers found in source review. No credentials were read, no provider or production database writes were made, and nothing was deployed or committed. Physical audio was not verified. Unit tests exercise contracts, signatures, and control flow with mocks. One local schema rehearsal used the synthetic database and rolled back.

## What is live in this repo

Calling through Telnyx stays off until the parent applies the review SQL and sets the flags below. Until `TELNYX_SCHEMA_READY=true`, issuance throws `schema_inactive` before any inventory fetch or database write. A typo in `VOICE_PROVIDER` returns 503 and does not fall through to Twilio.

Telnyx ids are stored only in `telnyx_*` columns and `calls.provider_call_id`. They are not written into `account_sid`, `caller_id_sid`, `parent_call_sid`, `child_call_sid`, or `twilio_call_sid`. The Prisma `CallIntent` model is unchanged, so existing Twilio queries do not select columns that production does not have yet.

## Daily attempt cap

The cap is implemented and unit-tested, and it is not enforceable on the current production schema.

- Default is 25 when `TELNYX_DAILY_ATTEMPT_CAP` is unset or empty. A non-numeric or out-of-range value is `misconfigured`. Range is 1–1000.
- Timezone is `TELNYX_ATTEMPT_TIMEZONE`, an IANA name. Empty or unknown is `misconfigured`. There is no UTC default.
- When the schema flag is on, issuance locks the profile, then the lead, then `pg_advisory_xact_lock(hashtextextended('telnyx:' || caller number, 0))`. The count is `count(*)::int`. A non-integer count throws `unavailable` and does not treat the cap as reached. The 26th attempt returns HTTP 429 `{ error, cap, timezone }`.
- Expiry inside that transaction updates only `provider = 'telnyx'`, `state = 'issued'`, `parent_call_sid IS NULL`, `telnyx_parent_call_control_id IS NULL`, and `telnyx_dispatch_state IS NULL`. Those expired rows are excluded from the count.
- Until the review SQL is applied, those rows cannot be inserted, so the count cannot run in production. Issuance is refused first. Do not treat the flag alone as proof the cap is active.

## End-to-end flow

1. Inventory. `GET /api/dialer/numbers` lists active Telnyx numbers whose `connection_id` equals `TELNYX_CONNECTION_ID`. The JSON `sid` is the Telnyx numeric phone-number id. Twilio `PN` ids and numbers on another connection are dropped.
2. Owned caller. `POST /api/dialer/intents` accepts only a numeric id. The server loads `GET /v2/phone_numbers/:id` and requires status `active` on the configured connection. The browser cannot choose the destination or the caller number.
3. Intent. The same eligibility, DNC, segment, and single-lease rules as Twilio apply. The insert leaves Twilio SID columns null and stores `provider = 'telnyx'`, the connection id, and the phone-number id. A lease row blocks a concurrent call.
4. Token. `GET /api/telnyx/token` is authenticated and scoped to the signed-in sales profile. Before minting, it refuses with 409 when another user already holds a Telnyx lease. The server `POST`s `/v2/telephony_credentials/:id/token` and returns `{ token, identity, provider: "telnyx", parkDestination }`. The API key stays on the server. The token must be a three-part JWT. This does not create a second SIP identity.
5. Browser. `TelnyxRTC` connects with `login_token` and waits for `telnyx.ready`. `newCall` targets only the park SIP URI, with `audio: true` and custom header `X-CRM-Intent-Id`. It does not send `callerNumber` or the lead phone. Microphone permission, hangup, mute, and digits stay on the existing dialer. Inbound browser ringing is hung up and surfaced as an error, never answered. The login JWT is not rotated in place (`updateToken` throws); a new prepare is required. Official token lifetime is 24 hours or until the credential expires, whichever is sooner.
6. Park webhook. `POST /api/telnyx/voice` verifies `telnyx-signature-ed25519` and `telnyx-timestamp` over the exact `${timestamp}|${rawBody}` bytes with the Ed25519 public key. Replay window is ±300 seconds. Config is loaded and `connection_id` is checked before any hangup. A parked parent is `call.initiated` with `state = parked`, `to` equal to the park SIP, and `X-CRM-Intent-Id`. Direction is not used for that classification. Official parked samples use `outgoing`, and a parked browser leg may arrive as `incoming`; a PSTN inbound `to` is an E.164 number and is never the park SIP.
7. Bind. `bindParkedTelnyxLeg` reloads the owned number before locks, then locks profile then lead, rechecks actor scope, eligible lead, destination, `TELNYX_CALLING_ENABLED`, and `TELNYX_SCHEMA_READY`, and updates `issued` to `bound` only when the lease exists, dispatch is null, the connection matches, and the intent is unexpired. The same parent control id and session already bound returns success so dispatch can continue. A revoked or conflicting bind hangs up the parent and remembers the event.
8. Dispatch. `acceptParkedDispatch` claims with a conditional update to `telnyx_dispatch_state = 'claimed'`. Only the claim winner dials. `command_id` is the intent UUID. Telnyx documents that it ignores other Dial commands with the same `command_id`. The app still does not dial again on retry. Success is returned only after `verifiedDialLeg` accepts the response (`is_alive === false`, control id present, UUID leg id, session equal to the parent session) and a follow-up update stores that exact child and returns one row. Timeout, 5xx, network, or a bad body sets `uncertain` and returns 503 without remembering the webhook, so Telnyx can retry. A retry of `claimed` or `uncertain` reconciles `GET /v2/connections/:id/active_calls` and accepts only one match on `client_state`, session, and a control id different from the parent. `meta.next` stays uncertain. Other 4xx responses set `rejected`, hang up the parent, remember the event, and return 409 `dispatch_rejected`. An already accepted row with the same child returns accepted without a second dial. A lost dial is never reported as success.
9. Child association. Later events for the park SIP use the intent header and must match the stored parent control id and session. Child events use `client_state` only to find the intent. `applyTelnyxLeg` requires `dispatch_state = accepted` and the exact stored child control id, and it rejects a mismatched session or leg. A signed unrelated call with the same `client_state` returns 422 and does not update. A child event before acceptance returns 503 so it can be retried. Duplicate and out-of-order events are covered in `tests/telnyx-corrections.test.ts`.
10. Calls row. The first child event inserts `calls` with `provider = 'telnyx'`, `provider_call_id` set to the child control id, and `twilio_call_sid` null, and increments `dialed_count` once. Later child events update `status`, `ended_at`, and `duration_seconds`. Duration is stored only for a terminal status with an integer from 0 through 14400. Recording URLs are not stored.
11. Hangup propagation. When one leg becomes terminal and the other is still live, the webhook hangs up the other leg. The hangup `command_id` is the webhook event id, not the dial command id. A hangup command failure returns 503, does not remember the event, and leaves the lease. The lease is deleted only when both legs are terminal. Parent hangup therefore asks to terminate the child, and child `user_busy` / no-answer asks to terminate the parent. Controller and webhook tests cover both directions.
12. Status and reconcile. `readVoiceIntentStatus` uses the Telnyx reader only when `VOICE_PROVIDER=telnyx` and `TELNYX_SCHEMA_READY=true`. Otherwise it uses the Twilio reader. Terminal proof uses `telnyx_child_call_control_id`, not `child_call_sid`. The JSON shape matches Twilio: `id`, `leadId`, `state`, `expiresAt`, `parentStatus`, `childStatus`, `finishedAt`, `locked`, `canStartNewIntent`, and recording do-not-record. `GET` without an id calls the Twilio reader with the user id only. `POST /api/dialer/intents/:id/reconcile` may store an observed child when dispatch is `claimed` or `uncertain`, then still returns held for a live call. An empty active-call list is not terminal.
13. Inbound PSTN. After the connection check, direction `incoming` whose `to` is not the park SIP is the callback path. It is not mixed with number-level SIP forwarding. If `TELNYX_INBOUND_FORWARD_ENABLED` is not exactly `true`, the leg is hung up and the response is `{ disposition: "inbound_blocked_pending_configuration" }`. When enabled, `TELNYX_INBOUND_FORWARD_TO` and comma-separated `TELNYX_INBOUND_NUMBERS` must be E.164, and the destination must not be in the allowlist. Forwarding runs only when `to` is on that allowlist and `ownedTelnyxNumberByPhone` finds exactly one active number on the connection. A loop is blocked when `from` is not E.164, equals `to`, equals the destination, or is itself allowlisted. The command is Call Control transfer on the same connection, `record` omitted, and no `call_intents` row and no daily-cap burn. Later inbound events after `call.initiated` return `inbound_forwarded` without a second transfer. `message.*` returns 422. There is no SMS in this slice.

Sequential session behavior, recording off, and the Twilio token, voice, and status routes are unchanged when the provider is Twilio.

## Required Telnyx configuration

Parent creates these before enabling the flags. This agent did not call Telnyx.

- Credential connection with `outbound.call_parking_enabled` true, `webhook_api_version` `"2"`, and `webhook_event_url` set to `{TELNYX_WEBHOOK_BASE_URL}/api/telnyx/voice`.
- One telephony credential created ahead of time and left to propagate. The app only mints a JWT for `TELNYX_TELEPHONY_CREDENTIAL_ID`. One credential is one SIP identity. The token route blocks a second actor who already has a Telnyx lease. The same user can prepare again. JWTs cannot be rotated in place.
- Both purchased numbers active and assigned to that connection. Leave number-level SIP forwarding and portal call forwarding off for these numbers. Portal forwarding and Call Control transfer on the same number would compete. Inbound callbacks in this app use Call Control `POST /v2/calls/:call_control_id/actions/transfer` only, after the parent sets the three inbound environment names below to a verified destination.
- A park SIP URI (`sip:user@host`) that is not a phone number and does not contain an 8-digit run. Set `TELNYX_CALL_PARKING_ENABLED=true` only after the connection setting is confirmed. The webhook still requires `state = parked`.
- Ed25519 public key from the Telnyx portal, base64, 32 bytes, in `TELNYX_PUBLIC_KEY`.
- API key only in `TELNYX_API_KEY` on the server.

Environment names, no values:

| Name | Role |
| --- | --- |
| `VOICE_PROVIDER` | Unset or `twilio` keeps Twilio. Exact `telnyx` switches. Anything else is invalid. |
| `TELNYX_CALLING_ENABLED` | Must be `true`. |
| `TELNYX_SCHEMA_READY` | Must be `true` only after the review SQL is applied. Default off. |
| `TELNYX_CALL_PARKING_ENABLED` | Must be `true` after the connection parks outbound calls. |
| `TELNYX_API_KEY` | Server only. |
| `TELNYX_PUBLIC_KEY` | Webhook verification. |
| `TELNYX_CONNECTION_ID` | Numeric connection id. |
| `TELNYX_TELEPHONY_CREDENTIAL_ID` | Pre-created credential. |
| `TELNYX_PARK_SIP_URI` | Browser destination. |
| `TELNYX_WEBHOOK_BASE_URL` | HTTPS origin only. |
| `TELNYX_ATTEMPT_TIMEZONE` | IANA timezone for the daily cap. Required. |
| `TELNYX_DAILY_ATTEMPT_CAP` | Optional. Empty means 25. |
| `TELNYX_INBOUND_FORWARD_ENABLED` | Exact `true` enables transfer. Anything else hangs up inbound PSTN after the connection check. |
| `TELNYX_INBOUND_FORWARD_TO` | Server-only E.164 destination. Never taken from the client. Required when forwarding is enabled. |
| `TELNYX_INBOUND_NUMBERS` | Comma-separated E.164 allowlist of owned numbers that may be forwarded. The destination must not appear in this list. |

## Schema

`docs/schema-drafts/telnyx-voice-review-only.sql` is review-only. It is not referenced by Prisma, `package.json`, or application startup. Applying it does not enable calling. It adds `telnyx_dispatch_state` with a check that the value is null, or the row is bound and the state is `claimed`, `uncertain`, `accepted`, or `rejected`.

Production checks require Twilio `AC` / `PN` / `CA` shapes and treat a bound row as `parent_call_sid IS NOT NULL`. Telnyx `call_control_id` values are UUIDs or `v3:` tokens. The draft adds nullable provider columns, keeps Twilio rows on the SID checks, requires Telnyx SID columns to stay null, replaces the bound and terminal proofs per provider, and adds `telnyx_webhook_events` plus `calls.provider` / `calls.provider_call_id`.

Local rehearsal, after the correction, on the documented synthetic database only (`127.0.0.1:55437` / `crm_local_staging`, credentials file mode 0600):

`npx --no-install vitest run --config tests/local-db/vitest.config.ts tests/local-db/telnyx-schema.integration.ts`

Result: 1 file, 1 test passed, 286ms, started 22:17:53 UTC. The test applied the review SQL inside a transaction, inserted a synthetic profile, lead, and Telnyx intent, rejected a Twilio `CA` parent SID, stored `v3:` parent and child ids with `telnyx_dispatch_state = accepted` and `parent_call_sid` still null, then threw `ROLLBACK_REHEARSAL`. The 12-table snapshot matched the pre-run digest. This did not change the database and did not enable calling.

## Tests and commands

Correction tests were written against the blockers and then the implementation was updated until they passed.

Final sequence after the last source edit, run one after another in one shell (`npm test && npm run lint && npm run typecheck && npm run build`):

| Command | Result |
| --- | --- |
| `npm test` | exit 0. 55 files, 836 tests passed. Started 22:15:23 UTC, duration 28.90s. Includes `tests/telnyx-corrections.test.ts` (11), `tests/telnyx-call-flow.test.ts` (11), `tests/telnyx-webhook.test.ts` (6), `tests/telnyx-browser.test.ts` (3). |
| `npm run lint` | exit 0 (`eslint . --max-warnings 0`) |
| `npm run typecheck` | exit 0 (`tsc --noEmit --incremental false`) |
| `npm run build` | exit 0. Next.js 15.5.27 compiled successfully in 13.3s. Routes include `/api/telnyx/token` and `/api/telnyx/voice`. |

The combined command exited 0 at 22:17:19 UTC. No `.next` build ran beside another build. These tests did not place a call or open a microphone. The local schema rehearsal above ran after that sequence and is not part of `npm test`.

## Changed files

Modified:

- `package.json`, `package-lock.json` — `telnyx` ^7.25.0 and `@telnyx/webrtc` ^2.27.10
- `next.config.ts` — `serverExternalPackages: ["telnyx"]`
- `src/app/api/dialer/numbers/route.ts`
- `src/app/api/dialer/intents/route.ts`
- `src/app/api/dialer/intents/[id]/route.ts`
- `src/app/api/dialer/intents/[id]/reconcile/route.ts`
- `src/app/dashboard/dialer/page.tsx`
- `src/components/dialer/browser-dialer.ts`
- `src/components/dialer/caller-id-selector.tsx`
- `src/components/dialer/dialer-panel.tsx`
- `src/components/dialer/use-browser-dialer.ts`

Added:

- `src/lib/voice/provider.ts`, `src/lib/voice/intent-status.ts`
- `src/lib/telnyx/config.ts`, `http.ts`, `commands.ts`, `numbers.ts`, `webhook.ts`, `call-intents.ts`, `call-lifecycle.ts`, `intent-status.ts`, `voice-webhook.ts`
- `src/app/api/telnyx/token/route.ts`, `src/app/api/telnyx/voice/route.ts`
- `src/components/dialer/telnyx-sdk-adapter.ts`
- `tests/telnyx-webhook.test.ts`, `tests/telnyx-call-flow.test.ts`, `tests/telnyx-browser.test.ts`, `tests/telnyx-corrections.test.ts`
- `tests/local-db/telnyx-schema.integration.ts`
- `docs/schema-drafts/telnyx-voice-review-only.sql`
- `docs/TELNYX_IMPLEMENTATION_REPORT.md`
- `.hermes-cursor-worker.lock` — this writer’s lock, session `d06b988b-e083-4e45-9ff6-5278c5224e29`

Existing untracked import reports, `docs/TELNYX_IMPLEMENTATION_TASK.md`, and `docs/TELNYX_CORRECTION_TASK.md` were left untouched. The inbound missed-call text-back URL is outside this repo and was not changed.

## Blockers and remaining parent work

- Review and apply `docs/schema-drafts/telnyx-voice-review-only.sql` on a backup. Leave `TELNYX_SCHEMA_READY` unset until that lands. The daily cap is not enforced before that. The local rehearsal rolled back and is not a production migration.
- Create the credential connection, telephony credential, park SIP, webhook URL, and public key. Assign the two numbers. Leave portal number forwarding off. Then set the environment names above and deploy. This slice did not deploy.
- Inbound forwarding is implemented and default off. Owned-connection inbound PSTN is explicitly hung up with `inbound_blocked_pending_configuration` until `TELNYX_INBOUND_FORWARD_ENABLED=true` and a verified `TELNYX_INBOUND_FORWARD_TO` plus `TELNYX_INBOUND_NUMBERS` are set. Do not enable that until the destination is verified.
- Reconciliation will not finish a call from an empty active-call list. A missed webhook leaves the lease held. Uncertain dispatch stays uncertain unless exactly one active call matches.
- One shared telephony credential remains one SIP identity. A second actor is refused a JWT while a Telnyx lease exists. That does not add a second credential, and a JWT still cannot be rotated in place.
- Login JWTs are not refreshed in place.
- No live call, no microphone check, and no audio path was verified. Passing mocks do not prove a bridged call.
