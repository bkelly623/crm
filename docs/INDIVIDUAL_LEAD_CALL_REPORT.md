# Individual lead call report

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`
Date: 2026-10-12

A signed-in user can open Call on a lead row or the lead detail page. That opens the existing Telnyx dialer with that lead only. The page does not place a call until the user picks a caller ID and presses Call. No live call was placed. Physical audio was not tested.

## Root cause

The dialer was a named-list queue. Start session stayed disabled until a list was chosen. Load Lead asked `/api/dialer/next-lead` for the oldest eligible lead in that selection. The leads list and lead detail had no control that passed a lead id into the dialer. There is no separate customer table; the records in Leads are the dialable records.

A read-only production summary, with no names or numbers printed, found one manual lead created in the last three days. It is `active`, `no_contact`, and assigned. It is on zero lists. Its phone is present and is not stored as strict E.164. The stored inbound-forwarding destination is E.164 and matched zero lead rows, so that saved lead phone is not the same value. List membership and the missing Call entrypoint both match the code path. The phone shape can still make that lead ineligible after the entrypoint exists, because call issuance accepts only a `+` number, including spacing, parentheses, and dashes. A number without that form is shown as ineligible and is not dialed.

## What changed

- Leads rows and the lead detail page have a Call link to `/dashboard/dialer?leadId=<that id>`. It is not a `tel:` link.
- The dialer loads `GET /api/dialer/leads/[id]` for that id. The response must be that same id. A late response for a previous id is ignored. Refresh does not call `start`.
- One-off mode disables Start session, Load Lead, Next Lead, and Save & Next, so the queue cannot replace the lead. Named-list sessions still work when the page is opened without `leadId`.
- Ineligible leads stay on screen with a reason: DNC, other status, inactive segment, undialable phone, a recipient attempt in the last 24 hours, or an existing call lease. Wrong-scope leads are 404. Extra query parameters are 400 before the database. The actor scope, caller-ID ownership, daily cap, one-call lease, and recording-off path are unchanged.

## Verification

`npm test`: exit 0, 57 files, 855 tests, started 16:47:24 UTC, 43.18s. Then `npm run lint`, `npm run typecheck`, and `npm run build` each exited 0. Next.js 15.5.27.

Canonical `https://crm-sepia-xi.vercel.app` serves `dpl_EGEDBbJBChVyYjF4VwjPDBLUiqpm`, Ready, production, created 2026-10-12 16:49:39 UTC. Immutable URL: `https://crm-2xvcaqq39-b-kellys-projects.vercel.app`. Alias `https://crm-b-kellys-projects.vercel.app` is on the same deployment.

Anonymous checks after the alias moved:

| Request | Result |
| --- | --- |
| `GET /api/dialer/leads/lead-owned` | 401 `{"error":"Unauthorized"}` |
| `GET /api/dialer/leads/lead-owned?drop=1` | 400 `{"error":"Invalid lead."}` |
| `GET /dashboard/leads` | 307 `/login` |
| `GET /dashboard/dialer?leadId=lead-owned` | 307 `/login` |
| `GET /api/telnyx/token` | 401 `{"error":"Unauthorized"}` |
| `POST /api/telnyx/voice` with unsigned JSON `{}` | 403 `{"error":"Webhook rejected"}` |

401 and the login redirect are unauthenticated denials, not a signed-in success. The webhook 403 means the public key is still present. No CRM password was requested. The synthetic mobile harness was updated to label itself and to serve this route with a fixture lead; a browser pass of that harness was not run.

## User steps

1. Open Leads while signed in.
2. Press Call on the lead row, or open the lead and press Call.
3. The dialer shows that business only and says the page will not place a call or switch leads.
4. Choose the caller ID, then press Call.
5. If the lead is DNC, has a non-dialable phone, or was attempted in the last 24 hours, the page states that and leaves Call disabled. Save the phone as a `+` number on the lead, then open Call again.
6. List sessions are unchanged: open Dialer with no lead id, choose a list and caller ID, then Start session.

## Remaining

The user still has to place one controlled call and confirm two-way audio. This report does not claim that audio works. FCR registration remains unconfirmed.
