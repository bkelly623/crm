import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  ZOHO_ACCOUNTS, ZOHO_MAIL_API, ZOHO_REGION, ZOHO_SCOPES,
  randomToken, seal, sha256, unseal, zohoBase, type ZohoBase, type ZohoClient,
} from "./config";
import { resolveClient } from "./client";

const COOKIE = "__Host-zoho_oauth";
const STATE_TTL_SECONDS = 600;
const PROVIDER_TIMEOUT_MS = 10_000;
const noStore = { "Cache-Control": "private, no-store" };

export type ConnectResult =
  | "connected" | "denied" | "invalid_state" | "expired" | "forbidden"
  | "wrong_region" | "exchange_failed" | "mailbox_mismatch" | "unavailable" | "no_client" | "client_changed";

function cookieValue(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

// Strict same-origin: the browser must send Origin and it must equal the configured canonical origin.
function sameOrigin(request: Request, origin: string) {
  if (request.headers.get("origin") !== origin) return false;
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
}

async function postToken(params: Record<string, string>) {
  // Parameters are passed as documented: https://www.zoho.com/mail/help/api/using-oauth-2.html
  const response = await fetch(`${ZOHO_ACCOUNTS}/oauth/v2/token?${new URLSearchParams(params)}`, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  return { ok: response.ok, body };
}

type VerifiedAccount = { accountId: string };
async function verifyMailbox(accessToken: string, sender: string): Promise<VerifiedAccount | null> {
  const response = await fetch(`${ZOHO_MAIL_API}/api/accounts`, {
    headers: { Accept: "application/json", Authorization: `Zoho-oauthtoken ${accessToken}` },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null) as { data?: unknown } | null;
  if (!Array.isArray(body?.data)) return null;
  for (const account of body.data as Record<string, unknown>[]) {
    const primary = typeof account.primaryEmailAddress === "string" ? account.primaryEmailAddress.toLowerCase() : null;
    const id = typeof account.accountId === "string" && /^[0-9]{1,30}$/.test(account.accountId) ? account.accountId : null;
    const sendAs = Array.isArray(account.sendMailDetails) && (account.sendMailDetails as Record<string, unknown>[])
      .some((d) => typeof d.fromAddress === "string" && d.fromAddress.toLowerCase() === sender && d.status === true);
    if (primary === sender && id && account.enabled !== false && sendAs) return { accountId: id };
  }
  return null;
}

function grantedScopes(body: Record<string, unknown>) {
  if (typeof body.scope !== "string") return [...ZOHO_SCOPES];
  const granted = body.scope.split(/[ ,]+/).filter(Boolean);
  return ZOHO_SCOPES.every((s) => granted.includes(s)) ? granted : null;
}

export async function startZohoConnect(request: Request) {
  const { base } = zohoBase();
  if (!base) return NextResponse.json({ error: "Zoho connection is not configured." }, { status: 503, headers: noStore });
  if (!sameOrigin(request, base.origin)) return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: noStore });
  if (profile.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: noStore });

  const state = randomToken();
  const binding = randomToken();
  let client: ZohoClient | null;
  try {
    client = await resolveClient(base);
    if (!client) return NextResponse.redirect(`${base.origin}/dashboard/settings/email?zoho=no_client`, { status: 303, headers: noStore });
    await prisma.$executeRaw`DELETE FROM zoho_oauth_states WHERE expires_at < now() - interval '1 day' OR consumed_at < now() - interval '1 day'`;
    await prisma.$executeRaw`
      INSERT INTO zoho_oauth_states (state_hash, binding_hash, actor_id, client_fingerprint, expires_at)
      VALUES (${sha256(state)}, ${sha256(binding)}, ${profile.id}, ${client.fingerprint}, now() + make_interval(secs => ${STATE_TTL_SECONDS}))`;
  } catch {
    return NextResponse.json({ error: "Zoho connection storage is not installed." }, { status: 503, headers: noStore });
  }
  const authorize = new URL(`${ZOHO_ACCOUNTS}/oauth/v2/auth`);
  authorize.search = new URLSearchParams({
    client_id: client.clientId, response_type: "code", redirect_uri: base.redirectUri,
    scope: ZOHO_SCOPES.join(","), access_type: "offline", prompt: "consent", state,
  }).toString();
  const response = NextResponse.redirect(authorize.href, { status: 303, headers: noStore });
  response.cookies.set(COOKIE, binding, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: STATE_TTL_SECONDS });
  return response;
}

