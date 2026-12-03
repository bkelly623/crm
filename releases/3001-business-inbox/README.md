# 3001 business inbox — deployed release overlay

Production: https://crm-sepia-xi.vercel.app/dashboard/inbox
Verified deployment: dpl_9hxUQMgdnKjemb7Yf2aGKPmB7MZg (READY).

The shared CRM checkout contains extensive pre-existing uncommitted production work. This release therefore versions only the changed, verified files as an overlay instead of committing or reverting unrelated work. `overlay/` paths are relative to the CRM root. They are already synchronized to `/home/precision_focused_solutions/crm`; existing file hashes were checked before copying. `live-manifest.json` records the exact preceding production source; `crm-live-verification.json` records the deployed feature's source-hash verification.

- Admin-only Business · 3001 inbox, separate from other numbers.
- Twilio inbound/outbound history, delivery state, pagination, visible-page refresh, new-message composer and explicit confirmation.
- Server-fixed sender +16103003001. Dedicated encrypted production provider environment settings.
- Durable idempotency ledger with RLS and no client grants; additive SQL already applied and read back.
- 33 offline API/UI/store tests passed; typecheck and production build passed.
- Real GET-only application-helper readback found SM29b2f7ad95c09a33080d0c6b6028e973 delivered to Jay; real Twilio pagination exercised. No further SMS was sent.
- Manual sending was tested with mocked provider POSTs, not a real customer send.
- Authenticated browser session was unavailable (no saved CRM login). Do not claim a signed-in production browser walkthrough occurred.

Website automation is separately paused by default through SMS_AUTOMATION_ENABLED (unset/false); inbound Twilio webhook and voice routing preserved. Do not enable automation or send customer messages without explicit permission. Separate Pat service remains unchanged.

Parent fixed two worker defects before deployment: real Twilio PageToken is PASM + message hex ID, and Prisma cannot deserialize pg_advisory_xact_lock's void result (select a supported integer instead).
