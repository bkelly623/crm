# Silent call investigation

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. No credentials, network calls to Telnyx, provider writes, or deployment. This does not claim the live call is fixed.

## What the latest call shows

Parent read intent `b1ce14fe-1919-4c2f-8eb5-1d72c3e59994`. Created `01:38:20Z`. Parent canceled `01:38:44.658Z`. Child answered `01:38:44.914Z` and hung up `01:38:45.022Z`. No bridged event. The browser leg was up about 24 seconds, and the recipient leg was answered for about 108 milliseconds. That interval cannot carry a conversation. Parent is still checking that the provider filter matched the right legs. Signaling times are not proof of audio.

## Confirmed source gap

Before this change, `src/components/dialer` had no ringback, ringtone, or local tone. The installed SDK plays ringback only from `ringtoneFile` / `ringbackFile`. This client passes neither. SDK `ringing` and `active` both emitted `accept`, which only starts a status poll. Neither state was labeled “Recipient connected.” “Recipient connected” still requires the server child status `in-progress`.

A user waiting on an unanswered or unbridged call therefore heard silence. That matches a call that spent almost all of its time before answer, with no local tone.

## Ringback that was added

The Start/Call click creates a 440 Hz tone at low gain, pulsed every 2 seconds, and stops it after 40 seconds. It also stops on SDK `active`, SDK `held`, a server child status of `in-progress`, terminal settlement, hangup, interrupt, or dispose. Recover and Prepare do not start it. SDK `active` sets `browserLegActive` and does not change the phase to connected.

While the phase is dialing or ringing, or the browser leg is active and the recipient is not confirmed, the controls say “Calling / waiting for answer.”

Stopping at SDK `active` is the requested boundary. On a parked WebRTC leg that becomes active before the person answers, the tone stops and the wait is silent again unless Telnyx plays ringback on that leg. The label stays on during that wait. This does not add network ringback and does not play over a confirmed conversation.

## Local media result

Headless Chrome `linux-152.0.7977.75` ran the exported adapter with two local `RTCPeerConnection`s and a generated 440 Hz tone. No Telnyx socket was opened. The page assigned the real remote stream to the element `newCall` received. That is the same `srcObject` write the installed SDK performs inside `ontrack`; the SDK itself did not run.

Measured result: `audioContextState` `running`, element connected, `currentTime` advanced `0.65` seconds, inbound RTP `2994` bytes, waveform energy `21480`, remote track `live`, element not paused. Disconnect removed the element, cleared `srcObject`, and closed the sender.

Setting the `autoplay` property made `getAttribute("autoplay")` return `""` in this Chrome. That string is falsy, so the SDK’s `attachMediaStream` would still set the attribute. Playback here came from `play()`, and the clock advanced anyway.

Installed SDK `2.27.10` emits `callUpdate` from `setState`, not from `ontrack`. `ontrack` stores `remoteStream` and assigns `srcObject` when `remoteElement` resolves. A track can arrive after the last state notification. The adapter already listens for `loadedmetadata` and `canplay` for that case. This local run did not reproduce a stuck silent element once a real remote track existed.

## What remains unknown

Whether the deployed browser received a remote track, whether `play()` was blocked on the phone, and whether the Telnyx leg carried RTP during `b1ce14fe`. The local loopback cannot answer those. No physical handset was used.

A later deploy can record only booleans: element mounted, `srcObject` present, `play()` resolved or `NotAllowedError`, and inbound RTP bytes greater than zero. No numbers, tokens, or call audio. That diagnostic is not in this change.

## Verification

```text
npx vitest run tests/telnyx-ringback.test.tsx tests/local-webrtc-audio.test.ts tests/telnyx-browser.test.ts tests/telnyx-remote-audio.test.tsx tests/browser-dialer.test.ts tests/dialer-stuck-recovery.test.ts tests/sequential-session.test.ts tests/browser-dialer-ui.test.tsx tests/individual-call-start.test.tsx
npx eslint src/components/dialer/telnyx-sdk-adapter.ts src/components/dialer/browser-dialer.ts src/components/dialer/browser-call-controls.tsx tests/telnyx-ringback.test.tsx tests/local-webrtc-audio.test.ts tests/local-webrtc-audio.entry.ts
npx tsc --noEmit --incremental false
```

Those tests passed. ESLint and `tsc` exited 0.

## Parent verification and release

Independently filtered provider webhook payloads by exact stored parent/child control IDs: chronology above confirmed. Provider collection query filter was ignored; unrelated rows were excluded locally and total_pages=1 checked. No bridged event for this exact attempt. Earlier attempts did bridge; do not conflate them.

Worker timed out after writing report. Parent inspected source, added handled ringback resume/close rejections with generation-safe cleanup. Corrected harness to put actual files in profile TMPDIR; Chromium UNIX socket path requires a short home symlink pointing there, removed in finally. First rerun failed on long socket path, subsequent isolated real-browser test and complete suite passed.

Full suite922/922 across71 files, lint/typecheck/build passed. Deployed and independently inspected canonical alias READY dpl_5C2cHkVttoZARE8t9wuvaXxjjAXV, https://crm-g70br9env-b-kellys-projects.vercel.app.

IMPORTANT: headless harness sets autoplay-policy=no-user-gesture-required. It proves actual local generated media reception/playback after permission, NOT phone autoplay, Telnyx transport or physical speaker output. Ringback/UI is the only newly confirmed product gap fixed. End-to-end audio remains unresolved pending controlled handset evidence. No calls placed. User was asked whether screen said Recipient connected versus calling; no response yet.
