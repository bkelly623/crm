import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { assertLocalUrl } from "./guard";

vi.mock("server-only", () => ({}));
const draft = "docs/schema-drafts/zoho-mail.sql";
const tables = ["zoho_mail_connection", "zoho_oauth_client", "zoho_oauth_states"];
function statements(path: string) {
  const sql = readFileSync(path, "utf8").replace(/--.*$/gm, "");
  const out: string[] = []; let current = ""; let dollar = false;
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("$$", i)) { dollar = !dollar; current += "$$"; i++; continue; }
    if (sql[i] === ";" && !dollar) { out.push(current.trim()); current = ""; continue; }
    current += sql[i];
  }
  out.push(current.trim());
  return out.filter(Boolean);
}
const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
const tableCount = async () => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY(${tables}) AND relnamespace = 'public'::regnamespace`)[0].n;

// Synthetic values only; never production credentials. The origin is the production alias so the
// callback URL under test is exactly the one registered in Zoho.
const ORIGIN = "https://crm-sepia-xi.vercel.app";
const CALLBACK = `${ORIGIN}/api/integrations/zoho/callback`;
const SENDER = "brendan@get247roi.com";
const KEY = randomBytes(32).toString("base64");
const ENV_CLIENT = { id: "1000.ENVCLIENT", secret: "env-secret-synthetic-0001" };
const CRM_CLIENT = { id: "1000.CRMCLIENT", secret: "crm-secret-synthetic-0002!" };
const ROTATED = { id: "1000.CRMCLIENT", secret: "crm-secret-synthetic-0003#" };
const SECRETS = [ENV_CLIENT.secret, CRM_CLIENT.secret, ROTATED.secret];
const validClients = new Map([[ENV_CLIENT.id, new Set([ENV_CLIENT.secret, "env-secret-rotated-0004"])], [CRM_CLIENT.id, new Set([CRM_CLIENT.secret, ROTATED.secret])]]);
const issued: string[] = [];
let refreshMode: "ok" | "rotate" | "error" = "ok";
const zoho = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const p = url.searchParams;
  if (url.origin === "https://accounts.zoho.com" && url.pathname === "/oauth/v2/token" && init?.method === "POST") {
    if (!validClients.get(p.get("client_id") ?? "")?.has(p.get("client_secret") ?? "")) return Response.json({ error: "invalid_client" });
    if (p.get("grant_type") === "authorization_code") {
      if (p.get("redirect_uri") !== CALLBACK) return Response.json({ error: "invalid_redirect_uri" });
      const access = `1000.access-${p.get("code")}-${issued.length}`;
      issued.push(access, "1000.refresh-original");
      return Response.json({ access_token: access, refresh_token: "1000.refresh-original", scope: "ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ,ZohoMail.folders.READ", api_domain: "https://www.zohoapis.com", token_type: "Bearer", expires_in: 3600 });
    }
    if (p.get("grant_type") === "refresh_token") {
      if (refreshMode === "error") return Response.json({ error: "invalid_code" });
      const access = `1000.access-refreshed-${issued.length}`;
      issued.push(access);
      if (refreshMode === "rotate") { issued.push("1000.refresh-rotated"); return Response.json({ access_token: access, refresh_token: "1000.refresh-rotated", expires_in: 3600, token_type: "Bearer" }); }
      return Response.json({ access_token: access, expires_in: 3600, api_domain: "https://www.zohoapis.com", token_type: "Bearer" });
    }
  }
  if (url.href === "https://mail.zoho.com/api/accounts") {
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    const mailbox = auth.includes("other-mailbox") ? "someone@get247roi.com" : SENDER;
    return Response.json({ status: { code: 200, description: "success" }, data: [{
      accountId: "2560636000000008002", primaryEmailAddress: mailbox, enabled: true,
      sendMailDetails: [{ fromAddress: mailbox, mode: "mailbox", status: true }],
    }] });
  }
  throw new Error(`Unexpected provider request ${url.origin}${url.pathname}`);
});

beforeAll(async () => { expect(await tableCount()).toBe(0); });
afterAll(async () => {
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${tables.join(", ")}`);
  await db.$disconnect();
  vi.unstubAllEnvs();
});

