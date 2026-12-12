# Live Hang up / Skip refresh-required — reproduction report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`. Bounded local investigation only. No production source edits, external calls, credentials, deployments, installs or git writes. Parent deployment under review: `dpl_5pP52hkw3oZf3Xyo3nTFhv2Aah8G`.

## Outcome

Using the real panel, controller and session (the `setup(true)` wiring with multi-lead HTTP mocks), I reproduced the reported behavior with one failed status request during a long answered or voicemail call. After that one failure, the same intent reads back healthy. When the user then presses Hang up or Skip & next, the server returns authoritative proof that both legs are terminal and the hold is released. The controller reaches server-settled wrap-up and tears down local call controls, but the next lead is never dialed. The user sees "Session paused. Resolve the call/audio error; restarting requires your action." and has to refresh or restart manually.

This is a **reproduced mechanism, not a proven live root cause.** The production diagnostics can't tell this path apart from the other candidates below (see "Telemetry missing").

## Changed files (all new)

- `tests/live-hangup-repro.test.tsx`: panel-level RED tests, guards and a control.
- `tests/telnyx-sdk-hangup-boundary.test.ts`: drives the real `Call` class from the installed `@telnyx/webrtc` 2.27.10 (its actual `hangup`, `setState`, BYE handling in `handleMessage`, and `_finalize`) through `adaptTelnyxClient` and `BrowserDialer`.
- `docs/LIVE_HANGUP_REPRO_REPORT.md`: this report.

## Executed tests (exact results)

`npx vitest run tests/live-hangup-repro.test.tsx`: **5 failed | 8 passed (13)**

| Test | Result | First failing assertion |
|---|---|---|
| RED answered conversation, Hang up, HTTP 500 | FAIL | `Session paused` alert present; dialed `['lead-1']`, expected `['lead-1','lead-2']` |
| RED answered conversation, Skip & next, network reject | FAIL | same |
| RED voicemail, Hang up, network reject | FAIL | same |
| RED voicemail, Skip & next, HTTP 500 | FAIL | same |
| RED failed read after explicit Hang up must keep that Hang up's provenance | FAIL | "Call failed or was canceled" shown; no next lead |
| GUARD unrecovered transport failure (500 / reject) never auto-dials | pass ×2 | |
| GUARD status read for a different intent is not recovered proof | pass | |
| GUARD recovered read showing failed parent / unexplained canceled parent | pass ×2 | |
| GUARD Pause / End session after recovery keeps precedence | pass ×2 | |
| CONTROL same long call with no failed read, Hang up, proof, next lead | pass | |

In every RED case, these soft assertions passed: the controller reached server-settled wrap-up ("Call settled…"), Hang up was unmounted, `call.disconnect` ran once, and exactly one `/hangup` POST was sent. Nothing auto-dialed before proof. The only failure is session continuation.

`npx vitest run tests/telnyx-sdk-hangup-boundary.test.ts`: **7 passed (7)**. These are characterizations of the SDK boundary.

Full `npx vitest run`: everything else passes. `tests/dialer-workflow.test.tsx` had 1 failure under full-suite load (the run includes a 140s WebRTC test), but passed 3/3 when rerun alone. I treated that as a pre-existing flake. No existing tests were changed.

## Mechanism (file:line, current tree)

1. `browser-dialer.ts:353`: any failure in `check()`, including an HTTP 500, a network reject or the 12s timeout (`:75`), calls `uncertain()`.
2. `browser-dialer.ts:306`: `uncertain()` sets an error and also calls `dropHangup()`, which erases the explicit-Hang-up provenance (`:247-250`). After that, a parent `canceled` caused by this browser's own Hang up is classified as a failure (`:325-327`). This is the fifth RED test.
3. `browser-dialer.ts:71`: any patch carrying an error forces `autoAdvanceSafe: false`. Only `start()` (`:256`) sets it back to true. A later successful same-intent read clears the error (`:332`) but cannot clear this flag, so it stays false for the rest of the call.
4. `sequential-session.ts:104-105`: any `voice.error` stops the session (`active: false`), which revokes the user's opt-in. `:69` also requires `autoAdvanceSafe` before advancing.
5. `dialer-panel.tsx:300` hides the session alert while the error is "Call state uncertain". After recovery, that error clears and only "Session paused…" remains. `browser-call-controls.tsx:33` then shows "Complete wrap-up" because the session is no longer active, so a manual restart (or refresh) is needed.

Long calls are more exposed. A live phase polls every 15s (`:386-392`), and each poll can fail. The tone watch swallows its own failures (`:212`), but the main poll does not.

## Installed SDK hangup implementation (bundle, not d.ts)

These points come from `node_modules/@telnyx/webrtc/lib/bundle.mjs` (`Call.hangup`, `handleMessage` BYE case, `setState`, `_finalize`). The behavior was confirmed by running the real class in jsdom.

