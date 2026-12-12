# Telnyx activation report

Session: `d06b988b-e083-4e45-9ff6-5278c5224e29`
Date: 2026-10-12

The Telnyx dialer is configured on the live alias. Schema, production environment, deployment, number assignment, and the outbound profile are in place. No prospect was called. Physical audio was not tested; that acceptance belongs to the user. FCR registration is not confirmed. Secrets stayed in mode-0600 files outside git and were not printed. Twilio resources and the Forward Only connection were not modified.

## What is ready

A dedicated credential connection was created and read back. The existing connection named Forward Only was not modified. The two purchased numbers are assigned to that connection. The outbound profile is enabled with the existing US-only $5/day limits and recording left off. The CRM production deployment contains the Telnyx dialer code and was built with the production Telnyx environment. Issuance on the live alias uses Telnyx.

Code shipped in that deployment, after regression tests:

- Reload recovery with no intent id reads the Telnyx lease when `VOICE_PROVIDER=telnyx` and `TELNYX_SCHEMA_READY=true`. It does not fall through to the Twilio reader.
- A parked browser leg is `call.initiated` with `state=parked` and `X-CRM-Intent-Id`. Official samples put the client destination in `to`. That field is not required to be an invented park SIP, and direction does not classify it as a PSTN callback.
- Inbound PSTN is `direction=incoming`, not parked, an E.164 `to`, and no CRM intent header. The server answers, then transfers to the stored destination when the called number is on the allowlist. `record` is omitted. Number-level forwarding stays off.
- A Dial success is the returned `call_control_id`, `call_leg_id`, and `call_session_id`. `is_alive` may be true or false. The child session is stored from that response and is not required to equal the parent session. Later events must match the stored control id, leg, and session for that leg.
- Browser `newCall` still does not send the lead number or caller number. Its destination is the telephony credential SIP URI `sip:<credential>@sip.telnyx.com`, saved outside git after the credential GET.

## Provider objects

| Object | Id | Verified state |
| --- | --- | --- |
| Number | `3068623236481680451` | `+16109786088`, active, connection `3068739324053817098` (`247ROI CRM dialer`), forwarding off, `call_recording` null. PATCH 200, then GET matched. |
| Number | `3068622494878401550` | `+12066991520`, active, connection `3068739324053817098` (`247ROI CRM dialer`), forwarding off, `call_recording` null. PATCH 200, then GET matched. |
| Outbound profile | `3068650217818555480` | `247ROI CRM outbound`, enabled true, destinations US, daily spend limit $5 enabled, max destination rate 0.05, concurrent channels 2, recording type none. PATCH `{enabled:true}` returned 200. The follow-up GET kept those limits. |
| Untouched connection | `3068528447300044635` | name `Forward Only`, active, webhook empty, parking null, outbound profile null, read again after the profile enable |
| New credential connection | `3068739324053817098` | name `247ROI CRM dialer`, active, parking on, profile id above, webhook API v2, SIP URI calling disabled |
| Telephony credential | `178cb553-7ad1-44d0-a039-793a65a43792` | resource `connection:3068739324053817098`, not expired, SIP username begins `gencred` |

Webhook URL on the new connection: `https://crm-sepia-xi.vercel.app/api/telnyx/voice`.

A token mint returned HTTP 201, a three-part JWT, issuer `telnyx_telephony`, TTL 86400 seconds. The token was not stored or printed. Credential password and SIP password are only in `/home/precision_focused_solutions/.config/crm/telnyx-crm-dialer.json` (mode 0600). The create was journaled first in `/home/precision_focused_solutions/.config/crm/telnyx-activation-journal.json`. The first username `crmdialer01` returned 422 and created nothing. The second username `roi247dialer01` was created once and matched the follow-up GET.

The profile’s two channels cover the browser leg plus the bridged child of one call. The CRM lease still allows one live intent per user. The enable write sent only `enabled: true`.

## Database

A fresh read before the write showed no Telnyx columns and no `telnyx_webhook_events` table. Counts and original-column digests were call_intents 13 / `de59d3eb09e12880a60570d902199a64`, call_intent_leases 0 / `d41d8cd98f00b204e9800998ecf8427e`, calls 13 / `c5a65dcc0de91d03c1034620e9389d79`. That baseline was written at 2026-10-12T16:10:13.865Z to `/home/precision_focused_solutions/.config/crm/telnyx-production-backup.json` and `telnyx-production-catalog.json` (mode 0600). The earlier backup was replaced.

The review SQL gained a 20-second statement timeout, `DROP CONSTRAINT IF EXISTS` before each new constraint, and a `service_role` grant only when that role exists. Local rehearsal of that file rolled back: `tests/local-db/telnyx-schema.integration.ts`, 1 passed, 393ms, started 16:11:02 UTC.

The journal entry was written before the write. Preconditions were read again and still matched. One `POST /v1/projects/fzjsgerhohsfxwsqkjdu/database/query` returned HTTP 201. A separate read-only query then showed the same three counts and the same original-column digests. All 13 intents and 13 calls still have `provider = 'twilio'`. No `account_sid` or `caller_id_sid` is null.

Present after the write: `provider` default `'twilio'` on `call_intents` and `calls`; the Telnyx intent columns; `calls.provider_call_id`; checks `call_intents_provider_check`, `call_intents_twilio_sid_shape`, `call_intents_telnyx_id_shape`, `call_intents_bound_by_provider`, `call_intents_child_by_provider`, `call_intents_telnyx_dispatch_check`, `call_intents_terminal_by_provider`, `calls_provider_check`, `calls_provider_id_shape`; unique indexes `call_intents_telnyx_parent_control_key`, `call_intents_telnyx_child_control_key`, `calls_provider_call_id_key`. `call_intents_child_binding` remains. `account_sid` and `caller_id_sid` are nullable. `telnyx_webhook_events` has RLS on, force RLS off, and ACL `postgres` plus `service_role` only. Intents and leases still have RLS on. Calls still have RLS off. Their ACLs are unchanged.

