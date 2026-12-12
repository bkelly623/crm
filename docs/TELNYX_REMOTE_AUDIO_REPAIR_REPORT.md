# Telnyx remote audio repair

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. No credentials, provider calls, database writes, environment changes, or deployment.

## Cause

Production read-only status showed recent intents accepted with both legs terminal. That shows the PSTN command was accepted. It does not show that a person answered or that this browser played remote audio.

`@telnyx/webrtc` 2.27.10, in `lib/bundle.mjs`, attaches remote media only inside the peer `track` handler: it stores `options.remoteStream` and calls `attachMediaStream` with `options.remoteElement`. The element resolver returns null unless the value is an element id, a function, or an `HTMLMediaElement`. `attachMediaStream` then sets `autoplay`, `playsinline`, and `srcObject`. It never calls `play()`. The call constructor uses the session element only when `newCall` does not pass its own. This dialer never set either one, so the remote stream had nowhere to play. Microphone send (`audio: true`) was already present.

A failing test confirmed the missing sink: `newCall` options had no `remoteElement`, so the SDK attach left `srcObject` unset.

## Change

Each outbound park call now creates one `HTMLAudioElement`, appends it to the document, and passes it as `newCall({ remoteElement })`. The element is not `display: none` and is not muted. On `telnyx.notification` `callUpdate`, or immediately if the stream is already present, playback calls `play()`. A rejection is caught and shown as remote audio blocked. The visible **Enable call audio** control calls `play()` again from the click. It does not redial, and a local `active` leg is still not treated as “Recipient connected.”

Hangup, dispose, device destroy, and a cancelled connect pause the element, clear `srcObject`, and remove it. Remote tracks are not stopped by this cleanup. The next call gets a new element. Manual and sequential screens share the same control.

## What the tests do not prove

jsdom 26 has no `MediaStream` and its `play()` / `pause()` throw “Not implemented.” Tests use a stream fixture and a mocked `play()` promise. They prove the element, the SDK-shaped `srcObject` assignment, blocked-playback recovery, cleanup, and that local active does not render “Recipient connected.” They do not prove a person heard audio. The mobile harness never connects a call, so it cannot show this control. The button was rendered through the real `BrowserCallControls` in jsdom, including the `min-h-[48px]` class.

## Verification

```text
npx vitest run tests/telnyx-remote-audio.test.tsx tests/telnyx-browser.test.ts tests/browser-dialer.test.ts tests/dialer-stuck-recovery.test.ts tests/individual-call-start.test.tsx tests/sequential-session.test.ts tests/browser-dialer-ui.test.tsx
npx eslint src/components/dialer/telnyx-sdk-adapter.ts src/components/dialer/browser-dialer.ts src/components/dialer/browser-call-controls.tsx tests/telnyx-remote-audio.test.tsx
npx tsc --noEmit --incremental false
```

Those Vitest files passed (remote-audio, browser adapter, browser dialer, stuck recovery, individual call start, sequential session, browser dialer UI). ESLint and `tsc` exited 0. Full suite, build, and deploy were not run.

## Blocker

The parent still has to deploy. Until then the live browser keeps the old missing sink. After deploy, a blocked Android Chrome autoplay needs the Enable call audio tap. This worker did not place a call and does not claim remote audio was heard.
