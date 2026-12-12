# Post-refresh ring and sequence

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`
Status: local source only. Not deployed. The five finished intents had no browser telemetry, so this does not name which mechanism each live call hit.

## Proven and fixed

1. A stale ringing read could overwrite a released call while the next lead was still loading. `wrapUp` then no-op'd because the phase was no longer wrap-up, and the sequence sat locked until End, wrap-up, and Start. `apply` now ignores an older child or parent rank, and it ignores a non-terminal read after terminal proof for that same intent. A newer terminal status still applies.
2. The tone stopped for every child status other than `ringing`. `queued` and `initiated` are before answer. Telnyx `legStatus` stores `call.initiated` as `ringing`, so the webhook does not write those two values today. The browser now keeps the tone until the child is `in-progress` or a terminal status (`completed`, `busy`, `failed`, `no-answer`, `canceled`).
3. SDK `held` closed the tone. Held is the browser leg, including a park hold, not proof the recipient answered. It no longer stops the tone. Hangup, failure, dispose, and the child statuses above still do.
4. After the audio context was `running`, a later `suspended` state left the tone marked as playing, so Enable calling tone stayed hidden. `statechange` now shows that control. It does not redial, and a running context is not proof the speaker is audible. The headless Chrome harness suspended the real context, recovered it, and measured at least three analyser bursts on the 2s-on / 4s-off cadence before the next call opened its own context.

## Reviewed and left in place

`pstnDialBody` still sends `timeout_secs: 30`. Bowman's child `no-answer` / `timeout` matches that existing dial argument. This task does not replace it or add another limit.

The daily attempt cap stays removed. No replacement number.

One-call leases, exact callback identity, two-leg proof, the manual route, DNC, owned caller identity, once-per-pass exclusion, notes, name, and Skip are unchanged. Background, offline, and device failure still stop automatic continuation. There is no auto-retry of an uncertain call.

## Verification

| Command | Result |
| --- | --- |
| `npx vitest run tests/telnyx-ringback.test.tsx tests/sequential-dialer-ui.test.tsx` | exit 0, 61 passed, after the red runs below |
| `npm test` (`TMPDIR=/tmp`) | exit 0, 75 files, 953 passed |
| `npx eslint . --max-warnings 0` | exit 0 |
| `npx tsc --noEmit --incremental false --tsBuildInfoFile /tmp/crm-tsc.tsbuildinfo` | exit 0 |
| `npm run build` | exit 0 |
| `npx vitest run tests/local-webrtc-audio.test.ts` | exit 0, 1 passed, 18523ms. Headless Chrome, not a handset |

Red before the fix: stale ringing left "Recipient ringing" and did not dial the next lead; `queued` set `localTone` false; `held` closed the tone; a post-start `suspend()` left `localTone` true. The first full suite failed only the harness (`Suspended calling tone did not recover`) because the resume snapshot was read too early. The retry waits for `statechange` and passed.

The panel path covers not_found (`failed`), deliberate Hang up (`canceled` parent, `completed` child), remote `completed`, and a stale ringing read during the next-lead wait. The harness ran three sequential calls on real `AudioContext`s.

## Answered Hang up and Skip

Checked on the rendered panel, controller, and session after child `in-progress` and browser `media-active`, then both legs `completed`.

- Hang up and Skip & next each issue the next intent exactly once. A stale ringing reconcile and a stale connected read during the pending next-lead request do not rewind the call or dial twice. No End, wrap-up, or Start click.
- An open name editor with an unchanged draft does not block that Hang up advance. Skip stays enabled.
- A dirty name holds the advance and shows “Save or cancel the name before the next lead.” Skip stays disabled. Save and Cancel were clearing the draft only on the next render, so the resume still saw the name as dirty and stopped. Both now clear the dirty flag before resuming. Each then dials the next lead once.

`npx vitest run tests/sequential-dialer-ui.test.tsx tests/dialer-workflow.test.tsx` — exit 0, 2 files, 64 passed. The answered Hang up and Skip cases passed before the name-editor change. The dirty-name cases failed first (`connect` stayed at 1 after Save and Cancel) and passed after it. Provider `timeout_secs: 30` and the removed daily cap are unchanged. Parent runs the full suite. Not deployed.

## Remaining unknowns

- The refreshed deployment's five intents were all finished with no leases and no HTTP errors. Nothing in that sample records SDK state, audio-context state, or which status read the browser applied.
- Headless analyser energy is not a phone speaker. A suspended phone can still be silent until Enable calling tone is tapped.
- The tone can overlap the beginning of an answer until the status watch sees `in-progress`.
- Hiding the page or going offline still pauses the session and does not dial the next lead.
