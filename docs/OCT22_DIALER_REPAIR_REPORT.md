# Oct 22 dialer performance and repair — report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`. Production under review: `dpl_9CUAfgYwqXEJafheRfiGYNck2y3z`. No env, DB, provider, deploy or Git writes, and no calls. Physical audio was **not** verified. Nothing here fixes silent calls.

## Outcome
- I wrote and ran 8 repro tests against the real `DialerPanel`, `BrowserDialer`, `SequentialSession` and Telnyx adapter (`adaptTelnyxClient`). Only the SDK client, `fetch` and `AudioContext` are fixtures.
- No state-machine defect reproduced. The normal unanswered path, Skip after the SDK already dropped the call, suspended AudioContext on auto-advanced calls, and transient next-lead failure all behave as designed. The unexplained parent cancel stays guarded, as required.
- One real **diagnosability gap** reproduced RED: when `play()` is rejected on an auto-advanced call (Android autoplay boundary), the browser's diagnostics never recorded remote-audio state. Fixed minimally: a bounded `remoteAudio` enum (`idle|playing|blocked`) plus a `remote-audio` trigger published only on change. This makes the next silent call attributable. **It does not fix silence.**

## Corrected evidence (parent-supplied, sanitized; no numbers or client state reproduced)
- 97 intents: 94 dispatches accepted, 2 rejected (known Telnyx 10010 destination-price ceiling, not a cap and not authorization to remove one), 1 expired before dispatch. 806 unique call events; 684 webhooks delivered, 2 failed.
- **A completed child does not prove an answer.** The previous "answered after 20–270 s" inference is withdrawn.
- Normal unanswered timeouts (16 sessions): the child times out, then about 1.5–2 s later the server ends the parked parent with `normal_clearing` (source `unknown`, the server command). The browser sees this as a remote SDK hangup.
- The two canceled intents differ from that pattern; both are **browser-originated CANCELs of an unanswered parent** (Telnyx `originator_cancel`, source caller). There is no answer event on either leg in either session.
  - 21:19 intent: child `timeout` at 21:20:07.284, then parent `originator_cancel` at .712. That is 0.43 s after the child timeout and before the server's usual parent hangup.
  - 22:39 intent: parent `originator_cancel` at 22:40:04.701, about 29.7 s after parent initiation (before the 30 s timeout); child `normal_clearing` 0.28 s later as a consequence.
- Installed `@telnyx/webrtc` 2.27.10 `BaseCall.hangup` sends a CANCEL/BYE (cause `USER_BUSY` before Active), so those cancels came from this app calling `hangup()` on an unanswered call: Hang up or Skip, End session, or `dispose` on page unload/navigation. Neither the server nor the SDK records which, so **no reliable provenance exists**. The guard is left as is: a parent cancel without this browser's own explicit Hang up mark stops the session.

## Repro tests (all through real components)
File: `tests/oct22-dialer-repro.test.tsx`

| # | Scenario | Result |
|---|---|---|
| 1 | Three consecutive unanswered timeouts: child `no-answer`, real-adapter remote SDK hangup/destroy, parent `completed` | Advances exactly once per call (4 `newCall`), no pause |
| 2 | 21:19 order: child timeout, SDK hangup, parent `canceled`, no user action | Stays guarded: session paused, no next call (intended) |
| 3 | SDK already ended the call (call object gone, intent held), then Skip & next | Only Skip & next and End session are offered (Hang up is hidden by design); server hangup POST sent; advances once only after terminal proof |
| 4 | Android: AudioContext created suspended on auto-advanced calls, `resume()` rejected | "Enable calling tone" shown; one live context at a time; each closed; session never paused |
| 5 | Android autoplay: per-call `<audio>` `play()` rejected (NotAllowedError) on the 2nd auto-advanced call | "Enable call audio" shown; one audio element per call; click plays it. **RED** before fix: no diagnostic carried `remoteAudio`. GREEN after |
| 6 | Transient next-lead 503 after a settled call | Stops with the error, no auto-retry, hold kept; Complete wrap-up then Start session dials exactly one call |
| 7 | Hang up while the browser call is still being created (before a call object exists), parent then `canceled` | Device destroyed, server hangup sent, stays guarded as an uncertain dispatch (no auto-retry, intended) |
| 8 | Schema: `remoteAudio` accepts only `idle/playing/blocked`; rejects raw error text, a phone-shaped string and booleans | Pass |

Save failures and pending inline holds (dirty name/email/notes) are already covered through the same components by `tests/sequential-dialer-ui.test.tsx`, `tests/sequential-session.test.ts` ("queue/save failure stops without retry…") and `tests/list-queue-ui.test.tsx`. All of them were rerun below.

### RED → GREEN
- RED (before the source change): `npx vitest run tests/oct22-dialer-repro.test.tsx -t autoplay` failed with `AssertionError: expected false to be true` at the `remoteAudio === "blocked" && trigger === "remote-audio"` diagnostic assertion. The UI part of the test (the Enable call audio button) already passed.
- GREEN: same command, 1 passed. Full file: 8 passed.

## Change (minimal)
- `src/lib/dialer/diagnostic-schema.ts`: adds the `remote-audio` trigger and the optional `remoteAudio: z.enum(["idle","playing","blocked"])`. It's optional, so older loaded pages still validate. The schema is still `.strict()`.
- `src/components/dialer/browser-dialer.ts`: `publishDiagnostic` includes `remoteAudio`. The new `setRemoteAudio` publishes `remote-audio` only when the value changes, for both the adapter event and `enableRemoteAudio`.
- Not changed: the 30 s unanswered timeout, pacing (none), daily caps (none), the manual route, cancel and ownership guards, uncertain-dispatch handling, and local ringback/remote media separation.

## Executed commands and results
```
npx vitest run tests/oct22-dialer-repro.test.tsx                      # 8 passed
npx vitest run tests/oct22-dialer-repro.test.tsx tests/sequential-dialer-ui.test.tsx \
  tests/browser-dialer.test.ts tests/sequential-session.test.ts tests/telnyx-remote-audio.test.tsx \
  tests/telnyx-ringback.test.tsx tests/telnyx-sdk-hangup-boundary.test.ts tests/live-hangup-repro.test.tsx \
  tests/live-hangup-transient-fix.test.ts tests/telnyx-browser.test.ts tests/dialer-stuck-recovery.test.ts \
  tests/dialer-workflow.test.tsx                                       # 12 files, 220 passed
npx vitest run tests/telnyx-owner-hangup.test.ts                       # 4 passed (diagnostics route)
npx tsc --noEmit -p .                                                  # exit 0
npm run lint                                                           # eslint . --max-warnings 0, clean
```
## What remains unexplained / blockers
- Which user action or page event produced the two browser CANCELs cannot be determined from the server or SDK data. The guard stays, and those two stops (followed by roughly 59 and 51 minute pauses) remain consistent with intended behavior if the cause was a reload, navigation or a second tab.
- Silent ringing: not reproduced as a code defect. The adapter's single `play()` attempt with a manual "Enable call audio" recovery is now attributable via `remoteAudio` diagnostics on the next live calls. A real-device Android check is still needed.
- Parent gates: the full suite and build, deploy, then an authorized live verification. After deploy, query `/api/dialer/diagnostics` records for `trigger=remote-audio` around any reported silent call.

## Changed files (this pass)
- `tests/oct22-dialer-repro.test.tsx` (new)
- `src/lib/dialer/diagnostic-schema.ts`
- `src/components/dialer/browser-dialer.ts`
- `docs/OCT22_DIALER_REPAIR_REPORT.md`
