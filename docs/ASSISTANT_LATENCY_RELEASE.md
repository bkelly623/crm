# CRM chat latency correction

Root cause from exact production turn723c7342-a556-4c82-bdd0-43dec48f7b7c and same-profile SQLite session20261119_180427_55a551: model performed repeated file/skill/repository/schema/provider/carrier discovery before producing a long answer. Queue-to-final duration190.605121 seconds. Worker only persisted message.complete, hiding intermediate assistant text. Earlier speculative AT&T CRM note was incorrectly treated as unresolved despite explicit later T-Mobile correction.

Changes:
- Worker supplies compact verified call-brief.md plus Brendan's live-call response requirements on each new message, preserving the actual request and current conversation. Short script first; no redundant audits for known facts. Execution-time identity, permission, pricing and duplicate-action checks remain required. Same model/profile, no downgrade.
- Corrected handoff and historical Patrick summary with the later T-Mobile confirmation and exact ready resources; no CRM historical note overwritten.
- Exact-session message.delta and nonduplicated message.interim are persisted while a turn runs. Reasoning/tool payloads excluded. Final result replaces the one partial assistant row; final publication waits for pending progress writes. Running-job ownership queries restrict role=user so assistant previews cannot trigger orphan detection.
- Worker restarted only after idle-state check; post-stop check confirmed no raced active claim. Stored CRM conversation retained. Messaging gateway untouched.

Verification:
- Four Node transport/context/progress tests pass; two real local PostgreSQL integration tests pass including partial reply before completion, final replacement, approval retry, Stop, RLS and orphan hold. Full typecheck/scoped lint pass; production build passes.
- Canonical production alias independently resolves READY dpl_9skdv6WuNKkD8nU1kMo74xPWPGcB / https://crm-krdm1x2l6-b-kellys-projects.vercel.app.
- Live queued replay of the original onboarding-script request, explicitly labelled installation latency verification and forbidding calls/purchases/routing changes: job2d235c20-ce49-4870-9e0e-7e34156acc89. Actual partial rows observed at158,612,1537 characters while running, then one completed reply. First persisted text13.843625 seconds; final21.765082 seconds. Existing browser polls at3 seconds, so these are backend availability times, not measured phone paint times. Exact same-profile transcript confirms zero tool calls in this known-facts retest.
- Final reply confirms T-Mobile, existing number and greeting, short call script, exact forwarding codes, proposed text, and honestly identifies remaining SMS/notification/playback gaps. No new prospect actions performed. Final worker state connected=true, blocked=false.
- This is one measured request, not a universal latency guarantee. Calls/captures/purchases can take longer; progress visibility does not make those complete instantly. No physical-phone audio claim.

Private evidence: dirtyharry workspace/crm-assistant/latency-test.json and latency-result.json. No frontend refresh is needed for the new API progress rows; the deployed widget already renders those messages.
