# Zoho Mail connection report

Session: `2238cd1a-a87b-4541-b351-eda540f283ea`
Status: **local only.** Not deployed, schema not installed, no Zoho client registered, no real authorization, no email sent. The sequence sender is still not configured (`configuredEmailSender()` returns `null`), so every enrollment stays `pending_setup`.

## How to connect (after deploy)

1. Parent sets server env (Vercel, via `scripts/sync-vercel-env.sh`; never in chat):
   - `ZOHO_OAUTH_BASE_URL` — canonical https origin of production, e.g. `https://crm-sepia-xi.vercel.app` (no path, lowercase host). Strictly validated; no fallback to `Host`, forwarded headers or `NEXT_PUBLIC_APP_URL`.
   - `ZOHO_MAIL_SENDER=brendan@get247roi.com` (lowercase).
   - `ZOHO_TOKEN_ENCRYPTION_KEY` — 32 random bytes, base64 (e.g. `openssl rand -base64 32`).
   - `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` — from step 4.
2. Install `docs/schema-drafts/zoho-mail.sql`; run the role/grant preflight.
3. Verify the callback route is live: open `https://<origin>/api/integrations/zoho/callback` — it must answer `{"error":"Missing state"}` (400). Without the env from step 1 it answers 503.
4. In https://api-console.zoho.com (US): Add Client → **Server-based Applications**:
   - Client Name: `247ROI CRM`
   - Homepage URL: `https://<origin>/`
   - Authorized Redirect URI: `https://<origin>/api/integrations/zoho/callback`
   Copy Client ID / Client Secret straight into the Vercel env, then redeploy.
5. Admin opens **Settings → Email connection** (`/dashboard/settings/email`), checks all settings show "Set", clicks **Connect Zoho Mail**, signs in to Zoho as `brendan@get247roi.com`, accepts. The page reports the result; no codes or URLs need to be pasted anywhere.

The page shows these exact registration values from the configured origin, the gate status of every env var (set/missing, never values), and the connection status (mailbox, account id, scopes, times; never tokens). The connect button only renders when all settings are valid and the tables are installed.

## Scopes (least privilege)

`ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ`
- accounts.READ: verify the authorized mailbox (`GET https://mail.zoho.com/api/accounts`).
- messages.CREATE: send (`POST /api/accounts/{accountId}/messages`) — for the future sender adapter.
- messages.READ: reply detection (`GET /api/accounts/{accountId}/messages/view`).
No ALL, UPDATE, DELETE, folder, settings, organization or admin scopes.

## Flow and security

- **Start** `POST /api/integrations/zoho/connect`: requires Origin exactly equal to `ZOHO_OAUTH_BASE_URL` (and `Sec-Fetch-Site` same-origin when sent), signed-in admin, full config. Creates a 256-bit random `state` and a separate 256-bit browser binding; only their SHA-256 hashes are stored with the actor id and a 10-minute expiry. Binding goes in a `__Host-zoho_oauth` cookie (HttpOnly, Secure, SameSite=Lax). Redirects (303) to `https://accounts.zoho.com/oauth/v2/auth` with `response_type=code`, the fixed redirect URI, scopes, `access_type=offline`, `prompt=consent`, `state`.
- **Callback** `GET /api/integrations/zoho/callback`: requires a signed-in admin; atomically consumes the state (`UPDATE … WHERE consumed_at IS NULL RETURNING`), then checks the cookie binding and that the same admin started it, and expiry. Replay, forged cookie, other actor, expired, malformed all fail. `location` must be `us` and `accounts-server` must be exactly `https://accounts.zoho.com` if present; neither is ever used to build a request (no SSRF). `error` → denied.
- **Exchange** server-side `POST https://accounts.zoho.com/oauth/v2/token` with parameters as documented, `redirect: "error"`, 10 s timeout. Requires `access_token`, `refresh_token`, `expires_in` and all three scopes granted.
- **Mailbox check before activation**: an account whose `primaryEmailAddress` equals `ZOHO_MAIL_SENDER`, enabled, with a `sendMailDetails` entry for that address with `status: true`. Otherwise nothing is stored (`mailbox_mismatch`).
- **Storage**: tokens sealed with AES-256-GCM (`ZOHO_TOKEN_ENCRYPTION_KEY`, random IV, column name as associated data). Schema rejects unsealed values. Single `primary` row.
- **Refresh** `zohoAccessToken()`: row lock (`SELECT … FOR UPDATE`) so concurrent callers refresh once and share the token; reuses a token with >60 s left; reseals a rotated refresh token if Zoho returns one; any provider `error` moves the connection to `reauth_required` (fail closed); network errors leave it untouched. Refuses if the stored mailbox no longer equals `ZOHO_MAIL_SENDER`.
- **Fail closed**: any missing/invalid env → 503 and no button; tables missing → 503.
- **Logging**: only the fixed message `Zoho OAuth callback failed`; errors and tokens are never logged or returned.
- **PKCE**: not used. Zoho documents PKCE for client-based and mobile apps; the server-based authorization page lists no `code_challenge` parameter, so it was not guessed. The confidential client secret stays server-side.
- **Separation**: connecting creates an identity connection only. Nothing reads it for sending yet; campaign delivery needs a separate, explicit release.

