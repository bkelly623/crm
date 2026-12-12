# Sequential audio startup regression

User confirmed actual calling now works but sequential does not. Latest read-only intent9cf054f0-cc78-42c2-991a-0fe611952854 both terminal, lease absent. Not a server settlement hold.

Found deterministic browser-only regression: SequentialSession arms before BrowserDialer.start. start invoked beginRingback before publishing autoAdvanceSafe=true. beginRingback uses real AudioContext and publishes localTone=true, synchronously notifying sequential observer while old safety flag=false. Observer stops the session, but already-entered start still places the first call. Existing sequential tests had no AudioContext, so never executed notification.

RED: actual mounted DialerPanel/controller/coordinator with AudioContext fixture immediately showed Session paused after Start. GREEN minimal production fix publishes new-call safety state BEFORE calling beginRingback. Same test executes three distinct leads via automatic polls after canceled-parent Hang up then End prevents fourth.

Added real headless Chrome verification alongside existing generated WebRTC media test: production BrowserDialer/SequentialSession with actual AudioContext, real timers and polling, synthetic provider/HTTP outcomes reaches3 calls and stops. Browser harness autoplay explicitly permitted; this is not PSTN or phone acceptance. UI fixture and browser both tested, not isolated tone unit alone.

Full suite/lint/typecheck/build passed. Independent alias inspect READY dpl_44pTuGF1hVeafFMAyCcik6PYbejs, https://crm-lznbbk6fs-b-kellys-projects.vercel.app, canonical https://crm-sepia-xi.vercel.app. No provider changes, no prospect calls, separate manual/sequential paths preserved. Physical-phone multi-call acceptance still unverified.
