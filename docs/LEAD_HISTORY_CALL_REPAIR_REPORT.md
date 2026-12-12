# Lead history and call repair

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Local source, tests, and docs only. No deployment. No live call.

## What production logs show

On READY `dpl_GTc7retoKuXg8SLWRt3MQC7CNfdo`, the inspected window (`docs/LEAD_CALL_LIVE_DIAGNOSTIC.md`) recorded GET intents, GET lead, GET numbers, and GET `/api/telnyx/token` all 200. There was no POST `/api/dialer/intents` and no Telnyx webhook. That places the stop after token retrieval and before an intent was issued. It does not prove a Telnyx registration timeout, a microphone failure, or that a later ready-wait change makes a real phone call connect. Actual-phone calling acceptance is still open.

## Review findings fixed this turn

1. Attempt dedupe uses the child identifiers that persistence writes. Twilio `calls.twilio_call_sid` is the child leg (`src/lib/twilio/call-lifecycle.ts` create uses `event.callSid` only when `event.parentCallSid` is set). Telnyx `calls.provider_call_id` is `telnyx_child_call_control_id` (`src/lib/telnyx/call-lifecycle.ts`). Parent ids stay on the intent and do not collapse the row. A parent-only intent is kept with outcome `parent-only`. An unbound `expired` intent is kept with outcome `not-dialed`. An unbound `issued` reservation is still omitted. Tests use distinct parent and child ids.
2. List history query failures set `historyStatus: "unavailable"` and empty attempts. The card says “Call history is unavailable.” Detail intent/provider read failures do the same and do not render a partial timeline as complete.
3. The detail page passes an explicit workspace field object to `LeadWorkspace`. Nested `calls`, `tasks`, and `recordingUrl` are not on that prop. Playback is still not authorized; a stored URL is only the `not-authorized` label.
4. Cards and the detail section say “Recent call history.” A full page of 50 detail rows, or more than 3 card rows, says older attempts are not listed. There is no load-more control, so attempts past those caps are still omitted, now visibly.
5. `src/lib/leads/list-attempts.ts` is no longer a second Twilio-only helper. File deletion was rejected, so the module is an empty export and is not imported.

## Verification

Targeted files, then this command, all exit 0:

```bash
npx vitest run tests/lead-workspace-prop.test.tsx --reporter=verbose
npm test -- --reporter=dot
npm run lint
npm run typecheck
npm run build
```

- Prop test: 1 passed
- Full suite: 64 files, 888 passed
- `eslint . --max-warnings 0` passed
- `tsc --noEmit --incremental false` passed
- `prisma generate && next build` passed (Next.js 15.5.27)

## Parent deployment verification

Parent independently reran the full suite: 64 files / 888 passed, lint/typecheck/build all exit 0. Corrected the detail truncation label to use the actual rendered record count rather than an assumed 50; all 11 detail tests passed afterward. Production build independently passed on Vercel.

Deployed `dpl_HpJYcJorGgqcmo4766b1sFC57njU`, immutable URL `https://crm-ii6r0akr5-b-kellys-projects.vercel.app`. An independent `vercel inspect crm-sepia-xi.vercel.app` returned this exact READY deployment with both canonical aliases. Anonymous readback: login 200, dashboard/leads 307 login redirect, API leads 401, Telnyx token 401. These do not certify signed-in database/UI behavior or phone audio. Browser verification reached login; vault contains no saved login. No auth bypass used, no live call placed, no database or provider settings changed.

Vercel install reported 16 dependency vulnerabilities (5 moderate, 9 high, 2 critical); applicability has not been audited here. No blind dependency upgrades performed.

## Still unresolved

- Production deployment verified by parent; signed-in real-phone call acceptance remains unverified.
- Recording playback is unsupported (`POST /api/twilio/recording` remains unauthorized).
- History older than the latest 3 card rows or latest 50 detail rows is labeled omitted, not paginated.