## Docs used

- https://www.zoho.com/mail/help/api/using-oauth-2.html (endpoints, parameters, `Zoho-oauthtoken` header, refresh, token response)
- https://www.zoho.com/developer/oauth/register-app.html (client types, registration fields)
- https://www.zoho.com/accounts/protocol/oauth/web-apps/authorization.html (server-based auth request, `location`/`accounts-server` response params, 2-minute single-use code)
- https://www.zoho.com/mail/help/api/get-all-users-accounts.html (account list fields, scope)
- https://www.zoho.com/mail/help/api/post-send-an-email.html (send contract, `messages.CREATE`)
- https://www.zoho.com/mail/help/api/get-emails-list.html (reply detection, `messages.READ`)

## Files

- New: `docs/schema-drafts/zoho-mail.sql`, `src/lib/zoho/config.ts`, `src/lib/zoho/oauth.ts`, `src/app/api/integrations/zoho/connect/route.ts`, `src/app/api/integrations/zoho/callback/route.ts`, `src/app/dashboard/settings/email/page.tsx`, `tests/zoho-connection.test.ts`, `tests/local-db/zoho-connection.integration.ts`, this report.
- Modified: `src/app/dashboard/settings/page.tsx` (admin link to Email connection).
- Untouched: sequences sender/store, SMS inbox, dialer/audio.

## Tests executed

- `tests/zoho-connection.test.ts` (3): config fails closed (http, path, credentials, uppercase host, short key, missing values, uppercase sender), scope list has no ALL/UPDATE/DELETE/admin, AES-GCM seal/unseal with tamper, wrong key and column-swap failures.
- `tests/local-db/zoho-connection.integration.ts` (2, real local Postgres, provider HTTP intercepted by a fake, synthetic credentials): RLS on, no policies, no client grants, rejects unsealed token, full rollback; not configured/missing key 503; missing/foreign Origin 403; sales_manager 403; anonymous 401; exact authorize URL; cookie flags; state stored only hashed; 400 probe; forged binding, consumed, other admin, non-admin, expired, malformed state; EU and attacker `accounts-server` rejected; denied; no provider call for any of those; mailbox mismatch stores nothing; success redirect and cookie cleared; replay rejected; status has no secrets; DB row has no plaintext tokens or client secret; cached token without provider call; two concurrent refreshes → one provider call, same token; rotated refresh token resealed and used next time; sender change refused; revoked refresh → `reauth_required` and stays; no token or secret in any console output.
- Full suite: 89 files, 1079 tests passed. Local DB (zoho, sms-inbox, email-sequences, lead-activities, lead-history): 5 files, 10 tests passed.
- `npm run typecheck`, `npm run lint`, `npm run build`: pass.

## Not done / blockers

- **Sender adapter not built.** `configuredEmailSender()` still returns `null`; enrollments stay `pending_setup`. Next step: Zoho `EmailSender` using `zohoAccessToken()` and `POST /api/accounts/{accountId}/messages` (plaintext, `fromAddress` = verified sender), with unknown outcomes held, plus the explicit release gate.
- Reply detection polling not built (scope requested so no reauthorization is needed later).
- No disconnect/revoke button; reconnecting replaces the stored tokens. Discarded tokens after a mailbox mismatch are not revoked at Zoho.
- Credentials are environment-backed (Vercel encrypted env); no in-app secret entry form, by design.
- Requires deploy, env, schema install, client registration and real authorization by the parent.
- Pre-existing: 4 older local-db files fail because local staging lacks `leads.call_notes`.