async function consumeState(state: string, binding: string | null, actorId: string): Promise<ConnectResult | { fingerprint: string }> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return "invalid_state";
  const rows = await prisma.$queryRaw<{ binding_hash: string; actor_id: string; client_fingerprint: string; live: boolean }[]>`
    UPDATE zoho_oauth_states SET consumed_at = now()
    WHERE state_hash = ${sha256(state)} AND consumed_at IS NULL
    RETURNING binding_hash, actor_id, client_fingerprint, expires_at > now() AS live`;
  const row = rows[0];
  if (!row || !binding || row.binding_hash !== sha256(binding) || row.actor_id !== actorId) return "invalid_state";
  return row.live ? { fingerprint: row.client_fingerprint } : "expired";
}

async function exchangeAndStore(config: ZohoBase, client: ZohoClient, code: string, actorId: string): Promise<ConnectResult> {
  const token = await postToken({
    code, grant_type: "authorization_code", client_id: client.clientId, client_secret: client.clientSecret,
    redirect_uri: config.redirectUri, scope: ZOHO_SCOPES.join(","),
  });
  const body = token.body;
  if (!token.ok || !body || body.error !== undefined || typeof body.access_token !== "string"
    || typeof body.refresh_token !== "string" || typeof body.expires_in !== "number") return "exchange_failed";
  const scopes = grantedScopes(body);
  if (!scopes) return "exchange_failed";
  const account = await verifyMailbox(body.access_token, config.sender);
  if (!account) return "mailbox_mismatch";
  const expiresAt = new Date(Date.now() + body.expires_in * 1000);
  await prisma.$executeRaw`
    INSERT INTO zoho_mail_connection (id, state, account_id, mailbox, scopes, refresh_token_sealed, access_token_sealed,
      access_expires_at, last_error, client_fingerprint, connected_by, connected_at, refreshed_at, updated_at)
    VALUES ('primary', 'connected', ${account.accountId}, ${config.sender}, ${scopes.join(",")},
      ${seal(config.key, body.refresh_token, "refresh_token")}, ${seal(config.key, body.access_token, "access_token")},
      ${expiresAt}, NULL, ${client.fingerprint}, ${actorId}, now(), now(), now())
    ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, account_id = EXCLUDED.account_id, mailbox = EXCLUDED.mailbox,
      scopes = EXCLUDED.scopes, refresh_token_sealed = EXCLUDED.refresh_token_sealed,
      access_token_sealed = EXCLUDED.access_token_sealed, access_expires_at = EXCLUDED.access_expires_at, last_error = NULL,
      client_fingerprint = EXCLUDED.client_fingerprint,
      connected_by = EXCLUDED.connected_by, connected_at = EXCLUDED.connected_at, refreshed_at = EXCLUDED.refreshed_at,
      updated_at = now()`;
  return "connected";
}

