# End session → save notes → restart without refresh

Session: f1f75da4-7194-46c3-b962-8047b4169ea5. Single writer. No credentials, provider calls, deployment, env, DB or git mutations.

## Root cause
Two independent gates kept Start session disabled after End session, depending on when End was pressed. Neither was a stale generation, `ready` or `hasCall` value. `notesSaving` was not stuck either.

1. **End during the active call.** `endSession()` stops the session, then hangs up. The server settles the call, and `BrowserDialer` reaches a locked `wrapup` phase with terminal proof. In sequential mode, the only code that releases a settled wrap-up is the session's auto-advance (`SequentialSession.run(true)` / `sessionNext`). End deliberately stops that path, so the controller stays `locked`. Start session is gated on `voice.locked`, and `SequentialSession.start()` also returns early while the dialer is locked. The only way out was the separate "Complete wrap-up" button, which the active-session UI otherwise hides from the user's workflow. Reloading cleared it because `recover()` finds no held intent.
2. **Notes open (any timing).** `held` includes `editing`, so clean, saved notes still disabled Start until the user closed the notes. The saved-notes message told them to close notes "unless you used Pause or End", which left no way forward after End.

## Repair (minimal)
- `dialer-panel.tsx`: Start uses its own `startHeld` gate. It permits two states:
  - A settled wrap-up, but only after an explicit stop (`paused` set by Pause, End or the hidden-page pause) **and** with `phase === "wrapup"`, `terminalProof`, `!readUncertain` and `!hasCall`.
  - Open notes, but only when they are settled (no unsaved note, no follow-up draft, no save in flight).

  On an explicit Start, `startNamedSession()` validates everything first. It then calls the controller's existing `wrapUp()`, which re-checks the server release, and closes the clean notes. Only then does it run the unchanged start path. That path re-presents the bound lead, which the session has already attempted, so `next(true)` saves any edited disposition and loads the next lead. Error-stopped sessions keep the existing manual Complete wrap-up step.
- `inline-lead-work.tsx`: adds an optional `onSettled` callback, using the same condition that enables Close. Updates the saved-notes message.
- `sequential-session.ts`, `browser-dialer.ts`, `use-browser-dialer.ts` and `browser-call-controls.tsx` are unchanged. That leaves the ringback pending-resume fix, hidden-call behavior, hidden auto-next pause, the manual vs sequential split, and the record and disposition controls untouched.

## Tests (real `DialerPanel` + `BrowserDialer` + `SequentialSession`, deterministic mock transport and fake timers)
`tests/end-session-restart.test.tsx`:
- End during wrap-up with notes open: save never dials; Start dials `lead-2` exactly once (intents `["lead-1","lead-2"]`), with no duplicate after 20s and notes persisted.
- End during the active call with notes open: same assertions. Auto-next is cancelled after settlement.
- End, save, close notes, Start: same assertions.
- Unsaved draft after End: Start stays held, a click dispatches nothing, and the draft is kept. Save, then Start dials `lead-2` once.
- Ended call still unresolved (server still connected): Start stays held and a click never dispatches.

RED (before repair): 3 of 4 initial cases failed at `Start session` disabled. The unresolved-call guard passed. GREEN: 5/5.

Commands:
- `npx vitest run tests/end-session-restart.test.tsx`
- `npx vitest run` over 19 focused dialer suites (sequential-dialer-ui, dialer-workflow, inline-lead-work, background-call-*, live-hangup-*, oct22-dialer-repro, browser-dialer(-ui), queue-review-integration, caller-id-selector, mobile-usability, sequential-session, call-recording-*, call-notes-timeout, dialer-stuck-recovery): 257/257 passed.
- `npx tsc --noEmit -p .`: exit 0. `npx eslint` on the changed files: exit 0.

## Remaining limits
- Mocked transport only. Not verified on a live phone or provider. The parent still needs to run the full suite and build, and then deploy.
- The unsaved-draft case was added after the repair. Its final restart assertion is the same one that failed RED.
- Dirty name or email drafts still stop the session with an error on Start, as before.
