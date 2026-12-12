# Integrated dialer workflow release

Production deployment verified READY: dpl_7cRcFBCxahm9Ypq6co291g3NSEd9.
Immutable URL: https://crm-madxg7akz-b-kellys-projects.vercel.app
Canonical aliases read back: https://crm-sepia-xi.vercel.app and https://crm-b-kellys-projects.vercel.app.
Prior deployment: dpl_44pTuGF1hVeafFMAyCcik6PYbejs (rollback reference; additive tables are backward compatible and must not be dropped casually).

Parent independently executed full default suite 74 files / 942 tests passed; lint, typecheck, 3 real local PostgreSQL list-pass tests and production build passed. Mobile Chrome fixture includes in-call name save/readback and dirty-navigation Stay. Synthetic SDK/network are not PSTN or real Android acceptance. Real DB tests verify durable resume, skip, canonical-phone dedup, concurrency and explicit restart; not authenticated browser reload.

Installed reviewed additive list_passes/list_pass_visits draft in production fzjsgerhohsfxwsqkjdu using one bounded transaction plus explicit PUBLIC revoke. Readback verified both tables RLS enabled, anon/authenticated effective SELECT/INSERT/UPDATE/DELETE false, 5 indexes and 11 constraints. Private submission journal and exact SQL/catalog evidence: dirtyharry/workspace/list-pass-migration/. No existing table policies changed. No pass progress or real calls manufactured.

Deployed changes: inline contact-name save/readback without teardown, dirty navigation choice, Skip, server-persisted named-list progress, explicit exhaustion/restart, pass binding and race protection. Separate manual route retained.

Production smoke: login200, anonymous next-lead401, token401, GET POST-only list-passes405. Canonical /dashboard/dialer redirects unauthenticated browser to /login. Browser vault list has zero saved logins. Thus authenticated production workflow and actual page refresh remain BLOCKED by browser login; no password guessed, Auth bypass, user impersonation, or prospect calls. Physical two-way call acceptance not newly verified. Status: DEPLOYED, not fully end-to-end accepted.

Tests log: dirtyharry/cache/scratch/workflow-release-tests.log. Deployment log: dirtyharry/cache/scratch/workflow-release-deploy.log. Worker report describes predeployment state; this release document supersedes its unapplied-schema/deployment statements only, not its acceptance limitations.
