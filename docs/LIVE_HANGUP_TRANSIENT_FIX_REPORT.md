# Live Hang up: transient status-read fix and diagnostics

Session: `2238cd1a-a87b-4541-b351-eda540f283ea` (continues `docs/LIVE_HANGUP_REPRO_REPORT.md`). Local only. No external API calls, credentials, deploys, git writes, installs or billing. The one outbound request was the anonymous Google Fonts fetch that `next build` makes for `next/font/google`, as in earlier releases.

**Scope.** This fixes the reproduced path only: one recoverable status-read failure permanently revoked session opt-in and dropped explicit Hang up provenance. **It does not establish the live user's root cause.** Hypotheses 2–4 in the repro report remain open, pending DB/provider evidence (owned by the parent) and the new diagnostics.

## Behavior change

- A plain status **read** (`GET /api/dialer/intents/:id`) that fails with a network error, the existing 12s timeout, or HTTP ≥500 now sets a new snapshot flag, `readUncertain: true`.
  - It sets **no** `error`, so `autoAdvanceSafe` and the session's opt-in are untouched.
  - The ringback, the explicit Hang up mark and the 8s local hang-up timer are all left in place.
  - Advancement is held until the flag clears (`sequential-session.ts`: `observe` returns early and `run(advance)` refuses).
  - The user sees a `role="status"` notice in `browser-call-controls.tsx`. Pause, End session, visibility and offline still dominate.
- `readUncertain` clears only when a later read is all of the following, and the clear happens in the same `set()` as the applied status:
  - successful;
  - parsed by the schema;
  - for the same intent;
  - in the same generation;
  - accepted by `apply`, which now returns `false` for ignored regressions.
- These still go through the old sticky `uncertain()`, and later valid reads never restore `autoAdvanceSafe` or a stopped session (all tested):
  - 4xx responses;
  - malformed or null status for an active call;
  - a mismatched intent;
  - failed `reconcile` (Check server status);
  - recovery reads with no intent yet;
  - SDK `error`/`reconnecting`;
  - cancel/reject;
  - unexplained canceled or failed provider legs;
  - an unfinished local hangup.
- Two hold-forever paths are closed:
  - The ringback tone-watch read can clear the flag under the same rules.
  - When a pending Hang up resolves into wrap-up from a cached proof after a failed read, polling now continues in wrap-up while `readUncertain` is set. It uses the existing 8-poll budget; no new caps, pacing or timeouts were added.
- Local hang-up failure safety and the installed SDK behavior are unchanged.

## Diagnostics

- **Shared schema** in `src/lib/dialer/diagnostic-schema.ts`, used by both the client and `POST /api/dialer/diagnostics`. It allows only bounded enums, booleans and integers. The schema is `.strict()`; the new fields are optional so older pages still validate.
- **New fields:**
  - `trigger`, `seq`, `elapsedMs`;
  - current `phase`, `locked`, `hasCall`, `browserLegActive`;
  - `autoAdvanceSafe`, `terminalProof`, `readUncertain`;
  - `errorCode` (an enum mapped from the known messages);
  - `hangup` (the mark state);
  - `callEvent` (last SDK adapter event);
  - `checkResult` and `readFailures`.
- **Triggers:** `tone-stop` (a tone was actually running), `apply`, `audio-state`, `media-active`, `call-event`, `action`, `hangup-result`, `poll-stop`, `read-failed` (first failure only), `read-recovered`, `uncertain`.
- **Correctness fixes:**
  - The diagnostic object, sequence number and clock reset per call in `start()`.
  - `apply` publishes *after* its state change; previously it reported the pre-apply snapshot.
  - The Hang up press is its own `action` trigger and no longer reuses `toneStop`.
- **Known limitations:**
  - `sdkState` is kept for compatibility but is still only ever `active`; `callEvent` is the reliable field.
  - Session-level `active`/`armed`/`working`/`stopReason` are not yet reported (the controller has no session reference).
  - Volume is unchanged: there is still one post per applied answered/terminal read, about every 15s on a live call.

## Changed files

- **Source:**
  - `src/components/dialer/browser-dialer.ts`
  - `src/components/dialer/sequential-session.ts`
  - `src/components/dialer/browser-call-controls.tsx` (status notice only)
  - `src/app/api/dialer/diagnostics/route.ts` (uses the shared schema)
  - `src/lib/dialer/diagnostic-schema.ts` (new)
- **Tests:**
  - `tests/live-hangup-transient-fix.test.ts` (new, 20 tests).
  - `tests/live-hangup-repro.test.tsx` changed only in fixture and assertion wording; no RED target or guard's no-dial assertion was weakened:
    - The status mock is now per intent (unserved later intents read as ringing), so the next call no longer reads intent-1 as a mismatch.
    - Two soft "reached wrap-up" probes are replaced by a hard assertion that no paused, uncertain or failed message is shown. Those probes are unobservable once auto-next is immediate.
    - The unrecovered-transport guard now accepts the new hold notice as the visible message. Its no-dial assertion is unchanged.
- **Docs:** this file.
- Pre-existing tests are unmodified. All other cumulative dirty work is preserved.

## Executed checks

| Command | Result |
|---|---|
| `npx vitest run tests/live-hangup-transient-fix.test.ts tests/live-hangup-repro.test.tsx tests/telnyx-sdk-hangup-boundary.test.ts` | 40 passed (40). All 5 former REDs are green. |
| `npm run typecheck` | exit 0 |
| `npm run lint` (`--max-warnings 0`) | exit 0 |
| `npx vitest run` (full) | 83 files, 1030 tests passed |
| `npm run build` (prisma generate + next build) | exit 0, 36/36 static pages |

## Remaining issues and risks

- The live root cause is not established. SDK-delivery, provider-leg, and stuck queue/save hypotheses remain.
- A transient read that never recovers during a *live* phase holds indefinitely with a status notice; live polling has no budget, by design (no caps). Pause and End remain available. In non-live phases, the existing 8-poll budget pauses the session as before.
- A failed Check server status is still sticky by choice, because reconcile is a POST with provider side effects.
- The SDK-boundary hazard is unchanged: a throwing notification subscriber can reject `hangup()` before media finalize.
- Diagnostics need a deploy before they help attribute anything; the parent owns that decision.