A later read-only check still shows `call_intents.provider`, `telnyx_webhook_events`, 13 intents, 13 calls, and zero non-Twilio rows.

## Deployment

Canonical alias `https://crm-sepia-xi.vercel.app` serves deployment `dpl_GBx5jmT1yo84a51pSkjxiypMWv8o`, status Ready, target production, created 2026-10-12 16:28:13 UTC. Immutable URL: `https://crm-ifkxcoa64-b-kellys-projects.vercel.app`. `vercel inspect` also lists alias `https://crm-b-kellys-projects.vercel.app`. This was a local source upload, not a git commit, so there is no deployment SHA. Runtime source manifest sha256 `86b24e82302415b3a646e869469f23db9ec0a3ecd3d8dc417af0a8d6ff45a86d` over 31 files. The Vercel build completed and the alias moved to this deployment.

Anonymous checks on the canonical alias after it moved:

| Request | Result |
| --- | --- |
| `GET /api/dialer/numbers` | 401 `{"error":"Unauthorized"}` |
| `GET /api/telnyx/token` | 401 `{"error":"Unauthorized"}` |
| `POST /api/telnyx/voice` with `Content-Type: application/json` and body `{}` | 403 `{"error":"Webhook rejected"}` |

The token route returns 401 only after `VOICE_PROVIDER` is `telnyx`. The previous deployment returned 503 reason `disabled`. The webhook returns 403 only after the public key is present and the signature check fails. The previous deployment returned 503 before that check. 401 is an unauthenticated denial, not a signed-in success. The immutable deployment URL returned 401 `Protected by Vercel Authentication` for the same webhook probe. There is no supported signed-in CRM session in this worker, and no password was requested, so owned inventory was verified with the Telnyx API GET calls above rather than through the CRM UI.

Production environment names, all target `production` only, confirmed with `vercel env ls`:

| Name | Type |
| --- | --- |
| `VOICE_PROVIDER` | encrypted |
| `TELNYX_SCHEMA_READY` | encrypted |
| `TELNYX_CALLING_ENABLED` | encrypted |
| `TELNYX_CALL_PARKING_ENABLED` | encrypted |
| `TELNYX_API_KEY` | sensitive |
| `TELNYX_PUBLIC_KEY` | sensitive |
| `TELNYX_CONNECTION_ID` | encrypted |
| `TELNYX_TELEPHONY_CREDENTIAL_ID` | encrypted |
| `TELNYX_PARK_SIP_URI` | sensitive |
| `TELNYX_WEBHOOK_BASE_URL` | encrypted |
| `TELNYX_ATTEMPT_TIMEZONE` | encrypted |
| `TELNYX_DAILY_ATTEMPT_CAP` | encrypted |
| `TELNYX_INBOUND_FORWARD_ENABLED` | encrypted |
| `TELNYX_INBOUND_FORWARD_TO` | sensitive |
| `TELNYX_INBOUND_NUMBERS` | encrypted |

Existing Twilio variables were still present and were not edited. Non-secret values were supplied as `telnyx`, `true`, connection `3068739324053817098`, credential `178cb553-7ad1-44d0-a039-793a65a43792`, webhook origin `https://crm-sepia-xi.vercel.app`, timezone `America/New_York`, cap `25`, inbound allowlist `+16109786088,+12066991520`, and inbound forwarding enabled. Sensitive values were copied from the mode-0600 files and were not printed. A decrypted read-back was not available.

That source manifest is the tree this deployment uploaded. No git SHA. FCR registration is not confirmed.

## Tests

| Command | Result |
| --- | --- |
| `npm test` | exit 0. 55 files, 838 tests. Started 01:18:27 UTC, 29.96s. |
| `npm run lint` | exit 0 |
| `npm run typecheck` | first run failed on an untyped mock tuple; after that annotation, `npm run typecheck && npm run build` exit 0 at 01:21:26 UTC |
| `npm run build` | exit 0. Next.js 15.5.27 |
| Local schema rehearsal | 1 passed, 393ms, started 16:11:02 UTC, rolled back. This is the timeout and re-runnable constraint revision. |
| Local backup restore rehearsal | counts 13/0/13, snapshot unchanged, rolled back |

## Changed files

Deployed from the working tree, not committed:

- Modified: `next.config.ts`, `package.json`, `package-lock.json`, dialer intent and number routes, dialer page and browser components, `.gitignore` (Vercel CLI added `.env*` so the local OIDC file stays untracked)
- Added: `src/lib/telnyx/*`, `src/lib/voice/*`, `src/app/api/telnyx/*`, `src/components/dialer/telnyx-sdk-adapter.ts`, `tests/telnyx-*.test.ts`, `tests/local-db/telnyx-schema.integration.ts`, `docs/schema-drafts/telnyx-voice-review-only.sql`

Outscraper import reports were not edited. Nothing was committed or pushed.

## Remaining acceptance

- No FCR registration was confirmed. This does not claim spam immunity.
- One telephony credential is one SIP identity. A second user is refused a JWT while a Telnyx lease exists. JWTs last up to 24 hours and are not rotated in place.
- The user still has to place one controlled call from the dialer and confirm two-way audio. This report does not claim that audio works.
- Decrypted environment values were not read back. Names, types, and the production target were confirmed before this deploy, and the live probes show the provider flag and public key are active.
