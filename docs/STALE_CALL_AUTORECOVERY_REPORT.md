# Stale call auto-recovery (partial, superseded in priority by app-switch audio)

Session: 54477471-a2a1-4961-944b-1642111a1ce1.

## Root cause (from source; live attribution not verified here)
1. On mount, `recover()` made only plain `GET /api/dialer/intents` reads. A leftover leased, non-live intent (`issued`/`uncertain`) put the controller in `reconciling`. After 8 plain polls it paused for good. Only the manual `Check server status` (POST reconcile) could settle it.
2. Plain reads and `GET /api/dialer/leads/[id]` never expired an `issued` intent past `expires_at` with no parent. The lead route kept returning `reserved`, and `SingleLeadCall` never re-read it.
3. POST reconcile returned `held` forever for a bound intent whose hangup webhook was lost. It also never released a lease left behind on a finished or expired intent.

I can't tell from here which of these the JB Towing screen actually hit. The parent must check production DB and provider evidence.

## Changes
- `browser-dialer.ts`:
  - `recover()` runs one quiet proof-based reconcile for a held non-live intent with no local call.
  - The poll budget gets one more quiet reconcile before it pauses.
  - A quiet failure keeps the lease and does not set the sticky uncertain error.
  - New `recoveryHeld` snapshot flag.
  - Recovered intents never set `autoAdvanceSafe`.
- `browser-call-controls.tsx`: explicit `End previous call` button, shown only when `recoveryHeld`, outside a session. It uses the existing owner-scoped `hangUp()` flow (server hangup of stored legs, then reconcile).
- `single-lead-call.tsx`: re-reads the lead quietly once per controller settle when it was `reserved`. Notes and the lead stay mounted. Updated stale copy.
- `lib/telnyx/call-lifecycle.ts`:
  - `settleProvenTelnyxLeases`: DB-proven expiry of unbound issued intents, using the same rule as issuance, plus release of leases on finished or expired intents.
  - `reconcileTelnyxCallIntent` settles bound intents only from a provider `is_alive=false` record of the stored legs. If one leg is proven ended, the other gets the same hangup the webhook issues.
  - Unknown status and uncertain no-child dispatch stay held.
- `lib/telnyx/commands.ts`: `telnyxLegState` (retrieve-call-status read; only a matching `is_alive=false` counts as ended).
- `lib/telnyx/intent-status.ts` and `api/dialer/leads/[id]/route.ts`: run the DB-proven sweep before reporting a lease.

## Evidence
- RED before the fix: `npx vitest run tests/stale-call-autorecovery.test.tsx` failed 4 of 6. `Call` stayed disabled, no automatic reconcile was sent, and there was no end path.
- GREEN after: 6/6. Also `tests/stale-call-server-recovery.test.ts` 12/12 and `tests/stale-call-controller.test.ts` 5/5.
- `tests/browser-dialer.test.ts`: the poll-timer bound went from 8 to 9 to account for the single extra reconcile.

## Limits / blockers
- Proven-ended legs with no hangup cause are recorded as `completed` (browser leg, or a recipient that had answered) or `failed` (unknown outcome, the existing unknown-cause convention).
- Recording settlement after a reconcile is left to the existing recordings sweep.
- A no-child dispatch in `claimed`/`uncertain`, or a provider record that has expired (about 10 minutes after hangup), stays held and needs operator evidence.
- Twilio paths are unchanged.
- No local-DB integration test was run for the new SQL. It is covered by mock-level tests only.
