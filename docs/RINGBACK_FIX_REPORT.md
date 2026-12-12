# Ringback and webhook command fix

Status: **not deployed**. No credentials, live calls, provider changes, database changes, or production release. List-pass workflow, the manual `/dashboard/call/[id]` split, remote audio, and explicit Hang up behavior were left in place. Session `d06b988b-e083-4e45-9ff6-5278c5224e29`.

## What was proven

The nine production intents in `docs/RING_ONCE_LIVE_INVESTIGATION.md` were accepted, and seven of them later bridged. That sample has no browser AudioContext timestamps. It does **not** prove why those handsets went quiet. It does prove two server defects: parent `call.bridged` events with no `custom_headers` and no `client_state` were rejected with 422 at the required intent id, and terminal teardown logged Telnyx hangup 422 code 90018 (“call already ended”) which this handler turned into HTTP 503.

In source, before this change, local ringback stopped on SDK `media-active`. The adapter emits that when the browser leg state is `active`, which is the parked browser leg, not proof the recipient answered. The same function also stopped the oscillators after 40 seconds. Either stop can leave one burst and then silence while the PSTN leg is still ringing. That mechanism is proven in the previous source. It is **not** confirmed as the cause of the nine calls.

## What changed

- The local tone stays 440 Hz + 480 Hz, 2 seconds on and 4 seconds off, with no 40-second cap. SDK `media-active` only records `browserLegActive`. The tone stops when the server child status is no longer `ringing` (answered `in-progress`, or a terminal child status), or on hangup, failure, hold, disconnect, uncertain, wrap-up, or dispose. A one-second status read while the tone is up applies that child status so an answer is not left under the tone until the exponential poll. A failure of that read does not mark the call uncertain and does not change the existing poll generation or backoff. Mute does not stop the tone. The next call closes the previous `AudioContext` and opens another.
- If `AudioContext.resume()` does not reach `running`, the tone flag is cleared and the screen shows **Enable calling tone**. That control only resumes the existing context. It does not redial. A running context is not reported as proof the speaker made sound.
- A signature-verified parent event with no intent header is accepted only when `call_control_id`, `call_session_id`, `call_leg_id`, and `connection_id` all equal the stored parent leg on the credential connection, and that query returns one row. A wrong leg, unknown control, or the call-control app without `client_state` stays 422. Child events still require `client_state` on the app id. A replayed event id returns the previous acknowledgement and does not apply twice.
- `hangupLeg` treats HTTP 422 with allowlisted code `90018` as success and then the webhook can record the event. A different 422 code, a 500, and the same code on `answer` still fail. Two-leg release, rejected dispatch, and scope checks are unchanged.

## Commands

- `npx vitest run tests/telnyx-ringback.test.tsx tests/telnyx-hangup-idempotent.test.ts tests/telnyx-corrections.test.ts tests/telnyx-webhook.test.ts` — 4 files, 31 passed.
- `npm test` — 75 files, 949 passed. That includes the Chrome loopback harness.
- `npx eslint . --max-warnings 0` — exit 0.
- `npx tsc --noEmit --incremental false` — exit 0.
- `npm run build` — exit 0. `/dashboard/dialer` and `/dashboard/call/[id]` both built.

The Chrome harness at the existing loopback page opened three real `AudioContext`s across three synthetic sequential calls. The first context was still open after a synthetic browser-leg `media-active`, and the two earlier contexts were closed before the last call. It did not sample the 2s/4s gain in the speaker and it did not place a Telnyx call.

## Limits

- Handset audio for the reported calls remains unverified. Do not treat this as proof those callers will hear ringback or the remote party.
- Until the one-second status read returns a decided child status, the local tone can still overlap the start of an answered call. It no longer stops merely because the browser leg became active.
- Parent bridge association does not accept a control id by itself, and it does not read an intent id out of any other payload field.

## Blocker

Parent owns release of `dpl_7cRcFBCxahm9Ypq6co291g3NSEd9`’s successor. This working tree was not deployed.
