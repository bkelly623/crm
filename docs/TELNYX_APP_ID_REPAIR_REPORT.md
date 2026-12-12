# Telnyx Call Control app id repair

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Worker did not read credentials, place calls, change environment, deploy, or create a Call Control application.

## Confirmed cause

Parent captured two live `telnyx_command_rejected` lines on deployment `dpl_926iFFMAXVRf1i4X2gfxGGZdjgWp`: HTTP 422, Telnyx code `10015`. Official Dial documents that `connection_id` is the Call Control App id, and `10015` is an invalid Call Control App id. The account Call Control application inventory was empty. `POST /calls` was sending `TELNYX_CONNECTION_ID`, the SIP credential connection. The keypad flash is the browser park leg starting, then the rejected PSTN dial ending that leg. No recipient call is placed.

Official create schema (`POST /v2/call_control_applications`) returns `data.id` as an int64 string and takes a separate `outbound.outbound_voice_profile_id`. Required body fields are `application_name` and `webhook_event_url`. `webhook_api_version` defaults to `"1"`. This webhook handler accepts the v2 event envelope already used by the credential connection.

## Source split

`TELNYX_CALL_CONTROL_APP_ID` is required and must match `/^[0-9]{8,32}$/`. It must differ from `TELNYX_CONNECTION_ID`. Missing, malformed, or equal values throw `TelnyxFlowError("misconfigured")` inside `loadTelnyxConfig` before an intent insert or a dial. There is no production fallback to the credential connection. Test fixtures stub a distinct synthetic id only.

`POST /calls` `connection_id` is `config.callControlAppId`. Uncertain child observation lists active calls on that app id.

`TELNYX_CONNECTION_ID` is unchanged and still used for browser credential and park binding, caller ownership and inventory, inbound forwarding, and the persisted `telnyx_connection_id`.

## Webhook association

Signature verification still runs first. An unknown connection is rejected with 422 and is not hung up.

Parked parent events, inbound events, and other parent-leg events must use the credential connection. Child events (`client_state` intent) must use the Call Control app id and then the existing persisted child control, leg, session, and intent checks. A child event on the credential connection, or a park or inbound event on the app id, is 422. The app id alone does not authorize an update.

A child event that arrives before the dial response has stored the child still throws `uncertain` while dispatch is claimed or uncertain. The handler returns 503 and does not remember the event, so Telnyx can retry. Schema checks were not weakened. Rejected no-child lease release is unchanged and still does not set `finished_at`.

## Failed start

A settled terminal parent with no child sets `BrowserDialer.terminalProof` false, phase `wrapup`, and the error “The call did not start. Complete wrap-up, then call again yourself. This does not redial.” The list session stops with that sentence and does not request another lead. There is no automatic retry of a rejected dial. A real two-leg terminal proof still wraps as a completed call.

## Verification

```text
npx vitest run tests/telnyx-call-flow.test.ts tests/telnyx-webhook.test.ts tests/telnyx-corrections.test.ts tests/telnyx-rejected-release.test.ts tests/browser-dialer.test.ts tests/sequential-session.test.ts tests/telnyx-browser.test.ts tests/dialer-stuck-recovery.test.ts
npx eslint src/lib/telnyx/config.ts src/lib/telnyx/voice-webhook.ts src/lib/telnyx/call-lifecycle.ts src/components/dialer/browser-dialer.ts src/components/dialer/sequential-session.ts src/components/dialer/browser-call-controls.tsx src/components/dialer/dialer-panel.tsx tests/telnyx-call-flow.test.ts tests/telnyx-webhook.test.ts tests/telnyx-corrections.test.ts tests/telnyx-rejected-release.test.ts tests/browser-dialer.test.ts
npx tsc --noEmit --incremental false
```

Vitest: 8 files, 119 tests, passed. ESLint and `tsc` exited 0. Local database integration, the full suite, build, and deploy were not run. No live call was placed.

## Parent deployment and verification

Provisioned and GET-verified dedicated Call Control app3070150712928241343, v2 webhook to canonical voice route, same outbound profile3068650217818555480. Read back original credential connection/parking/webhook and number assignments; preserved. Profile remains enabled, US-only, $5/day enabled, rate0.05, concurrency2, recording none. Creation journal outside repo at dirtyharry/workspace/crm-callcontrol-repair/creation-journal.json. Whole profile object comparison changed following associated app creation (connections_count2); no profile PATCH was sent.

Production TELNYX_CALL_CONTROL_APP_ID set and exact single-environment-resource GET confirmed value and production-only scope. Full suite913/913, lint, typecheck, local production build passed. Canonical alias independently verified READY dpl_6AXN91T94jAKvBT1v1A7dyNYMa3v / https://crm-7k1ifyfyb-b-kellys-projects.vercel.app. Anonymous token API401. No calls placed; recipient connection/audio/phone Hang up acceptance remains pending.

Caution:10015 is a general invalid-request code; code alone does not prove which parameter was rejected. The source's credential-connection use contradicts the Dial app-ID contract and the account had no app. That configuration mismatch is corrected; actual call acceptance is not implied.

## Original worker handoff (completed by parent)

Create one Call Control application. Point `webhook_event_url` at the existing voice webhook, set `webhook_api_version` to `"2"`, and set `outbound.outbound_voice_profile_id` to the existing profile `3068650217818555480`. Leave `first_command_timeout` at its default false so the parked browser leg is not ended before the dial command. Do not move the credential connection `3068739324053817098`, its credential, or the two number assignments.

Set `TELNYX_CALL_CONTROL_APP_ID` to the new application's `data.id`. Do not replace `TELNYX_CONNECTION_ID`. Until that variable is present and distinct, configuration fails closed and no outbound call is issued. Deploy after the variable is set. This worker did not do that.
