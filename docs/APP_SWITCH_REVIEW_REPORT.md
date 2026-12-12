# App-switch mic patch: parent review fixes

Session: 54477471-a2a1-4961-944b-1642111a1ce1. Local source and tests only. Not deployed. No provider, DB, credential or dependency changes.

## Races fixed (`src/components/dialer/telnyx-sdk-adapter.ts`)

1. **Device destroy left listeners live.** Each tracked call now registers its teardown in a client-scoped `owned` set. That teardown sets `closed`, unbinds mic listeners, removes the loadedmetadata/canplay/pause/playing listeners, and detaches the notification handler. `adaptTelnyxClient.destroy()` runs every owned teardown before releasing elements, so a pause fired during release cannot trigger a resume. The provider hangup is still issued once, by `disconnect()`, and is not doubled. Cleanup removes itself from `owned`, so it is idempotent.
2. **SDK `setAudioInDevice` overwrote a newer mute.** The SDK captures `_desiredAudioMuted` before `await getUserMedia` and writes it back afterwards. The wrapper tracks `userMuted` and a `muteSeq` counter. If `muteSeq` changes while recovery is pending, the wrapper reapplies `muteAudio()`/`unmuteAudio()` from the latest user intent after the SDK resolves.
3. **Late recovery after hangup or dispose.** If the call is `closed` when `setAudioInDevice` resolves, the wrapper stops this call's newly acquired local audio tracks: those on `call.localStream`/`options.localStream` that differ from the track seen at recovery start. Another call's streams are never touched.
4. **`bindMic` at initial setup.** It is called when the call is first tracked, so `mute`/`unmute`/`ended` on the starting track are observed without waiting for a notification.

## Regression evidence (`tests/app-switch-review-races.test.tsx`, 8 tests)
- RED before the fix: 7 failed and 1 passed (the passing one is the control: with no mute change during recovery, the SDK result is left unchanged). Failures: destroy triggered `play()`, mute/unmute was overwritten after pending recovery (both cases), the fresh track was not stopped after hangup or destroy, a replacement call was affected, and the initial `bindMic` was missing.
- GREEN after the fix: 8/8 passed. The neighbouring `app-switch-mic` (5) and `app-switch-audio` (8) tests also pass.

## Verification (exit codes preserved)
| Command | Result |
|---|---|
| `npx vitest run tests/app-switch-review-races.test.tsx tests/app-switch-mic.test.tsx tests/app-switch-audio.test.tsx` | 21 passed, exit 0 |
| `npx vitest run` (full) | 113 files, 1224 tests passed, exit 0 |
| `npm run typecheck` | exit 0 |
| `npx eslint --max-warnings 0` (changed dialer/schema/test files) | exit 0 |
| `npx next build` | exit 0 |

## Report correction
`docs/APP_SWITCH_MIC_REPORT.md` overstated what the telemetry can show. `micTrack: live` cannot distinguish working audio from silenced audio, and the telemetry does not prove an OS cause. Only `ended`/`muted` are real browser signals. The report now says this.

## Remaining gaps
- These are jsdom/fake-SDK tests. They do **not** establish Android mic continuity across an app switch, and handset acceptance is still required.
- Detecting silence on a live track would need audio level measurement, which was not added.
- The native or cellular bridge remains only a proposal (see the mic report).
