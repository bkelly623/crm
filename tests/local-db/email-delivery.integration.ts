import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertLocalUrl } from "./guard";

vi.mock("server-only", () => ({}));
const sequenceTables = ["email_sequences", "email_sequence_versions", "email_suppressions", "email_enrollments", "email_sends", "email_sender_profile", "email_test_sends", "email_mailbox_events", "email_mailbox_sync"];
const zohoTables = ["zoho_mail_connection", "zoho_oauth_client", "zoho_oauth_states"];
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
const leadIds = ["deliv-a", "deliv-b", "deliv-c", "deliv-d", "deliv-e"];

// Synthetic values only.
const ORIGIN = "https://crm-sepia-xi.vercel.app";
const SENDER = "brendan@get247roi.com";
const KEY = randomBytes(32).toString("base64");
const ACCOUNT = "2560636000000008002";
const CLIENT = { id: "1000.DELIVERYTEST", secret: "delivery-secret-synthetic" };
const DISPATCH_SECRET = "dispatch-secret-synthetic-0123456789abcdef";
let user = "";

type Sent = { to: string; from: string; subject: string; content: string; auth: string };
const sent: Sent[] = [];
let sendMode: "ok" | "no_id" | "server_error" | "unauthorized" | "bad_request" | "throw" = "ok";
let inbox: Record<string, unknown>[] = [];
let inboxMode: "ok" | "error" = "ok";
let foldersMode: "ok" | "error" = "ok";
const folderReads: (string | null)[] = [];
// Runs inside the token refresh, before the token is returned: simulates a slow refresh during which lead or delivery state changes.
let duringRefresh: null | (() => Promise<unknown>) = null;
let refreshes = 0;
const FOLDERS = [
  { folderId: "9000000002014", folderName: "Inbox", folderType: "Inbox", path: "/Inbox" },
  { folderId: "9000000002016", folderName: "Sent", folderType: "Sent", path: "/Sent" },
  { folderId: "9000000002015", folderName: "Drafts", folderType: "Drafts", path: "/Drafts" },
  { folderId: "9000000002018", folderName: "Spam", folderType: "Spam", path: "/Spam" },
  { folderId: "9000000002030", folderName: "Prospects", folderType: "Inbox", path: "/Prospects" },
];
let msgSeq = 1000;
const zoho = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  if (url.origin === "https://accounts.zoho.com" && url.pathname === "/oauth/v2/token" && init?.method === "POST") {
    if (url.searchParams.get("client_secret") !== CLIENT.secret || url.searchParams.get("grant_type") !== "refresh_token") return Response.json({ error: "invalid_client" });
    refreshes++;
    if (duringRefresh) { await new Promise(r => setTimeout(r, 30)); await duringRefresh(); }
    return Response.json({ access_token: `1000.access-refreshed-${refreshes}`, expires_in: 3600, api_domain: "https://www.zohoapis.com", token_type: "Bearer" });
  }
  if (url.origin === "https://mail.zoho.com" && url.pathname === `/api/accounts/${ACCOUNT}/messages` && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(["content", "encoding", "fromAddress", "mailFormat", "subject", "toAddress"]);
    expect(body).toMatchObject({ mailFormat: "plaintext", encoding: "UTF-8" });
    sent.push({ to: body.toAddress, from: body.fromAddress, subject: body.subject, content: body.content, auth });
    if (sendMode === "throw") throw new TypeError("fetch failed");
    if (sendMode === "server_error") return new Response("upstream", { status: 503 });
    if (sendMode === "unauthorized") return Response.json({ status: { code: 401, description: "Invalid OAuthToken" } }, { status: 401 });
    if (sendMode === "bad_request") return Response.json({ status: { code: 400, description: "Invalid input" } }, { status: 400 });
    if (sendMode === "no_id") return Response.json({ status: { code: 200, description: "success" }, data: {} });
    return Response.json({ status: { code: 200, description: "success" }, data: { messageId: String(++msgSeq), subject: body.subject, toAddress: body.toAddress } });
  }
  if (url.origin === "https://mail.zoho.com" && url.pathname === `/api/accounts/${ACCOUNT}/folders` && (init?.method ?? "GET") === "GET") {
    if (foldersMode === "error") return Response.json({ status: { code: 403, description: "Invalid scope" } }, { status: 403 });
    return Response.json({ status: { code: 200, description: "success" }, data: FOLDERS });
  }
  if (url.origin === "https://mail.zoho.com" && url.pathname === `/api/accounts/${ACCOUNT}/messages/view` && (init?.method ?? "GET") === "GET") {
    expect(url.searchParams.get("sortorder")).toBe("false");
    const folderId = url.searchParams.get("folderId");
    folderReads.push(folderId);
    if (inboxMode === "error") return new Response("down", { status: 500 });
    const start = Number(url.searchParams.get("start")) - 1;
    const limit = Number(url.searchParams.get("limit"));
    return Response.json({ status: { code: 200, description: "success" }, data: inbox.filter(m => m.folderId === folderId).slice(start, start + limit) });
  }
  throw new Error(`Unexpected provider request ${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
});
const inboxMessage = (from: string, subject: string, summary: string, minutesAgo = 1, folderId = "9000000002014") =>
  ({ messageId: String(++msgSeq), receivedTime: String(Date.now() - minutesAgo * 60_000), fromAddress: from, subject, summary, folderId, status: "0" });

beforeAll(async () => {
  for (const t of [...sequenceTables, ...zohoTables]) expect((await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = ${t} AND relnamespace = 'public'::regnamespace`)[0].n).toBe(0);
  for (const s of statements("docs/schema-drafts/email-sequences.sql")) await db.$executeRawUnsafe(s);
  for (const s of statements("docs/schema-drafts/zoho-mail.sql")) await db.$executeRawUnsafe(s);
  [{ id: user }] = await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles ORDER BY id LIMIT 1`;
  const emails = ["owner@alpha.example", "owner@beta.example", "owner@gamma.example", "owner@delta.example", "owner@eps.example"];
  for (const [i, id] of leadIds.entries()) await db.$executeRawUnsafe(`INSERT INTO leads (id, business_name, contact_name, email, setter_id, updated_at) VALUES ('${id}', 'Biz ${i}', 'Jo Owner', '${emails[i]}', '${user}', now())`);
  vi.stubEnv("ZOHO_OAUTH_BASE_URL", ORIGIN);
  vi.stubEnv("ZOHO_MAIL_SENDER", SENDER);
  vi.stubEnv("ZOHO_TOKEN_ENCRYPTION_KEY", KEY);
  // A verified connection as the OAuth callback stores it (expired access token forces a refresh). It was
  // authorized before the folder scope existed, as the current production connection was.
  const { seal, clientFingerprint } = await import("@/lib/zoho/config");
  const key = Buffer.from(KEY, "base64");
  await db.$executeRaw`INSERT INTO zoho_oauth_client (id, client_id, client_secret_sealed, updated_by) VALUES ('primary', ${CLIENT.id}, ${seal(key, CLIENT.secret, "client_secret")}, ${user})`;
  await db.$executeRaw`INSERT INTO zoho_mail_connection (id, state, account_id, mailbox, scopes, refresh_token_sealed, access_token_sealed, access_expires_at, client_fingerprint, connected_by, connected_at)
    VALUES ('primary', 'connected', ${ACCOUNT}, ${SENDER}, 'ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ',
      ${seal(key, "1000.refresh-synthetic", "refresh_token")}, ${seal(key, "1000.access-old", "access_token")}, now() - interval '1 minute',
      ${clientFingerprint(key, CLIENT.id, CLIENT.secret)}, ${user}, now())`;
});
afterAll(async () => {
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${[...sequenceTables].reverse().join(", ")}`);
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${zohoTables.join(", ")}`);
  await db.$executeRawUnsafe(`DELETE FROM leads WHERE id IN ('${leadIds.join("','")}')`);
  await db.$disconnect();
  vi.unstubAllEnvs();
});

it("admin preview copy, sender profile, TEST sends to the verified mailbox only, scheduler gates, mailbox stop detection", async () => {
  vi.stubGlobal("fetch", zoho);
  const { getCurrentProfile } = await import("@/lib/auth");
  const as = (role: string) => vi.mocked(getCurrentProfile).mockResolvedValue({ id: user, role } as never);
  const store = await import("@/lib/sequences/store");
  const delivery = await import("@/lib/sequences/delivery");
  const { PROMOTION_STEPS, TRIAL_TERMS } = await import("@/lib/sequences/templates");
  const { POST: profileRoute } = await import("@/app/api/sequences/sender-profile/route");
  const { POST: testRoute } = await import("@/app/api/sequences/test-send/route");
  const { GET: dispatchRoute } = await import("@/app/api/sequences/dispatch/route");
  const { POST: reviewRoute } = await import("@/app/api/sequences/mailbox-review/route");
  const req = (url: string, body: unknown, origin: string | null = ORIGIN) => new Request(`${ORIGIN}${url}`, {
    method: "POST", headers: { "content-type": "application/json", host: new URL(ORIGIN).host, ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

  // Approved copy: terms say card required and automatic billing; never "no card"/"no commitment".
  for (const step of PROMOTION_STEPS) {
    expect(step.body).toContain(TRIAL_TERMS);
    expect(step.body).toMatch(/\{\{signature_phone\}\}/); expect(step.body).toMatch(/\{\{website\}\}/); expect(step.body).toMatch(/\{\{postal_address\}\}/);
    expect(step.body).not.toMatch(/no (credit )?card|no commitment|cancel anytime|guarantee|discount|% off|offer ends/i);
  }
  expect(TRIAL_TERMS).toMatch(/30-day free trial/); expect(TRIAL_TERMS).toMatch(/card is required/); expect(TRIAL_TERMS).toMatch(/billing begins automatically when the trial ends unless you cancel before then/);
  expect(TRIAL_TERMS).toMatch(/\$97\/month/); expect(TRIAL_TERMS).toMatch(/starts at \$297\/month/); expect(TRIAL_TERMS).toMatch(/confirm the exact price with you before you sign up/);
  const v1 = await store.currentVersion();
  expect(v1.version).toBe(1);

  // Enrolled before release and before the new copy: stays on v1, never activated automatically.
  const early = await store.enroll({ leadId: leadIds[0], recipient: "owner@alpha.example", actorId: user, clientKey: randomUUID() });
  const earlyId = (early as { enrollment: { id: string } }).enrollment.id;
  const v2 = await store.publishVersion(PROMOTION_STEPS, user);
  expect(v2.version).toBe(2);
  expect(await store.getEnrollment(earlyId)).toMatchObject({ version: 1, activatedAt: null });
  expect((await db.$queryRaw<{ steps: unknown }[]>`SELECT steps FROM email_sequence_versions WHERE version = 1`)[0].steps).toEqual(v1.steps);

  // Sender profile: admin only, strict origin, validated phones. Blank phone = website number; no postal address yet.
  const blank = { action: "save", signaturePhone: "", demoPhone: "", postalAddress: "" };
  as("sales_rep");
  expect((await profileRoute(req("/api/sequences/sender-profile", blank))).status).toBe(403);
  as("admin");
  expect((await profileRoute(req("/api/sequences/sender-profile", blank, null))).status).toBe(403);
  expect((await profileRoute(req("/api/sequences/sender-profile", { ...blank, signaturePhone: "555-1234" }))).status).toBe(400);
  expect((await profileRoute(req("/api/sequences/sender-profile", { ...blank, demoPhone: "555" }))).status).toBe(400);
  expect((await profileRoute(req("/api/sequences/sender-profile", { action: "save", signaturePhone: "", postalAddress: "" }))).status).toBe(400);
  const defaults = await (await profileRoute(req("/api/sequences/sender-profile", blank))).json();
  expect(defaults.profile).toEqual({ signaturePhone: "(610) 300-3001", phoneIsDefault: true, demoPhone: null, postalAddress: null, releasedAt: null });
  const noPostal = await profileRoute(req("/api/sequences/sender-profile", { action: "release" }));
  expect(noPostal.status).toBe(409);
  expect((await noPostal.json()).error).toMatch(/postal address/);
  expect(sent).toHaveLength(0);

  // TEST send: admin + strict origin; recipient is always the verified sender; token refreshed first.
  as("sales_manager");
  expect((await testRoute(req("/api/sequences/test-send", { clientKey: randomUUID(), step: 0 }))).status).toBe(403);
  as("admin");
  expect((await testRoute(req("/api/sequences/test-send", { clientKey: randomUUID(), step: 0 }, "https://evil.example"))).status).toBe(403);
  expect((await testRoute(req("/api/sequences/test-send", { clientKey: randomUUID(), step: 0, to: "victim@example.com" }))).status).toBe(400);
  const testKey = randomUUID();
  const ok = await testRoute(req("/api/sequences/test-send", { clientKey: testKey, step: 0 }));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ status: "sent", recipient: SENDER, providerMessageId: expect.stringMatching(/^[0-9]+$/) });
  expect(refreshes).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: SENDER, from: SENDER, auth: "Zoho-oauthtoken 1000.access-refreshed-1" });
  expect(sent[0].subject).toBe(`[TEST] ${PROMOTION_STEPS[0].subject}`);
  // Self-test works before the postal address exists: a visible placeholder, default phone, no demo line.
  for (const text of ["TEST EMAIL", "Hi Alex,", "Sample Plumbing Co", TRIAL_TERMS, "Brendan\n247ROI\n(610) 300-3001\nhttps://www.get247roi.com\nbrendan@get247roi.com", delivery.TEST_POSTAL_PLACEHOLDER]) expect(sent[0].content).toContain(text);
  expect(sent[0].content).not.toMatch(/\{\{|AI voice demo/);
  // Same click retried: replayed, not resent. Another click within 30s: refused.
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: testKey, step: 0 })).toMatchObject({ status: "sent" });
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 1 })).toEqual({ status: "too_soon" });
  expect(sent).toHaveLength(1);
  const backdate = () => db.$executeRaw`UPDATE email_test_sends SET created_at = now() - interval '1 minute'`;
  // Success without a provider message id is not "sent"; 5xx/timeout unknown; 401 not sent; 400 rejected.
  for (const [mode, status] of [["no_id", "unknown"], ["server_error", "unknown"], ["throw", "unknown"], ["unauthorized", "not_sent"], ["bad_request", "rejected"]] as const) {
    await backdate(); sendMode = mode;
    expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 2 })).toEqual({ status, recipient: SENDER });
  }
  sendMode = "ok";
  expect(await db.$queryRaw`SELECT state, count(*)::int AS n FROM email_test_sends GROUP BY state ORDER BY state`).toEqual([
    { state: "not_sent", n: 1 }, { state: "rejected", n: 1 }, { state: "sent", n: 1 }, { state: "unknown", n: 3 }]);
  // Test sends never touch prospect enrollments or the prospect ledger.
  expect(await db.$queryRaw`SELECT count(*)::int AS n FROM email_sends`).toEqual([{ n: 0 }]);
  // Sender mismatch: configured mailbox differs from the verified connection.
  vi.stubEnv("ZOHO_MAIL_SENDER", "someone@get247roi.com");
  await backdate();
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 0 })).toEqual({ status: "not_ready", reason: "sender_mismatch" });
  vi.stubEnv("ZOHO_MAIL_SENDER", SENDER);

  // Postal address and demo phone saved: release still blocked because Zoho has not granted folder access,
  // but self-test keeps working and shows the demo line.
  const saved = await (await profileRoute(req("/api/sequences/sender-profile", { action: "save", signaturePhone: "+1 610-300-3001", demoPhone: "717.555.0142", postalAddress: "123 Main St, Lancaster, PA 17601" }))).json();
  expect(saved.profile).toEqual({ signaturePhone: "(610) 300-3001", phoneIsDefault: false, demoPhone: "(717) 555-0142", postalAddress: "123 Main St, Lancaster, PA 17601", releasedAt: null });
  const noScope = await profileRoute(req("/api/sequences/sender-profile", { action: "release" }));
  expect(noScope.status).toBe(409);
  expect((await noScope.json()).error).toMatch(/folder access.*Reconnect Zoho Mail/);
  expect(folderReads).toEqual([]);
  await backdate();
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 0 })).toMatchObject({ status: "sent", recipient: SENDER });
  expect(sent.at(-1)!.to).toBe(SENDER);
  for (const text of ["Call (717) 555-0142 to try our AI voice demo.", "123 Main St, Lancaster, PA 17601"]) expect(sent.at(-1)!.content).toContain(text);
  expect(sent.at(-1)!.content).not.toMatch(/text you|automatic(ally)? (text|sms)|demo by text/i);
  await backdate();
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 2 })).toMatchObject({ status: "sent" });
  expect(sent.at(-1)!.content).toContain("You can also call (717) 555-0142 to try our AI voice demo.");
  await backdate();
  expect(await delivery.sendTestEmail({ actorId: user, clientKey: randomUUID(), step: 1 })).toMatchObject({ status: "sent" });
  expect(sent.at(-1)!.content).not.toContain("demo");
  expect(await db.$queryRaw`SELECT DISTINCT recipient FROM email_test_sends`).toEqual([{ recipient: SENDER }]);

  // Scheduler endpoint: secret required.
  const run = (auth?: string) => dispatchRoute(new Request(`${ORIGIN}/api/sequences/dispatch`, { headers: auth ? { authorization: auth } : {} }));
  expect((await run(`Bearer ${DISPATCH_SECRET}`)).status).toBe(503);
  vi.stubEnv("EMAIL_DISPATCH_SECRET", DISPATCH_SECRET);
  expect((await run()).status).toBe(401);
  expect((await run(`Bearer ${DISPATCH_SECRET}x`)).status).toBe(401);
  expect(await (await run(`Bearer ${DISPATCH_SECRET}`)).json()).toEqual({ status: "held", reason: "not_released" });

  expect(await delivery.runDueDispatch()).toEqual({ status: "held", reason: "not_released" });

  // Reconnected with folder access. A failing folder listing still blocks release; then every incoming
  // folder (Inbox, Spam, custom) is read by explicit folderId — never Sent/Drafts, never without folderId.
  await db.$executeRaw`UPDATE zoho_mail_connection SET scopes = scopes || ',ZohoMail.folders.READ'`;
  foldersMode = "error";
  const foldersDown = await profileRoute(req("/api/sequences/sender-profile", { action: "release" }));
  expect(foldersDown.status).toBe(409);
  expect((await foldersDown.json()).error).toMatch(/mailbox check did not complete \(folders http 403\)/);
  foldersMode = "ok";
  const released = await profileRoute(req("/api/sequences/sender-profile", { action: "release" }));
  expect(released.status).toBe(200);
  expect([...new Set(folderReads)].sort()).toEqual(["9000000002014", "9000000002018", "9000000002030"]);
  expect(await db.$queryRaw`SELECT folders_scanned FROM email_mailbox_sync`).toEqual([{ folders_scanned: 3 }]);
  const sentBefore = sent.length;
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(sent.length).toBe(sentBefore);

  // Enrolled after release (explicit button click): activated, sent with v2 copy after a mailbox sync.
  const b = await store.enroll({ leadId: leadIds[1], recipient: "owner@beta.example", actorId: user, clientKey: randomUUID() });
  const bId = (b as { enrollment: { id: string; activatedAt: string | null; version: number } }).enrollment;
  expect(bId).toMatchObject({ activatedAt: expect.any(String), version: 2 });
  const first = await delivery.runDueDispatch();
  expect(first).toMatchObject({ status: "ran", sync: { ok: true }, results: [{ id: bId.id, result: { status: "sent" } }] });
  expect(sent.at(-1)).toMatchObject({ to: "owner@beta.example", from: SENDER, subject: PROMOTION_STEPS[0].subject });
  expect(sent.at(-1)!.content).toContain("Hi Jo,"); expect(sent.at(-1)!.content).toContain(TRIAL_TERMS); expect(sent.at(-1)!.content).not.toContain("TEST");
  expect(sent.at(-1)!.content).toContain("Call (717) 555-0142 to try our AI voice demo."); expect(sent.at(-1)!.content).toContain("123 Main St, Lancaster, PA 17601");
  expect(await db.$queryRaw`SELECT state, provider_message_id ~ '^[0-9]+$' AS id_ok FROM email_sends WHERE enrollment_id = ${bId.id}::uuid`).toEqual([{ state: "sent", id_ok: true }]);
  // Not due again: nothing more sent.
  const count = sent.length;
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(sent.length).toBe(count);

  // Mailbox sync failure holds everything.
  const c = await store.enroll({ leadId: leadIds[2], recipient: "owner@gamma.example", actorId: user, clientKey: randomUUID() });
  const cId = (c as { enrollment: { id: string } }).enrollment.id;
  inboxMode = "error";
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "held", reason: "mailbox_sync_failed" });
  inboxMode = "ok";
  expect(sent.length).toBe(count);

  // Older mail from gamma (before it was enrolled) is not a reply to the sequence.
  await store.transition(cId, "pause");
  inbox = [inboxMessage("owner@gamma.example", "Quote request", "Can you send me a quote for the website?", 90)];
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(await store.getEnrollment(cId)).toMatchObject({ state: "paused", stopReason: null });
  await store.transition(cId, "resume");
  // Reply from gamma (in a custom folder) arrives after enrollment, before its first send: stopped, never
  // sent. Quoted footer is not an opt-out.
  inbox = [inboxMessage("Jo Owner <Owner@Gamma.example>", "Re: missed-call text-back", "Sounds interesting, call me Tuesday. On Fri, 16 Oct 2026 Brendan wrote - Reply \"unsubscribe\" and we won't email you again.", -0.05, "9000000002030"), ...inbox];
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(await store.getEnrollment(cId)).toMatchObject({ state: "stopped", stopReason: "reply" });
  expect(await db.$queryRaw`SELECT count(*)::int AS n FROM email_suppressions WHERE recipient = 'owner@gamma.example'`).toEqual([{ n: 0 }]);

  // Opt-out from beta suppresses it even though it is dated before beta's enrollment; bounce (in Spam) naming delta suppresses delta.
  const d = await store.enroll({ leadId: leadIds[3], recipient: "owner@delta.example", actorId: user, clientKey: randomUUID() });
  const dId = (d as { enrollment: { id: string } }).enrollment.id;
  inbox = [
    inboxMessage("owner@beta.example", "Re: The info you asked for", "Please unsubscribe me", 120),
    inboxMessage("MAILER-DAEMON@mx.zoho.com", "Undelivered Mail Returned to Sender", "Delivery to owner@delta.example failed permanently.", -0.05, "9000000002018"),
    ...inbox,
  ];
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(await store.getEnrollment(bId.id)).toMatchObject({ state: "stopped", stopReason: "opt_out" });
  expect(await store.getEnrollment(dId)).toMatchObject({ state: "stopped", stopReason: "bounce" });
  expect(await db.$queryRaw`SELECT recipient, reason FROM email_suppressions ORDER BY recipient`).toEqual([{ recipient: "owner@beta.example", reason: "opt_out" }, { recipient: "owner@delta.example", reason: "bounce" }]);
  expect(sent.length).toBe(count);

  // Unattributable bounce holds delivery until an admin marks it reviewed.
  const e = await store.enroll({ leadId: leadIds[4], recipient: "owner@eps.example", actorId: user, clientKey: randomUUID() });
  const eId = (e as { enrollment: { id: string } }).enrollment.id;
  const mystery = inboxMessage("postmaster@other.example", "Delivery Status Notification (Failure)", "A message could not be delivered.");
  inbox = [mystery, ...inbox];
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "held", reason: "mailbox_needs_review" });
  expect(sent.length).toBe(count);
  as("sales_rep");
  expect((await reviewRoute(req("/api/sequences/mailbox-review", { providerMessageId: mystery.messageId }))).status).toBe(403);
  as("admin");
  expect((await reviewRoute(req("/api/sequences/mailbox-review", { providerMessageId: mystery.messageId }))).status).toBe(200);

  // Missing postal address holds delivery; losing the folder scope holds delivery.
  await db.$executeRaw`UPDATE email_sender_profile SET postal_address = NULL`;
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "held", reason: "profile_incomplete" });
  await db.$executeRaw`UPDATE email_sender_profile SET postal_address = '123 Main St, Lancaster, PA 17601'`;
  await db.$executeRaw`UPDATE zoho_mail_connection SET scopes = 'ZohoMail.accounts.READ,ZohoMail.messages.CREATE,ZohoMail.messages.READ'`;
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "held", reason: "mailbox_sync_failed", sync: { ok: false, reason: "folder_scope_missing" } });
  await db.$executeRaw`UPDATE zoho_mail_connection SET scopes = scopes || ',ZohoMail.folders.READ'`;
  expect(sent.length).toBe(count);

  // Unknown provider outcome: held, not retried, batch stops.
  sendMode = "server_error";
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [{ id: eId, result: { status: "unknown" } }] });
  sendMode = "ok";
  await db.$executeRaw`UPDATE email_enrollments SET next_due_at = now() - interval '1 minute' WHERE id = ${eId}::uuid`;
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [{ id: eId, result: { status: "held", ledger: "unknown" } }] });
  await db.$executeRaw`UPDATE email_enrollments SET next_due_at = NULL WHERE id = ${eId}::uuid`;
  const afterUnknown = sent.length;

  // Pause after enrollment: not sent. Early enrollment activated explicitly: sent with its own v1 copy.
  expect(await store.transition(earlyId, "activate", user)).toMatchObject({ activatedAt: expect.any(String), version: 1 });
  expect(await store.transition(earlyId, "pause")).toMatchObject({ state: "paused" });
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [] });
  expect(await store.transition(earlyId, "resume")).toMatchObject({ state: "active" });
  expect(await delivery.runDueDispatch()).toMatchObject({ status: "ran", results: [{ id: earlyId, result: { status: "sent" } }] });
  expect(sent.length).toBe(afterUnknown + 1);
  expect(sent.at(-1)!.subject).toBe(v1.steps[0].subject);

  // Changes after the claim — during a slow token refresh, right before transport — send nothing.
  const { zohoEmailSender } = await import("@/lib/zoho/sender");
  const transport = zohoEmailSender(delivery.identityFor(await delivery.senderProfile(), SENDER));
  const [{ role: originalRole }] = await db.$queryRaw<{ role: string }[]>`SELECT role::text AS role FROM profiles WHERE id = ${user}::uuid`;
  const gamma = leadIds[2];
  const cases: { name: string; change: () => Promise<unknown>; undo: () => Promise<unknown>; reason: string; state: string }[] = [
    { name: "DNC", change: () => db.$executeRaw`UPDATE leads SET sdr_status = 'dnc' WHERE id = ${gamma}`, undo: () => db.$executeRaw`UPDATE leads SET sdr_status = 'no_contact' WHERE id = ${gamma}`, reason: "lead_ineligible", state: "stopped" },
    { name: "trashed", change: () => db.$executeRaw`UPDATE leads SET segment = 'trashed' WHERE id = ${gamma}`, undo: () => db.$executeRaw`UPDATE leads SET segment = 'active' WHERE id = ${gamma}`, reason: "lead_ineligible", state: "stopped" },
    { name: "email changed", change: () => db.$executeRaw`UPDATE leads SET email = 'new@gamma.example' WHERE id = ${gamma}`, undo: () => db.$executeRaw`UPDATE leads SET email = 'owner@gamma.example' WHERE id = ${gamma}`, reason: "lead_ineligible", state: "stopped" },
    { name: "reassigned", change: async () => { await db.$executeRawUnsafe(`UPDATE profiles SET role = 'sales_rep' WHERE id = '${user}'`); await db.$executeRaw`UPDATE leads SET setter_id = NULL WHERE id = ${gamma}`; },
      undo: async () => { await db.$executeRawUnsafe(`UPDATE profiles SET role = '${originalRole}' WHERE id = '${user}'`); await db.$executeRaw`UPDATE leads SET setter_id = ${user}::uuid WHERE id = ${gamma}`; }, reason: "assignment_changed", state: "stopped" },
    { name: "suppressed", change: () => db.$executeRaw`INSERT INTO email_suppressions (recipient, reason) VALUES ('owner@gamma.example', 'opt_out')`, undo: () => db.$executeRaw`DELETE FROM email_suppressions WHERE recipient = 'owner@gamma.example'`, reason: "opt_out", state: "stopped" },
    { name: "paused", change: () => db.$executeRaw`UPDATE email_enrollments SET state = 'paused' WHERE recipient = 'owner@gamma.example' AND state = 'active'`, undo: async () => undefined, reason: "not_active", state: "paused" },
    { name: "global hold", change: () => db.$executeRaw`UPDATE email_sender_profile SET delivery_released_at = NULL`, undo: () => db.$executeRaw`UPDATE email_sender_profile SET delivery_released_at = now()`, reason: "delivery_held", state: "active" },
  ];
  try {
    for (const c of cases) {
      const enrolled = await store.enroll({ leadId: gamma, recipient: "owner@gamma.example", actorId: user, clientKey: randomUUID() });
      const id = (enrolled as { enrollment: { id: string } }).enrollment.id;
      await db.$executeRaw`UPDATE zoho_mail_connection SET access_expires_at = now() - interval '1 minute'`;
      const before = sent.length;
      const refreshed = refreshes;
      duringRefresh = c.change;
      const result = await store.dispatchEnrollment(id, transport);
      duringRefresh = null;
      expect({ name: c.name, result }).toEqual({ name: c.name, result: { status: "not_sent", reason: c.reason } });
      expect(refreshes).toBe(refreshed + 1);
      expect(sent.length).toBe(before);
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM email_sends WHERE enrollment_id = ${id}::uuid`).toEqual([{ n: 0 }]);
      expect(await store.getEnrollment(id)).toMatchObject({ state: c.state, ...(c.state === "stopped" ? { stopReason: c.reason } : {}) });
      await c.undo();
      if (c.state !== "stopped") await store.transition(id, "remove");
    }
    // The same checks run at claim time: DNC before dispatch stops without a claim or token use.
    const enrolled = await store.enroll({ leadId: gamma, recipient: "owner@gamma.example", actorId: user, clientKey: randomUUID() });
    const id = (enrolled as { enrollment: { id: string } }).enrollment.id;
    await db.$executeRaw`UPDATE leads SET sdr_status = 'dnc' WHERE id = ${gamma}`;
    const refreshed = refreshes;
    expect(await store.dispatchEnrollment(id, transport)).toEqual({ status: "ineligible", reason: "lead_ineligible" });
    expect(refreshes).toBe(refreshed);
    expect(await store.getEnrollment(id)).toMatchObject({ state: "stopped", stopReason: "lead_ineligible" });
    expect(sent.length).toBe(afterUnknown + 1);
  } finally {
    duringRefresh = null;
    await db.$executeRawUnsafe(`UPDATE profiles SET role = '${originalRole}' WHERE id = '${user}'`);
    await db.$executeRaw`UPDATE leads SET sdr_status = 'no_contact' WHERE id = ${gamma}`;
  }

  // Hold closes delivery immediately.
  expect((await profileRoute(req("/api/sequences/sender-profile", { action: "hold" }))).status).toBe(200);
  expect(await delivery.runDueDispatch()).toEqual({ status: "held", reason: "not_released" });

  // Every provider call went to the documented Zoho endpoints only.
  for (const [input] of zoho.mock.calls) expect(["https://accounts.zoho.com", "https://mail.zoho.com"]).toContain(new URL(String(input)).origin);
  vi.unstubAllGlobals();
});