- **No guard for an already-ended call.** `hangup()` always sets cause and calls `setState(Hangup)`, which dispatches the notification synchronously, before its first `await`. With `execute` (the default for app calls), it then races the BYE `_execute` against a 5s timer and catches and logs BYE errors. After that it calls `peer.close()`, then `setState(Destroy)`, which dispatches and then runs `_finalize()`.
- `_finalize()` stops stats, closes the peer, stops **local and remote tracks**, detaches elements, deletes `session.calls[id]` and calls `trackCallReportUpload`.
- **Server-first BYE** (`handleMessage` BYE case) calls `hangup(params, false)`. That path is fully synchronous: hangup, then destroy, then finalize, with no BYE sent and media released immediately. The adapter emits `disconnect` once and `BrowserDialer` drops `this.call`. A later Hang up or Skip never touches the SDK; it only POSTs `/hangup` and reconciles (test confirmed).
- **Local media cleanup guarantees (tested):**
  - BYE acknowledged, rejected, or never answered: `hangup()` resolves (the never-answered case at the 5s cap) and media is finalized. Because that is before `BrowserDialer`'s 8s timer (`:430`), no "Hang up did not finish" appears.
  - `_finalize` throws (e.g. report upload): `hangup()` rejects **after** media was released. The dialer still shows "Hang up did not finish" and stays unsafe even after server proof. In this case a rejected SDK hangup is not evidence that media is still live.
  - Any `telnyx.notification` subscriber throws during the synchronous `hangup` dispatch: `hangup()` rejects **before** finalize. The mic track stays live, the peer is not closed, no BYE is sent, `hasCall` stays true and the error is shown. **There is no SDK-level local media cleanup guarantee on this path.** The adapter does remove the remote `<audio>` element before calling the SDK (`telnyx-sdk-adapter.ts:128-135`), but local tracks depend entirely on the SDK's `_finalize`.
- Characterization (needs DB evidence): if a server-first BYE arrives and the user presses Hang up afterwards, and the server stores parent `canceled`, the call is classified as a failure because no provenance was recorded (`telnyx-sdk-hangup-boundary.test.ts`). `mapHangupCause` (`commands.ts:8-23`) maps unknown causes to `failed`.

## Why the existing diagnostics can't attribute the cause

- `browser-dialer.ts:59,215-217`: the diagnostic object is merged and never reset per call. `sdkState` is only ever written as `"active"` (`:273`), never hangup or destroy. So "sdkState active" in later posts says nothing about the SDK's current state.
- `toneStop` sticks until the next `endRingback(reason)`. Other publishers (audio statechange `:170-172`, media-active `:273`, poll budget `:382-384`) resend stale values, and payloads carry no trigger, sequence number or timestamp. So "terminal" alone is not proof.
- If a "terminal" post was directly triggered by a press-driven apply, it means that read was proven and not a failure (`:332` would label a failure "failure"). Alternating "hangup" then "terminal" on repeated presses matches the wrap-up behavior after the session was already stopped (`:454-457` reconcile path). It also matches other causes. This weakens, but does not rule out, the "parent stored as failed or canceled" hypothesis for those intents.

## Ranked hypotheses (falsifiable)

1. **A transient error during a long call revokes session opt-in for good** (reproduced). Sources include a failed poll, SDK `error`/`reconnecting`, Telnyx `recovering`, and device `error`. *Falsified if* telemetry shows `session.active && armed && autoAdvanceSafe` at the terminal apply.
2. **SDK hangup or destroy not delivered, so `this.call` is retained** (`hasCall` true and Hang up still visible). One concrete trigger is a throwing subscriber. *Needs* adapter state-sequence telemetry and `hasCall` at each press.
3. **Parent stored as `canceled`/`failed` for server-first teardown** (unmapped `hangup_cause`). *Needs* DB `parent_status`, `child_status`, `finished_at` and webhook `hangup_cause` for intents `2aea60f1…`, `ede19d58…` and `2c6d2221…` (parent to obtain).
4. **Session `working` or `lock` stuck in queue/save** (`dialer-panel.tsx:141`). *Needs* session `working` and `stopReason` telemetry.

## Architecture proposal (not implemented)

Split today's single `error` latch into three separate concerns:

1. **Call uncertainty (safety, per intent).** Categories: `transient-read` (failure count and time since), `mismatch`, `transport-lost` (SDK `error`/`reconnecting`/`recovering`, device error), `provider-failure` (failed or unexplained canceled leg), and `local-hangup-failed`.
   - Only `transient-read` can be cleared, and only by a successful, non-regressed read of the **same intent** within a bound.
   - The other categories stay sticky for that intent, as the existing tests require.
   - Explicit-hangup provenance is invalidated only by a generation change, never by a read failure.
2. **Display error (UI only).** Derived from (1) plus the last request outcome. It is never used as a safety input; today `set({error})` at `:71` also acts as the safety latch.
3. **Session opt-in (user intent).** Revoked only by Pause, End session, visibility or offline changes, selection changes, or limits. Call uncertainty **suspends** auto-advance for that intent instead of revoking opt-in. Auto-next requires all of: proven both-terminal and released, no sticky uncertainty for the intent, a cleared transient, and the session still active and armed. Pause and End keep precedence.

## Telemetry missing to establish the live cause

- **Client, per publish:** trigger/event name, sequence number, `performance.now()`, generation, `phase`, `hasCall`, an error *code* (an enum, not text), `autoAdvanceSafe`, `terminalProof`, hangup mark state, the session's `active`/`armed`/`working`/last `stopReason`, and the last `check()` outcome (ok / HTTP status / network / timeout / mismatch) with a failure count. Reset the diagnostic per call.
- **Adapter:** ordered SDK states it observed with timestamps, whether `disconnect`/`error` were emitted, and the `hangup()` promise outcome with duration.
- **Server:** `/hangup` outcome (absent/held/requested/settled) per intent, parent and child `hangup_cause`, `finished_at`, and lease release time.

## Blockers

- The live root cause can't be confirmed without DB rows and the client telemetry above. The parent will obtain the DB evidence.
- File deletion was blocked, so the temporary SDK probe was renamed into the final boundary test file. No stray files remain.
