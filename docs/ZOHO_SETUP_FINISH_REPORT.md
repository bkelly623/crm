# Zoho setup finish report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`
Status: **local only.** Not deployed, schema not installed, no Zoho client registered, no real authorization, no email sent. The connection is not "ready" until a real OAuth run verifies the `brendan@get247roi.com` mailbox. Sequence delivery still reports `pending_setup` (`configuredEmailSender()` returns `null`).

## Who does what

**Parent (one-time operator setup, server env via `scripts/sync-vercel-env.sh`):**
- `ZOHO_OAUTH_BASE_URL=https://crm-sepia-xi.vercel.app`
- `ZOHO_MAIL_SENDER=brendan@get247roi.com`
- `ZOHO_TOKEN_ENCRYPTION_KEY` = 32 random bytes, base64 (`openssl rand -base64 32`)
- Install `docs/schema-drafts/zoho-mail.sql` (3 tables), role/grant preflight, deploy.
- Optional: `ZOHO_CLIENT_ID`/`ZOHO_CLIENT_SECRET` as an operator fallback (used only while the CRM has never stored credentials).

**Brendan (phone, in the CRM — no secrets in Telegram or Vercel):**
1. Settings → Email connection (`/dashboard/settings/email`). The page shows the exact values to register.
2. At api-console.zoho.com: Server-based Applications →
   - Client Name `247ROI CRM`
   - Homepage URL `https://crm-sepia-xi.vercel.app/`
   - Authorized Redirect URI `https://crm-sepia-xi.vercel.app/api/integrations/zoho/callback`
3. Back in the CRM, paste Client ID and Client Secret into the form, Save.
4. Tap Connect Zoho Mail, sign in as brendan@get247roi.com, Accept. The page then shows "Connected and verified".

Callback probe for the parent before registration: `GET https://crm-sepia-xi.vercel.app/api/integrations/zoho/callback` → 400 `{"error":"Missing state"}` once origin, key and sender are set (no client credentials needed). 503 means operator env is incomplete.

## What changed this pass

- **Config split** (`src/lib/zoho/config.ts`): `zohoBase()` = operator readiness (origin, key, sender). Client credentials are resolved separately. The callback and the page's registration values depend only on the base, so the route is probeable and the URLs are shown before any credentials exist.
- **Credential storage** (`src/lib/zoho/client.ts`, table `zoho_oauth_client`): one row; client ID plain, client secret AES-256-GCM sealed with `ZOHO_TOKEN_ENCRYPTION_KEY` (column-bound associated data); schema rejects an unsealed secret and an ID without secret. RLS on, revoked from PUBLIC/anon/authenticated.
- **Authority**: once the CRM row exists it is authoritative, including when cleared (cleared = no credentials; env fallback does not return, so stale creds cannot reconnect). Env credentials apply only when no row has ever existed. The page states the source (CRM, operator, cleared, none).
- **Form** `POST /api/integrations/zoho/client` (native HTML form, no client script, no localStorage):
  - Origin must equal the configured origin; `Sec-Fetch-Site` same-origin if sent; signed-in admin only (401/403); 503 until operator setup is complete.
  - Only `application/x-www-form-urlencoded`; duplicate or unknown fields rejected.
  - Save: valid Client ID required. Blank secret keeps the saved secret only if the Client ID is unchanged (`unchanged`, no write); a new or changed Client ID requires a secret; the env secret is never copied. Clear: removes both.
  - Result is a 303 to the page with a fixed result code; values are never echoed.
  - Secret input: `type=password`, `autocomplete=off`, password-manager ignore attributes, empty value; placeholder "Saved. Leave blank to keep it." when one is saved.
- **Rotation, fail closed**: an HMAC fingerprint (keyed by the encryption key) of client ID + secret is stored with each OAuth state and with the connection.
  - Saving or clearing credentials deletes pending states.
  - Callback refuses if the current credentials' fingerprint differs from the state's (`client_changed`), before any provider call (covers env rotation too).
  - `zohoAccessToken()` refuses a connection made with different credentials (`client_changed`, no provider call); the page shows "Needs reconnect: client credentials changed".
  - A saved secret that the current key cannot decrypt is treated as no credentials; the page asks to re-enter it.
