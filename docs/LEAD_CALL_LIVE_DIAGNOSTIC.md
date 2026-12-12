# Parent read-only production evidence
Checked 2026-10-13 UTC during user's still-not-working report.
Canonical crm-sepia-xi.vercel.app currently resolves to READY dpl_GTc7retoKuXg8SLWRt3MQC7CNfdo / crm-g3keyubwp-b-kellys-projects.vercel.app, created October 12 21:18:29 UTC. This matches INDIVIDUAL_CALL_FIX_REPORT; not an older deployment alias.
Existing cached Vercel CLI 63.1.0 at /home/precision_focused_solutions/.npm/_npx/cf16195db335a816/node_modules/vercel/dist/index.js used after npx --no-install could not resolve an installed package.
Read logs --environment production --since 2h --limit 100 --json. Recent observed lead-call sequence:
1791852279081 GET /api/dialer/intents 200
1791852279084 GET /api/dialer/leads/[lead] 200
1791852286496 GET /api/dialer/numbers 200
1791852293328 GET /api/telnyx/token 200
No POST /api/dialer/intents and no Telnyx webhook in returned window. Supports blockage before reservation (browser preparation/continuation), not provider destination failure. Limited log window is not proof about all attempts. No call was placed, no credential values read, no production writes.
