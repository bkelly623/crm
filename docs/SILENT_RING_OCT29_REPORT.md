# Silent ringing — Oct 29 report

Session `7ff70778-9022-43b5-8c8d-d63a12283db5`. Local source only: no deployment, Git writes, DB, env, billing, provider/API calls, live calls or credential reads. This repair is proven in real desktop Chrome and jsdom. It is not proven on the user's phone.

## What the user hears, by source

- **Local progress tone.** This is a 440 + 480 Hz WebAudio tone in `BrowserDialer.beginRingback`, 2 s on and 4 s off. It is the only audible "ringing" before the prospect answers.
- **Provider ringing and early media.** The server dials the prospect with `link_to` + `bridge_on_answer: true` (`src/lib/telnyx/commands.ts`). The prospect leg's ringback, announcements and early media are therefore **not** bridged to the browser before answer. The parked browser leg can still carry its own media through the remote `<audio>` element. Nothing in the tone path stops or mutes that element.
- **Connected conversation.** This starts only when the server child status is `in-progress`. That status stops the tone, and the remote `<audio>` element carries the call.

## Reproduced cause (RED → GREEN)

Chrome's default autoplay policy blocks an `AudioContext` from starting in a document with no user activation. In that case `resume()` does **not** reject. Its promise stays pending.

`beginRingback` set `localTone: true` before resuming and only set `localToneBlocked` inside `resume().then(...)`. Under a pending resume, that branch never ran. The context stayed `suspended` with zero output, but the UI said "Local calling tone" and never showed **Enable calling tone**. The existing Android test missed this because its fixture rejects `resume()`, which real Chrome does not do.

Real Chrome (`linux-152.0.7977.75`, headless, default autoplay policy, no override flag), before the fix:

```
noActivationContextState: "suspended", noActivationEnergy: 0,
noActivationLocalTone: true, noActivationLocalToneBlocked: false
```

After the fix: `localTone: false` and `localToneBlocked: true`. One trusted CDP mouse click on Enable calling tone resumes the same context (`running`, analyser energy about 4400). It does not redial.

### Fix (`src/components/dialer/browser-dialer.ts`, `beginRingback` only)

- The initial `localTone` is `context.state === "running"`, not an unconditional `true`.
- A one-time decision runs when `resume()` settles, or after 1 s through `deps.schedule`, whichever comes first.
  - If the context is running, the tone is shown as playing.
  - Otherwise `localToneBlocked` is set (which shows Enable calling tone), `audioState` is noted, and an `audio-state` diagnostic is published.
- The 1 s timer is cancelled by the tone's `stop()`, which runs on answer, terminal status, hangup, failure, interrupt, wrap-up and dispose. It is also guarded by ringback ownership, so a stale timer cannot alter a later call or show a prompt after hangup.
- `statechange` handling, cadence, stop conditions, early media, the remote-audio path, hidden-call and hidden auto-next behavior are unchanged.

## Commands

```
# RED (before fix) and GREEN (after fix)
TMPDIR=/tmp npx vitest run tests/silent-ring-browser.test.ts
#   RED: "expected true to be false" at noActivationLocalTone
#   GREEN: 1 passed (~19 s)
npx vitest run tests/silent-ring.test.tsx
#   RED: 2 failed (manual and sequential: "Local calling tone" shown while suspended);
#        1 passed (pending-at-hangup guard)
#   GREEN: 3 passed

# Regression
npx vitest run tests/silent-ring.test.tsx tests/telnyx-ringback.test.tsx tests/oct22-dialer-repro.test.tsx   # 16 passed
TMPDIR=/tmp npm test                       # 106 files, 1169 passed (includes both Chrome harnesses)
npx tsc --noEmit --incremental false       # exit 0
npx eslint . --max-warnings 0              # exit 0
```

## Hypotheses tested and not reproduced as silence

These were measured in real Chrome in `tests/silent-ring-browser.test.ts`:

- **Later call without a fresh tap (sequential reuse).** After one real tap, a call started more than 5 s later (when transient activation has expired) gets a new context that is `running`, with energy above zero.
- **Microphone capture, remote WebRTC playback and SDK `active` while ringing.** The tone context stays `running` with continuing energy. Early or remote media does not stop the tone.
- **Provider-ended browser leg (for example a rejected dispatch, where the server hangs up the parked parent).** The tone context closes, and neither the tone nor the prompt is shown. No ringing is simulated after a provider rejection or finish.
- **Stale ringback ownership.** All async tone callbacks check `this.ringback === ringback`. A pending-at-hangup tone never turns into a blocked prompt (jsdom guard test).
- **Stricter `--autoplay-policy=user-gesture-required` (one-off run, reverted).** WebAudio still ran on every call. Only the remote `<audio>` `play()` was blocked (`NotAllowedError`), and that case is already covered by Enable call audio.

## Risks and limits

- **The UI cannot make audio play without a tap.** In a document with no user activation, the fix replaces a false "tone playing" claim with an Enable calling tone prompt. Manual Call and Start session are clicks, so desktop Chrome has sticky activation in those flows. How often the user's phone reaches the no-activation state is unknown.
- **The tone label can be briefly absent.** For up to 1 s after start, the label shows neither "tone playing" nor "blocked" while resume settles.
- **Not verified:** Android audio routing (earpiece versus speaker, communication mode), OS audio focus, physical speaker output, Telnyx transport, and the D17 account-disabled event. D17 is a separate failure and does not explain all silence. Headless analyser energy is not phone output.
- **For live attribution after deploy:** check `/api/dialer/diagnostics` for `trigger=audio-state` with `audioState=suspended` around a reported silent ring.

## Changed files

- `src/components/dialer/browser-dialer.ts`
- `tests/silent-ring.test.tsx` (new)
- `tests/silent-ring-browser.test.ts` (new)
- `tests/silent-ring-browser.entry.ts` (new)
- `docs/SILENT_RING_OCT29_REPORT.md` (new)
