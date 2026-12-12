# App-switch remote audio repair (same call, no redial)

Session: 54477471-a2a1-4961-944b-1642111a1ce1 (also holds the earlier stale-call repair).

## Boundary reproduced (not a proven Android cause)
Production evidence from the parent: call 1 stayed connected about 5m47s with `remoteAudio=playing`, there was no `interrupt` action, and both legs ended with `normal_clearing`. Existing diagnostics do not observe visibility changes, element pause events or mic track events, so the Android cause is **not proven** here.

What the source shows:
- Installed `@telnyx/webrtc` 2.27.10 `attachMediaStream` only sets autoplay, playsinline and `srcObject`. It never calls `play()`.
- The SDK's only `visibilitychange` handler re-stamps a recovery marker when the page is hidden. Nothing in the SDK resumes a paused remote element.
- In `telnyx-sdk-adapter.ts`, `playbackAttempted` latched to true after the first `play()`. The adapter listened only to `loadedmetadata`/`canplay` and never to `pause`/`playing`. A later pause therefore left `remoteAudio` reporting `playing` with no resume.
- `BrowserDialer.pageVisible()` only did a status read.

RED, through the real adapter, `BrowserDialer` and `bindDialerPageLifecycle`, before the fix: 4 of 7 tests failed in `tests/app-switch-audio.test.tsx`:
- `expected 'playing' not to be 'playing'`: the paused live element was still reported as playing.
- The element stayed paused after a pause while the page was visible.
- A denied resume was not reported as blocked.
- No resume was attempted at all.

## Fix
- `telnyx-sdk-adapter.ts`: listens to `pause` and `playing` on the same per-call element.
  - On pause during an `active` call, `remoteAudio` becomes `blocked` (accurate), then one guarded `play()` runs on the same element and stream.
  - Only one `play()` is in flight at a time. There are at most 3 automatic tries between foreground or user events, triggered only by events, never by timers.
  - A late promise is ignored once the element is released.
  - Listeners are removed before release, so the adapter's own cleanup pause does not trigger a resume.
  - Calls in `held`, `recovering`, `hangup` or `destroy` are never resumed. A transition back to `active` gets one try.
  - New `resumeRemoteAudio()` resets the bound and makes one try. `enableRemoteAudio()` (the user tap) also resets it and ignores a stale element.
- `browser-dialer.ts`: optional `VoiceCall.resumeRemoteAudio`. `pageVisible()` calls it for the current call, then keeps the existing status read.
  - It never reconnects, redials, disconnects or touches the lease.
  - Mute is the microphone track (`muteAudio`) and is never changed.
- No changes to `page-lifecycle.ts` or the diagnostics allowlist. Hidden still preserves the call, and offline/pagehide behavior is unchanged.
- The existing `remote-audio` diagnostic trigger now records real playing→blocked→playing transitions in production.
- No MediaSession API, silent audio loop or permission bypass was added.

## Evidence (commands, exit codes)
- `npx vitest run tests/app-switch-audio.test.tsx`: RED 4 failed / 3 passed before the fix, GREEN 7/7 after.
- Focused regressions: `npx vitest run` over app-switch, telnyx-remote-audio, background-call-manual, background-call-sequential, call-wake-lock, telnyx-browser, telnyx-ringback, telnyx-sdk-hangup-boundary, browser-dialer(+hook, +ui), dialer-stuck-recovery, stale-call-*, sequential-session, sequential-dialer-ui, individual-call-telnyx-hang, live-hangup-*. Result: 20 files, 268 tests passed, exit 0.
- `npm run typecheck`: exit 0.
- `npx eslint --max-warnings 0` on the changed source and test files: exit 0.
- Full suite and `next build`: see the final section.

## Remaining gap / blockers
- jsdom has no media pipeline. The tests model only the element contract (`paused`, `play()`, pause/playing events). This is **not** handset acceptance.
- Physical Android acceptance (Chrome → Telegram → Chrome during a live call, both directions audible) is still required.
- If Android stops the remote audio without pausing the element, this fix will not catch it. That includes suspended RTP, track `mute`, audio focus taken by Telegram, and the OS muting the microphone. Diagnosing those needs new instrumentation (track mute/unmute, visibility), which is not added here.
- Microphone capture in the background is controlled by the OS and browser and is not addressed.