- **Page** (`/dashboard/settings/email`): admin only. Status, operator-setup gaps (names only), registration values, credential form, connect button only when usable credentials exist and storage is installed. "Connected and verified" only after the callback's mailbox check passed.
- Unchanged: OAuth state/session/actor binding, US-only endpoints, scopes `ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ`, mailbox verification, sealed tokens, serial refresh. See `docs/ZOHO_CONNECTION_REPORT.md` for those details and doc citations.

## Files

- New: `src/lib/zoho/client.ts`, `src/app/api/integrations/zoho/client/route.ts`, this report.
- Modified (all from the earlier Zoho pass, still uncommitted): `src/lib/zoho/config.ts`, `src/lib/zoho/oauth.ts`, `src/app/dashboard/settings/email/page.tsx`, `docs/schema-drafts/zoho-mail.sql`, `tests/zoho-connection.test.ts`, `tests/local-db/zoho-connection.integration.ts`.
- Test infra: `tests/local-db/vitest.config.ts` (`esbuild.jsx = "automatic"` so the page renders in the local-DB test).
- Not touched: dialer, audio, 30-second rule, SMS, sequences.

## Tests executed

- `tests/zoho-connection.test.ts` (4): operator config fails closed (http, path, credentials, uppercase host, short key, uppercase sender), env client validation, keyed fingerprint changes with any credential change, scope list, AES-GCM tamper/wrong key/column swap.
- `tests/local-db/zoho-connection.integration.ts` (2, real local Postgres, provider HTTP intercepted by a fake, synthetic credentials, production origin as the configured value):
  - Schema: RLS, no policies, no client grants on all 3 tables, unsealed secret and half-filled row rejected, full rollback.
  - Operator setup missing → connect/callback/form 503; missing key alone → form 503.
  - Base ready, no credentials → callback 400 "Missing state"; page shows exact Homepage and Redirect URIs, no connect button; connect → `no_client`; token → `no_client`.
  - Form: missing/foreign Origin, cross-site fetch 403; anonymous 401; sales_rep 403; JSON, duplicate field, unknown field, bad ID, bad secret → invalid; new ID with blank secret → secret_required; nothing stored.
  - Env fallback used while no row; env secret rotated during pending consent → `client_changed`, no provider call; env ID with blank secret → secret_required.
  - CRM save overrides env and invalidates the pending attempt; DB row has no plaintext secret; rendered page HTML contains the Client ID, a password field and no secret.
  - Blank secret same ID → unchanged; blank secret new ID → secret_required.
  - OAuth gates: CSRF, role, forged binding, consumed state, other admin, non-admin, expired, attacker accounts-server, denied — no provider calls; wrong mailbox stores nothing.
  - Connected with CRM credentials; replay rejected; page "Connected and verified"; concurrent refresh → one provider call using the CRM secret.
  - Secret rotated in CRM → existing connection refused (`client_changed`) without provider call, page shows reconnect; reconnect succeeds.
  - Wrong encryption key → no_client, page asks to re-enter.
  - Clear → source cleared, env fallback does not return, connect and refresh stop.
  - Revoked refresh token → `reauth_required`.
  - Zero leakage: client secrets and every issued token absent from all console output, all response headers and bodies, status and summary objects, and every row of the 3 tables.
- Full suite: 89 files, 1080 tests passed. Local DB (zoho, sms-inbox, email-sequences, lead-activities, lead-history): 5 files, 10 tests passed.
- `npm run typecheck`, `npm run lint`, `npm run build`: pass.

## Not done / blockers

- **Sender adapter and reply detection not built** (main deliverable took the bounded time). Plan: `EmailSender` on `zohoAccessToken()` → `POST https://mail.zoho.com/api/accounts/{accountId}/messages` (`fromAddress` = verified sender, `mailFormat: plaintext`), unknown outcomes held; reply polling via `GET /api/accounts/{accountId}/messages/view`. Dispatch stays off until the parent releases it.
- No Zoho-side token revocation on clear/rotation (local state only).
- Requires parent: env, schema install, deploy, then Brendan's console registration, credential entry and consent.
- Pre-existing: 4 older local-db files fail because local staging lacks `leads.call_notes`.
