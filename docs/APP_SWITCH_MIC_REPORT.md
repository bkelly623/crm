# App-switch outgoing microphone: findings, change and limits

Session: 54477471-a2a1-4961-944b-1642111a1ce1 (same session as the stale-call and remote-playback work).

## User evidence (from docs/APP_SWITCH_LATEST_REPRO.md)
On Pat's Towing call, switching CRM → Telegram immediately stopped the recipient hearing the user. Returning to CRM restored outgoing speech. This is loss of **outgoing capture**, not incoming playback. The remote-element pause repair (APP_SWITCH_AUDIO_REPORT.md) does **not** address it and is not presented as a mic fix.

## What the code and SDK actually do (verified in this repo)
- **CRM code does not stop or mute the mic on hide.**
  - `page-lifecycle.ts` only calls `pageHidden()`, which tears down only an unfinished, unlocked preparation.
  - `offline`/`pagehide` interrupt local state, but a Telegram switch fires `visibilitychange`, not `pagehide`. Call 1 production logs also showed no interrupt action.
- **Recording does not touch local capture.** `call-recording-control.tsx` only POSTs `/api/dialer/intents/{id}/recording`, a server-side Telnyx recording command. It has no getUserMedia, MediaRecorder or track access.
- **The prepare-time probe is not the call's mic.** `voice-sdk-adapter.ts` `microphone()` requests a permission probe stream and stops its tracks. The call's mic is a separate getUserMedia stream that the SDK opens in `newCall`.
- **Installed `@telnyx/webrtc` 2.27.10 (bundle inspected):**
  - `muteAudio()` sets `track.enabled = false` on `options.localStream`. It does not stop the track.
  - The local track mute/unmute/ended listeners exist only inside its debug stats reporter. **It never re-acquires an ended track.**
  - The only public re-acquire path is `setAudioInDevice(deviceId, muted = desiredMute)` (getUserMedia + `RTCRtpSender.replaceTrack`), which keeps the SDK's mute state.
  - Its only `visibilitychange` handler re-stamps a reconnect marker when hidden.
- **Production telemetry could not observe any of this.** The diagnostic schema had no visibility or local-track fields.

## Android restriction (stated, not verified here)
Recalled from Android platform documentation; web search was declined in this session, so this is not re-verified. Since Android 9, apps in the background cannot access the microphone, and capture is delivered as silence unless the app holds an appropriate foreground service. Android 11+ also requires a microphone-type foreground service started while the app is in the foreground.

Whether a given Chrome build keeps background web capture alive is decided by the browser and OS, not by page JavaScript. The user's symptom matches OS/browser silencing of a **live** track: it stops instantly on the switch and restores instantly on return. That is not an application teardown. **This is not proven on the handset.** The telemetry below cannot prove the OS cause either; see the correction under Remaining gap.

## Implemented (browser side, bounded)
1. **Telemetry.** `diagnostic-schema.ts` adds optional `visibility` (`visible`/`hidden`), `micTrack` (`none`/`live`/`muted`/`ended`), and triggers `visibility` and `mic-track`. Payloads contain only enum values, never device IDs or numbers.
   - `BrowserDialer` publishes a `visibility` diagnostic when the page hides or shows during a held call.
   - It publishes a `mic-track` diagnostic when the local capture track mutes, unmutes or ends. Every payload carries both fields.
2. **Ended-track recovery.** If the browser actually **ends** the capture track (`readyState=ended`), foregrounding calls the SDK's own `setAudioInDevice(<that track's deviceId>)` once on the same call.
   - It runs only for an `active` call, one in-flight attempt at a time, one try per foreground event, never while hidden.
   - The mute argument is omitted so the SDK keeps the user's mute. `unmuteAudio` is never called.
   - Nothing is redialed, released or torn down.
3. **Live but muted/silenced tracks are deliberately left alone.** A page cannot override OS capture policy. No silent audio loop or keepalive was added.

## Evidence (commands, exit codes)
- RED before the change: `npx vitest run tests/app-switch-mic.test.tsx` failed 4 of 5 (no visibility or mic diagnostics, no re-acquire of an ended track). The 5th test (no re-acquire for held, ended or disposed calls) passed both before and after.
- GREEN after: 5/5. The test runs through the real `adaptTelnyxClient`, `BrowserDialer` and `bindDialerPageLifecycle`. The track and stream fixtures model only the jsdom-missing track contract.
- Focused regressions: `npx vitest run` over app-switch-mic, app-switch-audio, oct22-dialer-repro, telnyx-remote-audio, background-call-manual/sequential, call-wake-lock, telnyx-browser, telnyx-ringback, telnyx-sdk-hangup-boundary, browser-dialer(+hook, +ui), dialer-stuck-recovery, stale-call-*, sequential-session, sequential-dialer-ui, individual-call-telnyx-hang, live-hangup-*, call-recording-ui, call-recording-sequential-ui. Result: 24 files, 291 tests passed, exit 0.
- `npm run typecheck`: exit 0. `npx eslint --max-warnings 0` on the changed files: exit 0.
- Full suite after the mic change: `npx vitest run`, 112 files, 1216 tests passed, exit 0. The last `next build` (exit 0) ran before the mic change and was not re-run.

## Remaining gap
- **Not fixed by this change:** if Android or Chrome silences a live capture track in the background (the likely case for this user), outgoing speech will still drop during the Telegram switch. Browser-side code cannot keep background capture alive. Handset acceptance has **not** been performed.
- **Correction (parent review):** `micTrack` reports only browser track state. `ended` and `muted` are real browser signals. **`live` cannot tell working audio from silenced audio**, so a `live` reading during an app switch is not evidence of silencing, and this telemetry cannot prove an OS cause. It needs the parent to deploy and observe. Proving silence would need a level measurement, which is not added.
- Telegram itself taking audio focus or the mic (voice message, call) is outside CRM control.

## Proposal only (not implemented, needs approval and spending authorization)
**Minimum viable continuity: a cellular "call-me-first" bridge.**
- Instead of the WebRTC browser leg, the existing server-side Telnyx Call Control flow dials the rep's own verified cellphone. On answer, it dials the prospect from the CRM Telnyx number and bridges, reusing the current parent/child intent, lease, webhook and recording lifecycle.
- The rep's mic is then the native phone call, which Android keeps alive across app switches. The CRM page becomes a controller only (notes, hang up, recording via server `record_start`).
- Cost and risk: one extra PSTN leg per call; the rep's cell number must be verified and owner-scoped; the parked-browser parent leg would be replaced by a PSTN parent leg (schema and webhook review needed).
- Heavier alternative: a native or TWA wrapper with a microphone-type foreground service.

**Pat's landlines (discussion only, nothing activated).** Each old landline already forwards to a different cell.
- **Upstream business-only routing:** the landline provider forwards unconditionally to a Telnyx number, or the numbers are ported to Telnyx. Telnyx then routes business calls to CRM/cell under one rule set. This is the clean option, but the provider must support it, and preservation of the original caller ID must be confirmed with them.
- **Conditional forwarding on the cells** (busy/no-answer) only handles calls already reaching the cell. Chaining landline → cell → another destination often drops or replaces the original caller ID and depends on two unknown carriers. Do not assume it works; test with the actual carriers before relying on it.