// Probeable once origin, key and sender are set: a request without state answers 400 even
// before client credentials exist.
export async function completeZohoConnect(request: Request) {
  const { base: config } = zohoBase();
  if (!config) return NextResponse.json({ error: "Zoho connection is not configured." }, { status: 503, headers: noStore });
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  if (!state) return NextResponse.json({ error: "Missing state" }, { status: 400, headers: noStore });

  let result: ConnectResult;
  try {
    const profile = await getCurrentProfile();
    if (!profile || profile.role !== "admin") result = "forbidden";
    else {
      const consumed = await consumeState(state, cookieValue(request, COOKIE), profile.id);
      const client = typeof consumed === "string" ? null : await resolveClient(config);
      if (typeof consumed === "string") result = consumed;
      else if (!client || client.fingerprint !== consumed.fingerprint) result = "client_changed";
      else {
        const location = params.get("location");
        const server = params.get("accounts-server");
        const code = params.get("code");
        if (params.has("error") || !code) result = "denied";
        else if ((location !== null && location !== ZOHO_REGION) || (server !== null && server !== ZOHO_ACCOUNTS)) result = "wrong_region";
        else if (!/^[A-Za-z0-9._-]{1,512}$/.test(code)) result = "exchange_failed";
        else result = await exchangeAndStore(config, client, code, profile.id);
      }
    }
  } catch {
    console.error("Zoho OAuth callback failed");
    result = "unavailable";
  }
  const response = NextResponse.redirect(`${config.origin}/dashboard/settings/email?zoho=${result}`, { status: 303, headers: noStore });
  response.cookies.set(COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}

export type AccessToken = { kind: "ok"; token: string; accountId: string; sender: string; scopes: string[] } | { kind: "unavailable"; reason: string };

// Serialized by the row lock: concurrent callers wait, then reuse the token the first one stored.
export async function zohoAccessToken(now = new Date()): Promise<AccessToken> {
  const { base: config } = zohoBase();
  if (!config) return { kind: "unavailable", reason: "not_configured" };
  const client = await resolveClient(config);
  if (!client) return { kind: "unavailable", reason: "no_client" };
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{
      state: string; account_id: string; mailbox: string; refresh_token_sealed: string; scopes: string;
      access_token_sealed: string | null; access_expires_at: Date | null; client_fingerprint: string;
    }[]>`SELECT state, account_id, mailbox, refresh_token_sealed, scopes, access_token_sealed, access_expires_at, client_fingerprint
         FROM zoho_mail_connection WHERE id = 'primary' FOR UPDATE`;
    if (!row) return { kind: "unavailable", reason: "not_connected" };
    if (row.state !== "connected") return { kind: "unavailable", reason: row.state };
    if (row.mailbox !== config.sender) return { kind: "unavailable", reason: "sender_mismatch" };
    if (row.client_fingerprint !== client.fingerprint) return { kind: "unavailable", reason: "client_changed" };
    if (row.access_token_sealed && row.access_expires_at && row.access_expires_at.getTime() - now.getTime() > 60_000) {
      return { kind: "ok", token: unseal(config.key, row.access_token_sealed, "access_token"), accountId: row.account_id, sender: row.mailbox, scopes: row.scopes.split(",") };
    }
    const refresh = unseal(config.key, row.refresh_token_sealed, "refresh_token");
    let result: Awaited<ReturnType<typeof postToken>>;
    try {
      result = await postToken({ refresh_token: refresh, grant_type: "refresh_token", client_id: client.clientId, client_secret: client.clientSecret });
    } catch { return { kind: "unavailable", reason: "refresh_unreachable" }; }
    const body = result.body;
    if (body && typeof body.error === "string") {
      const code = /^[a-z_]{1,60}$/.test(body.error) ? body.error : "refresh_rejected";
      await tx.$executeRaw`UPDATE zoho_mail_connection SET state = 'reauth_required', access_token_sealed = NULL,
        access_expires_at = NULL, last_error = ${code}, updated_at = now() WHERE id = 'primary'`;
      return { kind: "unavailable", reason: "reauth_required" };
    }
    if (!result.ok || !body || typeof body.access_token !== "string" || typeof body.expires_in !== "number") {
      return { kind: "unavailable", reason: "refresh_failed" };
    }
    const rotated = typeof body.refresh_token === "string" ? seal(config.key, body.refresh_token, "refresh_token") : row.refresh_token_sealed;
    await tx.$executeRaw`UPDATE zoho_mail_connection SET access_token_sealed = ${seal(config.key, body.access_token, "access_token")},
      access_expires_at = ${new Date(now.getTime() + body.expires_in * 1000)}, refresh_token_sealed = ${rotated},
      refreshed_at = now(), last_error = NULL, updated_at = now() WHERE id = 'primary'`;
    return { kind: "ok", token: body.access_token, accountId: row.account_id, sender: row.mailbox, scopes: row.scopes.split(",") };
  }, { timeout: 25_000, maxWait: 25_000 });
}

export type ZohoStatus = {
  installed: boolean;
  connection: null | { state: string; clientCurrent: boolean; mailbox: string; accountId: string; scopes: string[]; connectedAt: string; refreshedAt: string | null; lastError: string | null };
};

export async function zohoStatus(): Promise<ZohoStatus> {
  try {
    const { base } = zohoBase();
    const client = base ? await resolveClient(base) : null;
    const [row] = await prisma.$queryRaw<{ state: string; mailbox: string; account_id: string; scopes: string; connected_at: Date; refreshed_at: Date | null; last_error: string | null; client_fingerprint: string }[]>`
      SELECT state, mailbox, account_id, scopes, connected_at, refreshed_at, last_error, client_fingerprint FROM zoho_mail_connection WHERE id = 'primary'`;
    return {
      installed: true,
      connection: row ? {
        state: row.state, clientCurrent: !!client && client.fingerprint === row.client_fingerprint, mailbox: row.mailbox, accountId: row.account_id, scopes: row.scopes.split(","),
        connectedAt: row.connected_at.toISOString(), refreshedAt: row.refreshed_at?.toISOString() ?? null, lastError: row.last_error,
      } : null,
    };
  } catch {
    return { installed: false, connection: null };
  }
}