it("schema is server-only: RLS on, no policies, no client grants; rejects unsealed secrets; rolls back fully", async () => {
  const stop = new Error("rollback fixture");
  await expect(db.$transaction(async tx => {
    const roles = (await tx.$queryRaw<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map(r => r.rolname);
    if (roles.length) await tx.$executeRawUnsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${roles.join(", ")}`);
    await tx.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC");
    for (const statement of statements(draft)) await tx.$executeRawUnsafe(statement);
    const info = await tx.$queryRaw<{ name: string; rls: boolean; policies: number; foreign: number }[]>`
      SELECT c.relname AS name, c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies,
             (SELECT count(*)::int FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee <> c.relowner) AS foreign
      FROM pg_class c WHERE c.relname = ANY(${tables}) AND c.relnamespace = 'public'::regnamespace ORDER BY 1`;
    expect(info).toEqual([...tables].sort().map(name => ({ name, rls: true, policies: 0, foreign: 0 })));
    await tx.$executeRawUnsafe("SAVEPOINT s1");
    await expect(tx.$executeRawUnsafe("INSERT INTO zoho_oauth_client (id, client_id, client_secret_sealed, updated_by) VALUES ('primary','1000.X','plaintext','a')")).rejects.toThrow();
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT s1");
    await expect(tx.$executeRawUnsafe("INSERT INTO zoho_oauth_client (id, client_id, client_secret_sealed, updated_by) VALUES ('primary','1000.X',NULL,'a')")).rejects.toThrow();
    throw stop;
  })).rejects.toBe(stop);
  expect(await tableCount()).toBe(0);
});

it("admin enters client credentials in the CRM; OAuth is bound to them; rotation fails closed; nothing secret leaks", async () => {
  for (const statement of statements(draft)) await db.$executeRawUnsafe(statement);
  const { startZohoConnect, completeZohoConnect, zohoAccessToken, zohoStatus } = await import("@/lib/zoho/oauth");
  const { saveClientForm, clientSummary } = await import("@/lib/zoho/client");
  const { zohoBase } = await import("@/lib/zoho/config");
  const Page = (await import("@/app/dashboard/settings/email/page")).default;
  const { getCurrentProfile } = await import("@/lib/auth");
  const as = (role: string, id = "admin-1") => vi.mocked(getCurrentProfile).mockResolvedValue({ id, role } as never);
  vi.stubGlobal("fetch", zoho);
  const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info"), vi.spyOn(console, "debug")];
  const responses: string[] = [];
  const keep = async (r: Response) => { responses.push(JSON.stringify([...r.headers]), await r.clone().text()); return r; };
  const connect = (origin: string | null = ORIGIN) => startZohoConnect(new Request(`${ORIGIN}/api/integrations/zoho/connect`, { method: "POST", headers: origin ? { origin } : {} })).then(keep);
  const callback = (query: Record<string, string>, binding: string | null) =>
    completeZohoConnect(new Request(`${CALLBACK}?${new URLSearchParams(query)}`, { headers: binding ? { cookie: `other=1; __Host-zoho_oauth=${binding}` } : {} })).then(keep);
  const form = (body: string, opts: { origin?: string | null; type?: string; site?: string } = {}) => {
    const headers: Record<string, string> = { "content-type": opts.type ?? "application/x-www-form-urlencoded" };
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    if (opts.site) headers["sec-fetch-site"] = opts.site;
    return saveClientForm(new Request(`${ORIGIN}/api/integrations/zoho/client`, { method: "POST", headers, body })).then(keep);
  };
  const save = (id: string, secret: string) => form(new URLSearchParams({ action: "save", client_id: id, client_secret: secret }).toString());
  const result = (r: Response, key = "zoho") => new URL(r.headers.get("location")!).searchParams.get(key);
  const page = async () => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  async function begin(actor = "admin-1") {
    as("admin", actor);
    const r = await connect();
    expect(r.status).toBe(303);
    const location = new URL(r.headers.get("location")!);
    const cookie = r.headers.get("set-cookie")!;
    return { location, state: location.searchParams.get("state")!, binding: /__Host-zoho_oauth=([^;]+)/.exec(cookie)![1], cookie };
  }

  // Operator setup missing: everything fails closed, including the form.
  as("admin");
  expect((await connect()).status).toBe(503);
  expect((await callback({ state: "x" }, null)).status).toBe(503);
  expect((await save(CRM_CLIENT.id, CRM_CLIENT.secret)).status).toBe(503);
  vi.stubEnv("ZOHO_OAUTH_BASE_URL", ORIGIN);
  vi.stubEnv("ZOHO_MAIL_SENDER", SENDER);
  expect((await save(CRM_CLIENT.id, CRM_CLIENT.secret)).status).toBe(503);
  vi.stubEnv("ZOHO_TOKEN_ENCRYPTION_KEY", KEY);

  // Registration readiness without client credentials: callback is probeable, page shows exact URLs, no connect button.
  expect((await callback({}, null)).status).toBe(400);
  expect(await (await callback({}, null)).json()).toEqual({ error: "Missing state" });
  let html = await page();
  expect(html).toContain(CALLBACK); expect(html).toContain(`${ORIGIN}/`);
  expect(html).toContain("No credentials saved yet");
  expect(html).not.toContain("/api/integrations/zoho/connect");
  expect(result(await connect(), "zoho")).toBe("no_client");
  expect(await zohoAccessToken()).toEqual({ kind: "unavailable", reason: "no_client" });

  // Non-admin page shows nothing sensitive.
  as("sales_manager");
  expect(await page()).not.toContain("client_secret");
  as("admin");

  // Form boundaries: origin, fetch-site, auth, role, media type, duplicate/unknown fields.
  expect((await form("action=save&client_id=1000.A&client_secret=s", { origin: null })).status).toBe(403);
  expect((await form("action=save&client_id=1000.A&client_secret=s", { origin: "https://evil.example" })).status).toBe(403);
  expect((await form("action=save&client_id=1000.A&client_secret=s", { site: "cross-site" })).status).toBe(403);
  vi.mocked(getCurrentProfile).mockResolvedValue(null as never);
  expect((await save(CRM_CLIENT.id, CRM_CLIENT.secret)).status).toBe(401);
  as("sales_rep");
  expect((await save(CRM_CLIENT.id, CRM_CLIENT.secret)).status).toBe(403);
  as("admin");
  expect(result(await form(JSON.stringify({ action: "save" }), { type: "application/json" }), "client")).toBe("invalid");
  expect(result(await form("action=save&client_id=1000.A&client_id=1000.B&client_secret=s"), "client")).toBe("invalid");
  expect(result(await form("action=save&client_id=1000.A&client_secret=s&redirect=https://evil.example"), "client")).toBe("invalid");
  expect(result(await save("bad id", "s"), "client")).toBe("invalid");
  expect(result(await save("1000.A", "has space"), "client")).toBe("invalid");
  expect(result(await save("1000.A", ""), "client")).toBe("secret_required");
  expect((await db.$queryRaw<unknown[]>`SELECT 1 FROM zoho_oauth_client`).length).toBe(0);

  // Operator env fallback applies only while the CRM has never stored credentials.
  vi.stubEnv("ZOHO_CLIENT_ID", ENV_CLIENT.id);
  vi.stubEnv("ZOHO_CLIENT_SECRET", ENV_CLIENT.secret);
  const base = zohoBase().base!;
  expect(await clientSummary(base)).toMatchObject({ source: "env", clientId: ENV_CLIENT.id });
  const envAttempt = await begin();
  expect(envAttempt.location.searchParams.get("client_id")).toBe(ENV_CLIENT.id);
  // Operator rotates env while consent is pending: the attempt is bound to the old credentials.
  vi.stubEnv("ZOHO_CLIENT_SECRET", "env-secret-rotated-0004");
  zoho.mockClear();
  expect(result(await callback({ state: envAttempt.state, code: "good" }, envAttempt.binding))).toBe("client_changed");
  expect(zoho).not.toHaveBeenCalled();
  // Env client ID with a blank secret is not accepted (env secret is never copied).
  expect(result(await save(ENV_CLIENT.id, ""), "client")).toBe("secret_required");

  // Admin saves credentials in the CRM; they override env and invalidate pending attempts.
  const pending = await begin();
  expect(result(await save(CRM_CLIENT.id, CRM_CLIENT.secret), "client")).toBe("saved");
  expect(result(await callback({ state: pending.state, code: "good" }, pending.binding))).toBe("invalid_state");
  expect(await clientSummary(base)).toMatchObject({ source: "crm", clientId: CRM_CLIENT.id, secretSaved: true, secretReadable: true });
  const stored = JSON.stringify(await db.$queryRaw`SELECT * FROM zoho_oauth_client`);
  for (const s of SECRETS) expect(stored).not.toContain(s);
  html = await page();
  expect(html).toContain(CRM_CLIENT.id);
  expect(html).toContain("Saved. Leave blank to keep it.");
  expect(html).toContain('type="password"');
  expect(html).toContain("/api/integrations/zoho/connect");
  for (const s of SECRETS) expect(html).not.toContain(s);

  // Replacement semantics.
  expect(result(await save(CRM_CLIENT.id, ""), "client")).toBe("unchanged");
  expect(result(await save("1000.OTHER", ""), "client")).toBe("secret_required");
  expect(await clientSummary(base)).toMatchObject({ source: "crm", clientId: CRM_CLIENT.id });

  // OAuth gates (unchanged behavior): CSRF, roles, binding, actor, expiry, region, denied.
  expect((await connect(null)).status).toBe(403);
  expect((await connect("https://evil.example")).status).toBe(403);
  as("sales_manager");
  expect((await connect()).status).toBe(403);
  const first = await begin();
  expect(Object.fromEntries(first.location.searchParams)).toEqual({
    client_id: CRM_CLIENT.id, response_type: "code", redirect_uri: CALLBACK,
    scope: "ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ,ZohoMail.folders.READ", access_type: "offline", prompt: "consent", state: first.state,
  });
  expect(first.location.origin + first.location.pathname).toBe("https://accounts.zoho.com/oauth/v2/auth");
  expect(first.cookie).toMatch(/HttpOnly/i); expect(first.cookie).toMatch(/Secure/i); expect(first.cookie).toMatch(/SameSite=lax/i);
  zoho.mockClear();
  expect(result(await callback({ state: first.state, code: "good" }, "forged-binding"))).toBe("invalid_state");
  expect(result(await callback({ state: first.state, code: "good" }, first.binding))).toBe("invalid_state");
  const otherActor = await begin("admin-1");
  as("admin", "admin-2");
  expect(result(await callback({ state: otherActor.state, code: "good" }, otherActor.binding))).toBe("invalid_state");
  const rep = await begin();
  as("sales_rep");
  expect(result(await callback({ state: rep.state, code: "good" }, rep.binding))).toBe("forbidden");
  const old = await begin();
  await db.$executeRaw`UPDATE zoho_oauth_states SET expires_at = now() - interval '1 second' WHERE consumed_at IS NULL`;
  expect(result(await callback({ state: old.state, code: "good" }, old.binding))).toBe("expired");
  const ssrf = await begin();
  expect(result(await callback({ state: ssrf.state, code: "good", location: "us", "accounts-server": "https://attacker.example" }, ssrf.binding))).toBe("wrong_region");
  const denied = await begin();
  expect(result(await callback({ state: denied.state, error: "access_denied" }, denied.binding))).toBe("denied");
  expect(zoho).not.toHaveBeenCalled();

  // Wrong mailbox: nothing stored, not marked ready.
  const wrong = await begin();
  expect(result(await callback({ state: wrong.state, code: "other-mailbox" }, wrong.binding))).toBe("mailbox_mismatch");
  expect(await zohoStatus()).toEqual({ installed: true, connection: null });

  // Verified connection with the CRM credentials; replay rejected.
  const good = await begin();
  const done = await callback({ state: good.state, code: "good", location: "us", "accounts-server": "https://accounts.zoho.com" }, good.binding);
  expect(done.headers.get("location")).toBe(`${ORIGIN}/dashboard/settings/email?zoho=connected`);
  expect(result(await callback({ state: good.state, code: "good" }, good.binding))).toBe("invalid_state");
  expect((await zohoStatus()).connection).toMatchObject({ state: "connected", clientCurrent: true, mailbox: SENDER });
  expect(await page()).toContain("Connected and verified");
  expect(await zohoAccessToken()).toMatchObject({ kind: "ok", sender: SENDER });

  // Concurrent refresh happens once with the CRM credentials; rotated refresh token is resealed.
  refreshMode = "rotate";
  await db.$executeRaw`UPDATE zoho_mail_connection SET access_expires_at = now() - interval '1 minute'`;
  zoho.mockClear();
  const [a, b] = await Promise.all([zohoAccessToken(), zohoAccessToken()]);
  expect(zoho).toHaveBeenCalledTimes(1);
  expect(new URL(String(zoho.mock.calls[0][0])).searchParams.get("client_secret")).toBe(CRM_CLIENT.secret);
  expect(a).toEqual(b);
  refreshMode = "ok";

  // Admin rotates the secret: the existing connection stops being used until reconnected.
  expect(result(await save(ROTATED.id, ROTATED.secret), "client")).toBe("saved");
  zoho.mockClear();
  expect(await zohoAccessToken()).toEqual({ kind: "unavailable", reason: "client_changed" });
  expect(zoho).not.toHaveBeenCalled();
  expect((await zohoStatus()).connection).toMatchObject({ clientCurrent: false });
  expect(await page()).toContain("Needs reconnect: client credentials changed");
  const again = await begin();
  expect(result(await callback({ state: again.state, code: "good" }, again.binding))).toBe("connected");
  expect(await zohoAccessToken()).toMatchObject({ kind: "ok" });

  // Wrong server key: saved secret unreadable, fails closed, page asks to re-enter.
  vi.stubEnv("ZOHO_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  expect(await zohoAccessToken()).toEqual({ kind: "unavailable", reason: "no_client" });
  expect(await page()).toContain("cannot be read with the current server key");
  vi.stubEnv("ZOHO_TOKEN_ENCRYPTION_KEY", KEY);

  // Cleared in the CRM: env fallback does not come back; attempts and refreshes stop.
  expect(result(await form("action=clear"), "client")).toBe("cleared");
  expect(await clientSummary(base)).toMatchObject({ source: "cleared", clientId: null });
  expect(result(await connect())).toBe("no_client");
  expect(await zohoAccessToken()).toEqual({ kind: "unavailable", reason: "no_client" });

  // Revoked refresh token path still moves to reauthorization.
  expect(result(await save(ROTATED.id, ROTATED.secret), "client")).toBe("saved");
  refreshMode = "error";
  await db.$executeRaw`UPDATE zoho_mail_connection SET access_expires_at = now() - interval '1 minute'`;
  expect(await zohoAccessToken()).toEqual({ kind: "unavailable", reason: "reauth_required" });
  expect((await zohoStatus()).connection).toMatchObject({ state: "reauth_required", lastError: "invalid_code" });

  // Zero leakage: logs, responses (headers and bodies), status, DB rows.
  const everything = [
    JSON.stringify(logs.flatMap(l => l.mock.calls)), responses.join("\n"), JSON.stringify(await zohoStatus()),
    JSON.stringify(await clientSummary(base)), JSON.stringify(await db.$queryRaw`SELECT * FROM zoho_mail_connection`),
    JSON.stringify(await db.$queryRaw`SELECT * FROM zoho_oauth_client`), JSON.stringify(await db.$queryRaw`SELECT * FROM zoho_oauth_states`),
  ].join("\n");
  for (const s of [...SECRETS, ...issued]) expect(everything).not.toContain(s);
  vi.unstubAllGlobals();
});
