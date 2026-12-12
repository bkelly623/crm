# Individual call fix

Session `d06b988b-e083-4e45-9ff6-5278c5224e29`. Production `https://crm-sepia-xi.vercel.app` is deployment `dpl_GTc7retoKuXg8SLWRt3MQC7CNfdo` (Ready). Immutable URL `https://crm-g3keyubwp-b-kellys-projects.vercel.app`. No live call was placed. Audio is not proven.

## Root cause

The lead Call control was only a link to `/dashboard/dialer?leadId=`. Opening that page loaded the lead and stopped. The dialer Call button stayed disabled until two separate steps had already succeeded: Prepare browser calling, and Load numbers plus a manual caller choice. A disabled button does not show an error, and `BrowserDialer.start` returns immediately when the microphone device is not ready or no caller id is selected. That matches a tap that changes the page and then does nothing.

It was not a microphone failure. The microphone was never requested.

## What changed

The lead row and lead page Call button stores only that lead id in `sessionStorage` (`crm.placeLead`) and opens the dialer. The dialer consumes the flag once, so a refresh does not dial. That first tap prepares the microphone if needed, uses the server-chosen caller, posts one intent, and connects. If the page is opened without that flag, the visible `Call [lead]` button does the same sequence and does not dial on its own.

Caller choice is computed on the server from owned voice numbers only. Order: the prior caller actually used for that lead and user when it is still owned, then a number whose area code matches the lead's saved location or market text, then the lowest E.164 number as a stable default. Pennsylvania and Washington are recognized from the owned numbers (610 and 206 among the mapped area codes). The lead's own phone area code is not used as its location. The chosen number is shown, with Change caller number. An explicit change is remembered only as that number's id for that lead (`crm.callerOverride.<leadId>`), and only if that id is still in the owned inventory. The client never sends a phone number or an arbitrary caller string as authorization. Issuance still checks ownership, DNC, cooldown, caps, and the lease.

List dialing still uses Load numbers and the manual caller selector. Recording stays off. Twilio remains the provider when `VOICE_PROVIDER` is not exactly `telnyx`.

A phone that does not start with `+` and a country code is blocked in an alert: it must start with + and the country code. No production lead was edited.

## How to call one lead

1. On the leads list or the lead page, tap **Call**.
2. Allow the microphone if the browser asks.
3. The page shows **Calling from** the selected number. Use **Change caller number** only when you want the other owned number.
4. That same tap connects. **Hang up** is available while it is connecting.
5. Refreshing the page does not call again. Tap **Call** on that same lead to try again.
6. A red reason means the call did not start. Do not tap a different lead and expect this one to dial.

## Verification

RED: `tests/individual-call-start.test.tsx` failed because no `Call [lead]` control existed; the page still required a preselected caller and a separate prepare step.

GREEN after the change, then the full sequential run:

- `npm test`: 59 files, 869 tests, passed (started 21:14:47 UTC, 46.43s).
- `npm run lint`: exit 0.
- `npm run typecheck`: exit 0.
- `npm run build`: exit 0 (Next.js 15.5.27).

Mounted tests cover one connect, the lead-click one-shot, refresh with zero additional posts, caller change, rejected microphone, no inventory, authorization failure, provider failure, a mismatched lead id, and an existing lease. `tests/caller-choice.test.ts` covers prior, locality, default, an unowned prior id, and Washington, D.C. not matching Washington state.

Synthetic mobile harness at 390×844, Playwright Chromium, scenario `individual`. Tapping Call on the synthetic lead navigated to that lead, requested the mocked microphone, posted one intent, and showed Hang up with the keypad. `syntheticSession.posts` was 1. Reload left posts at 0 and showed Call again, with the text that opening or refreshing does not place a call. Screenshots: `docs/mobile-evidence/individual-call-connected.png` and `docs/mobile-evidence/individual-call-refresh.png`. The banner says SYNTHETIC. This is not a Telnyx audio call.

`vercel inspect crm-sepia-xi.vercel.app` returned `dpl_GTc7retoKuXg8SLWRt3MQC7CNfdo`, target production, status Ready, aliases `https://crm-sepia-xi.vercel.app` and `https://crm-b-kellys-projects.vercel.app`. Anonymous probes, redirects not followed: `GET /api/dialer/leads/lead-owned` 401, the same path with `?drop=1` 400, both dashboard pages 307 `/login`, `GET /api/telnyx/token` 401, unsigned `POST /api/telnyx/voice` 403. A short `vercel logs` read returned no matching lines. No environment values were decrypted.

## Remaining acceptance

Someone has to place the call from the signed-in phone and confirm both sides can hear each other. This session did not place that call. If the lead's stored phone does not start with `+` and the country code, the page shows that reason and does not dial; the stored number was not changed.
