# Long-call recovery

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Local source only. Not deployed. No live calls. The 30-second provider dial timeout in `pstnDialBody` was not changed.

## Proven cause

`BrowserDialer.poll()` counted every status check, including checks while the call was dialing, ringing, or connected. After 8 checks (about 75 seconds: 1s, 2s, 4s, 8s, then 15s) it set `pollingPaused`. `SequentialSession.observe()` then stopped the session for good. `hangUp()` called `poll()` again without clearing that counter, so a voicemail longer than that window never observed post-hangup settlement. Refresh created a new page and a new poll loop. Server rows can still finish from webhooks with no lease left; that does not show the browser handled the tap.

A rendered sequential session, real fake timers stepped for 130 seconds, and the Telnyx adapter were red before this change: both Hang up and Skip & next left the session paused. After the change they stay on the connected call, then dial the next lead once when both legs are completed and released.

## What this does not prove

- The production taps on `dpl_9rbgAtrceh5mJKJzDgZFHChRxPX3` were not captured in the browser. Finished server intents do not prove those taps ran.
- Ring-once-then-silence on a physical phone is not reproduced. The headless Chrome run measures generated audio energy in a desktop browser. It is not an Android speaker test.
- The server hangup command is not itself terminal proof. The lease stays until the existing two-leg webhook path releases it. A hung browser `hangup()` still does not auto-dial the next lead.

## Polling

Healthy `dialing`, `ringing`, and `connected` phases keep a 15-second cadence and do not spend the failure budget. `reconciling` and other non-live holds still stop after 8 checks. Explicit Hang up or Skip clears that budget, cancels the old timer, and polls settlement again. There is no new call-duration limit.

## Server hangup

`POST /api/dialer/intents/:id/hangup` is owner-scoped. It loads the signed-in user's stored parent and child control ids and calls the existing `hangupLeg` helper (already-ended `90018` stays success). The body is ignored, so the browser cannot supply a control id. Missing auth is 401, the wrong role or a cross-site `Origin` is 403, a bad id is 400, and another user's intent is 404. Success does not delete the lease or set `finished_at`. The browser calls this when Hang up or Skip is explicit, including when the local SDK call is missing, returns no promise, rejects, or never settles.

## Diagnostics

`POST /api/dialer/diagnostics` accepts only an intent id, generation, tone-stop reason, AudioContext state name, SDK state name, Hang up/Skip, and poll-stop reason. Extra fields, including a phone number, are rejected and not logged. The server writes one `dialer_diagnostic` log line. The calling tone cadence is scheduled on `AudioContext.currentTime` when the browser exposes gain automation, so a suspended audio clock pauses the tone with the context instead of a drifting page timer. The tone still stops on answer, terminal status, hangup, or failure.

## Verification

Filled in after the local suite.
