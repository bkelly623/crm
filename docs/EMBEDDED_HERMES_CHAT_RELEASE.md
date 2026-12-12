# Embedded Hermes CRM chat — release

## Live
- Production alias https://crm-sepia-xi.vercel.app independently resolves to READY deployment dpl_6tgLUQHvyvdfaJ2PZdZUwzF23EEu (immutable https://crm-k7jfk0kfr-b-kellys-projects.vercel.app).
- Dashboard-layout sibling widget enabled only for verified owner d5a4b2ae-60d1-486b-a6d7-faddadece184 / bkel733@gmail.com / admin. No voice-controller, audio API, dialer lifecycle or provider routing changes.
- Browser messages persist in an owner-scoped queue. Separate persistent dirtyharry CRM conversation, explicitly accepted by Brendan; not automatic mirroring of Telegram history.
- Outbound-only VM worker uses supported installed TUI JSON-RPC and existing profile/model/tools. No gateway restart, exposed VM listener, new paid service or provider purchase. Service crm-hermes-chat.service is enabled, active, and user lingering is enabled. Final readback: connected=true, blocked=false, no running job.
- Private context/config/journals: dirtyharry workspace/crm-assistant, outside Git. Worker secret is a sensitive production Vercel variable, not a browser credential.

## Behavior
- Preparation trigger: “We're onboarding [business]” retrieves existing details and supplies missing questions/read-aloud script/proposed text/intake. No preparation-trigger call or purchase.
- “Proceed” after exact identity, greeting permission and number-purchase authorization triggers capture/reuse, number acquisition/reuse, greeting/recording routing, readback and carrier-specific forwarding instructions. Existing Patrick resources and journals referenced; do not buy another number.
- Approval cards allow once or deny only. Clarification cards return explicit answers. Credential/setup requests unsupported in CRM fail closed rather than collecting secrets in chat.
- Stable message IDs prevent duplicate enqueue. A single worker/turn owns execution. Uncertain orphaned execution is held, not automatically replayed. Final-result uploads are idempotent. Approval retry compares JSON structurally, not JSONB key order.
- Exact Stop/Stop now/Cancel messages set a durable interrupt flag, cancel queued work and are forwarded on the next worker heartbeat to session.interrupt. This is not instantaneous carrier cancellation or reversal of completed actions.

## Verified
- Real isolated PostgreSQL rehearsal: authenticated owner restrictions, cross-origin denial, unknown-field rejection, worker authentication, duplicate/conflicting message IDs, one-time claim, completion retry, approval/repeated-answer handling, durable Stop, RLS permission denial for anon/authenticated roles, competing-worker denial and orphan hold.
- Full ordinary suite: 116 files / 1233 tests passed. Separate PostgreSQL integration: 2 tests passed. Native RPC transport: 2 tests passed. Full typecheck and scoped lint passed. Vercel production build passed.
- Additive production migration applied transactionally only to the two new assistant tables; source/database identity checked against exact project and owner. Independent readback verified both tables have RLS and no anon/authenticated SELECT access. Before/readback artifacts saved privately.
- Production unauthenticated message GET and worker POST both return401.
- Real production queue → running VM worker → dirtyharry agent → read_file and skill_view tools → completed response → database readback succeeded. Test message bafcee51-963b-4226-9c76-f53cde02b1de; reply09017912-4932-4e92-a563-2e2f6baf9101. Agent correctly stated both onboarding triggers and Patrick's existing destination. Exact same-profile SQLite session20261119_180427_55a551 independently shows read_file(AGENTS.md) and skill_view(247roi-communications-review), not a mocked reply.
- Browser UI fixture at390×844: real component opens, submits, displays reply and minimizes; document width390 with no horizontal overflow. Explicitly synthetic call fixture, no real call. Component regression confirms no call-sibling remount or microphone request.

## Acceptance limits
- Authenticated production browser interaction remains unverified: test browser redirects to login and vault has no saved login. No authentication bypass added. Real queue integration used a clearly labelled installation-check message inserted through authorized management access, not a claim that browser login was exercised.
- No physical Android call-plus-chat audio test performed. Keeping CRM foreground avoids the rejected Telegram app-switch path; this release is not a background-microphone fix.
- No prospect call, number purchase, customer SMS, checkout send or forwarding activation was performed for verification. Existing Patrick forwarding/SMS/notifications gaps remain separate from chat readiness.
- Refresh the CRM only when not on an active browser call to load the new widget. No Git push was performed; production was deployed directly while preserving cumulative dirty work.
