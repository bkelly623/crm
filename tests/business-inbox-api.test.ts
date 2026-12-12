import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ profile: vi.fn(), claim: vi.fn(), finish: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/sms/business-store", () => ({ prismaSendStore: { claim: m.claim, finish: m.finish } }));
import { GET as getConversations } from "@/app/api/inbox/business/conversations/route";
import { GET as getMessages } from "@/app/api/inbox/business/messages/route";
import { POST as postSend } from "@/app/api/inbox/business/send/route";
import { BUSINESS_NUMBER, businessSmsConfig, businessSendCapability, consentFromText, normalizeRecipient } from "@/lib/sms/business-config";
import { decodeCursor, encodeCursor, fetchHistory, normalizeMessage } from "@/lib/sms/business-twilio";
import { sendBusinessSms, sendSchema, type SendRow, type SendStore } from "@/lib/sms/business-send";

const SID = "AC" + "1".repeat(32);
const TOKEN = "t".repeat(32);
const REMOTE = "+12025550123";
const admin = { id: "11111111-1111-4111-8111-111111111111", role: "admin" };
const rep = { id: "22222222-2222-4222-8222-222222222222", role: "sales_rep" };
const REQ = "33333333-3333-4333-8333-333333333333";
const REQ2 = "44444444-4444-4444-8444-444444444444";
const hex = (n: number) => n.toString(16).padStart(32, "0");

type Fake = { sid: string; from: string; to: string; body: string; at: number; status?: string; error_code?: number | null; error_message?: string | null };
const rfc = (ms: number) => new Date(ms).toUTCString();
const raw = (f: Fake) => ({ sid: f.sid, from: f.from, to: f.to, body: f.body, date_sent: rfc(f.at), date_created: rfc(f.at), status: f.status ?? "delivered", error_code: f.error_code ?? null, error_message: f.error_message ?? null, num_media: "0", num_segments: "1", direction: f.from === BUSINESS_NUMBER ? "outbound-api" : "inbound" });

// A stand-in for the provider: filters, pages with next_page_uri, records every call. Never touches the network.
function provider(messages: Fake[], opts: { postStatus?: number; postBody?: unknown; postThrows?: boolean; getStatus?: number; nextUri?: (uri: string) => string } = {}) {
  const calls: { method: string; url: string; body?: string; auth?: string }[] = [];
  const impl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body as string | undefined, auth: (init.headers as Record<string, string> | undefined)?.Authorization });
    if (method === "POST") {
      if (opts.postThrows) throw new Error("socket hang up");
      return new Response(JSON.stringify(opts.postBody ?? { sid: "SM" + hex(999), status: "queued" }), { status: opts.postStatus ?? 201 });
    }
    if (opts.getStatus) return new Response("{}", { status: opts.getStatus });
    const u = new URL(url);
    const size = Number(u.searchParams.get("PageSize") ?? 50);
    const page = Number(u.searchParams.get("Page") ?? 0);
    const from = u.searchParams.get("From"), to = u.searchParams.get("To");
    const rows = messages.filter(f => (!from || f.from === from) && (!to || f.to === to)).sort((a, b) => b.at - a.at || (a.sid < b.sid ? 1 : -1));
    const slice = rows.slice(page * size, page * size + size);
    const more = (page + 1) * size < rows.length;
    const nu = more ? `/2010-04-01/Accounts/${SID}/Messages.json?${new URLSearchParams([...(from ? [["From", from]] : []), ...(to ? [["To", to]] : []), ["PageSize", String(size)], ["Page", String(page + 1)], ["PageToken", "PA" + "a".repeat(32)]] as [string, string][])}` : null;
    return new Response(JSON.stringify({ messages: slice.map(raw), next_page_uri: nu && opts.nextUri ? opts.nextUri(nu) : nu }), { status: 200 });
  });
  return { impl, calls, posts: () => calls.filter(c => c.method === "POST"), gets: () => calls.filter(c => c.method === "GET") };
}
const inbound = (n: number, at: number, body = `in ${n}`, from = REMOTE): Fake => ({ sid: "SM" + hex(n), from, to: BUSINESS_NUMBER, body, at });
const outbound = (n: number, at: number, body = `out ${n}`, to = REMOTE): Fake => ({ sid: "SM" + hex(n), from: BUSINESS_NUMBER, to, body, at });
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

// In-memory ledger with the same contract as the SQL claim; the awaits let concurrent claims interleave.
function memoryStore() {
  const rows = new Map<string, SendRow>();
  let lock: Promise<unknown> = Promise.resolve();
  const store: SendStore = {
    claim: input => { const run = lock.then(async () => {
      await Promise.resolve();
      const existing = rows.get(input.requestId);
      if (existing) return { kind: "existing" as const, row: existing };
      if ([...rows.values()].some(r => r.recipient === input.recipient && r.body === input.body && (r.status === "pending" || r.status === "unknown"))) return { kind: "blocked" as const };
      rows.set(input.requestId, { ...input, status: "pending", providerSid: null, error: null });
      return { kind: "claimed" as const };
    }); lock = run.catch(() => undefined); return run; },
    finish: async (id, status, detail) => { const r = rows.get(id); if (r && r.status === "pending") rows.set(id, { ...r, status, providerSid: detail.sid ?? null, error: detail.error ?? null }); },
  };
  return { rows, store };
}
const config = businessSmsConfig({ BUSINESS_SMS_TWILIO_ACCOUNT_SID: SID, BUSINESS_SMS_TWILIO_AUTH_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv)!;
const input = (over: Record<string, unknown> = {}) => sendSchema.parse({ requestId: REQ, to: REMOTE, body: "Hello there", confirmed: true, ...over });

describe("config", () => {
  it("needs both credentials, fixes the sender, and disables sending without them", () => {
    expect(config).toEqual({ accountSid: SID, authToken: TOKEN, number: "+16103003001" });
    for (const env of [{}, { BUSINESS_SMS_TWILIO_ACCOUNT_SID: SID }, { BUSINESS_SMS_TWILIO_AUTH_TOKEN: TOKEN }, { BUSINESS_SMS_TWILIO_ACCOUNT_SID: "nope", BUSINESS_SMS_TWILIO_AUTH_TOKEN: TOKEN }])
      expect(businessSmsConfig(env as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(businessSendCapability(null)).toMatchObject({ enabled: false, reason: expect.stringContaining("not configured") });
    expect(businessSendCapability(config)).toEqual({ enabled: true });
  });
  it("matches keywords exactly and normalizes typed numbers", () => {
    expect(consentFromText(" stop ")).toBe("opted_out");
    expect(consentFromText("Start")).toBe("opted_in");
    for (const t of ["please stop", "STOP!", "stop it", "hello"]) expect(consentFromText(t)).toBeNull();
    expect(normalizeRecipient("(202) 555-0123")).toBe("+12025550123");
    expect(normalizeRecipient("+1 202 555 0123")).toBe("+12025550123");
    expect(normalizeRecipient("1-202-555-0123")).toBe("+12025550123");
    for (const bad of ["", "abc", "12345", "+0123456789"]) expect(normalizeRecipient(bad)).toBeNull();
  });
});

describe("provider history", () => {
  it("normalizes inbound and outbound with sid, direction, full body, time, status, error, sender and recipient", () => {
    const long = "x".repeat(1500);
    const out = normalizeMessage({ ...raw(outbound(1, T0, long, REMOTE)), status: "undelivered", error_code: 30007, error_message: "Carrier violation" });
    expect(out).toMatchObject({ sid: "SM" + hex(1), direction: "outbound", from: BUSINESS_NUMBER, to: REMOTE, body: long, status: "undelivered", errorCode: 30007, errorMessage: "Carrier violation", at: new Date(T0).toISOString() });
    expect(normalizeMessage(raw(inbound(2, T0)))).toMatchObject({ direction: "inbound", from: REMOTE, to: BUSINESS_NUMBER });
    expect(() => normalizeMessage(raw({ sid: "SM" + hex(3), from: "+12025550001", to: "+12025550002", body: "x", at: T0 }))).toThrow();
    expect(() => normalizeMessage({ ...raw(inbound(4, T0)), sid: "bad" })).toThrow();
  });

  it("merges both directions newest-first, scopes every query to the owned number, and pages without gaps or duplicates", async () => {
    const all: Fake[] = [];
    for (let i = 0; i < 70; i++) all.push(inbound(i + 1, T0 + i * 2000));
    for (let i = 0; i < 70; i++) all.push(outbound(i + 101, T0 + i * 2000 + 1000));
    all.push(inbound(500, T0, "other party", "+12025550999"), outbound(501, T0, "other party out", "+12025550999"));
    const p = provider(all);
    const seen: string[] = [];
    let cursor = null as ReturnType<typeof decodeCursor>;
    for (let i = 0; i < 10; i++) {
      const page = await fetchHistory(config, { remote: REMOTE, cursor: cursor === "invalid" ? null : cursor, limit: 50 }, p.impl);
      seen.push(...page.messages.map(x => x.sid));
      if (!page.next) { cursor = null; break; }
      cursor = decodeCursor(encodeCursor(page.next));
      expect(cursor).not.toBe("invalid");
    }
    expect(seen).toHaveLength(140);
    expect(new Set(seen).size).toBe(140);
    expect(seen).not.toContain("SM" + hex(500));
    const order = [...all.filter(f => f.body !== "other party" && f.body !== "other party out")].sort((a, b) => b.at - a.at).map(f => f.sid);
    expect(seen).toEqual(order);
    for (const c of p.calls) {
      const u = new URL(c.url);
      expect(c.method).toBe("GET");
      expect(u.origin + u.pathname).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
      const inboundQ = u.searchParams.get("To") === BUSINESS_NUMBER && u.searchParams.get("From") === REMOTE;
      const outboundQ = u.searchParams.get("From") === BUSINESS_NUMBER && u.searchParams.get("To") === REMOTE;
      expect(inboundQ || outboundQ).toBe(true);
    }
  });

  it("is honest about truncation: next stays set while older messages exist and clears at the end", async () => {
    const p = provider(Array.from({ length: 120 }, (_, i) => inbound(i + 1, T0 + i * 1000)));
    const first = await fetchHistory(config, { remote: REMOTE, cursor: null, limit: 50 }, p.impl);
    expect(first.messages).toHaveLength(50);
    expect(first.next).not.toBeNull();
    const short = provider([inbound(1, T0)]);
    expect(await fetchHistory(config, { remote: REMOTE, cursor: null }, short.impl)).toMatchObject({ messages: [expect.anything()], next: null });
  });

  it("rejects forged cursors and refuses a provider next page that points elsewhere", async () => {
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of ["!!", forge({ in: "done" }), forge({ in: "done", out: "done", url: "https://evil.example" }), forge({ in: { page: 1, token: "https://evil.example", skip: 0 }, out: "done" }), forge({ in: { page: 1, token: null, skip: 999 }, out: "done" }), forge({ in: { page: 1, token: null, skip: 0, uri: "x" }, out: "done" })])
      expect(decodeCursor(bad)).toBe("invalid");
    expect(decodeCursor(forge({ in: "done", out: "done" }))).toEqual({ in: "done", out: "done" });
    const msgs = Array.from({ length: 60 }, (_, i) => inbound(i + 1, T0 + i * 1000));
    for (const mutate of [(u: string) => `https://evil.example${u}`, (u: string) => u.replace(SID, "AC" + "2".repeat(32)), (u: string) => u.replace(REMOTE.replace("+", "%2B"), "%2B12025550999"), (u: string) => u + "&From=%2B16103003001"]) {
      const p = provider(msgs, { nextUri: mutate });
      await expect(fetchHistory(config, { remote: REMOTE, cursor: null, limit: 100 }, p.impl)).rejects.toThrow();
      expect(p.calls.every(c => c.url.startsWith(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json?`))).toBe(true);
    }
  });
});

const get = (path: string) => new Request(`http://localhost${path}`);
const stubEnv = () => { vi.stubEnv("BUSINESS_SMS_TWILIO_ACCOUNT_SID", SID); vi.stubEnv("BUSINESS_SMS_TWILIO_AUTH_TOKEN", TOKEN); };
const sendReq = (body: unknown, headers: Record<string, string> = { origin: "http://localhost", host: "localhost" }) => new Request("http://localhost/api/inbox/business/send", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("read routes", () => {
  beforeEach(() => { vi.clearAllMocks(); m.profile.mockResolvedValue(admin); stubEnv(); });

  it("are admin-only: 401 anonymous, 403 non-admin, and never contact the provider when denied", async () => {
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    m.profile.mockResolvedValueOnce(null);
    expect((await getConversations(get("/api/inbox/business/conversations"))).status).toBe(401);
    m.profile.mockResolvedValueOnce(rep);
    expect((await getConversations(get("/api/inbox/business/conversations"))).status).toBe(403);
    m.profile.mockResolvedValueOnce(rep);
    expect((await getMessages(get(`/api/inbox/business/messages?remote=${encodeURIComponent(REMOTE)}`))).status).toBe(403);
    expect(p.impl).not.toHaveBeenCalled();
  });

  it("GET paths only issue GET provider requests, expose no credentials, and report the manual-only state", async () => {
    const p = provider([inbound(1, T0, "hi"), outbound(2, T0 + 1000, "reply"), inbound(3, T0 + 2000, "yo", "+12025550999")]); vi.stubGlobal("fetch", p.impl);
    const list = await getConversations(get("/api/inbox/business/conversations"));
    const listBody = await list.json();
    expect(list.status).toBe(200);
    expect(listBody).toMatchObject({ number: BUSINESS_NUMBER, automation: "Automation off — manual only", send: { enabled: true }, configured: true, next: null });
    expect(listBody.parties.map((x: { remote: string }) => x.remote).sort()).toEqual(["+12025550123", "+12025550999"]);
    const thread = await getMessages(get(`/api/inbox/business/messages?remote=${encodeURIComponent(REMOTE)}`));
    const body = await thread.json();
    expect(body.messages.map((x: { body: string; direction: string }) => `${x.direction}:${x.body}`)).toEqual(["outbound:reply", "inbound:hi"]);
    expect(p.posts()).toHaveLength(0);
    expect(p.gets().length).toBeGreaterThan(0);
    const text = JSON.stringify([listBody, body]);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(SID);
    expect(m.claim).not.toHaveBeenCalled();
  });

  it("reports unavailable instead of reading when credentials are missing, and surfaces provider errors", async () => {
    vi.unstubAllEnvs();
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    const res = await getConversations(get("/api/inbox/business/conversations"));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ configured: false, send: { enabled: false } });
    expect(p.impl).not.toHaveBeenCalled();
    stubEnv();
    const failing = provider([], { getStatus: 500 }); vi.stubGlobal("fetch", failing.impl);
    const bad = await getMessages(get(`/api/inbox/business/messages?remote=${encodeURIComponent(REMOTE)}`));
    expect(bad.status).toBe(502);
    expect((await bad.json()).error).toContain("Could not read provider history");
  });

  it("denies arbitrary sender/account/url/query injection and bad numbers/cursors", async () => {
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    const r = encodeURIComponent(REMOTE);
    for (const path of [
      `/api/inbox/business/messages?remote=${r}&from=%2B12025550000`, `/api/inbox/business/messages?remote=${r}&accountSid=AC${"2".repeat(32)}`,
      `/api/inbox/business/messages?remote=${r}&url=https://evil.example`, `/api/inbox/business/messages?remote=${r}&remote=${r}`,
      `/api/inbox/business/conversations?sender=%2B12025550000`, `/api/inbox/business/conversations?PageSize=1000`,
      "/api/inbox/business/messages", `/api/inbox/business/messages?remote=${encodeURIComponent(BUSINESS_NUMBER)}`, "/api/inbox/business/messages?remote=2025550123",
      `/api/inbox/business/messages?remote=${r}&cursor=not-a-cursor`, `/api/inbox/business/conversations?cursor=${encodeURIComponent("https://evil.example")}`,
    ]) {
      const res = await (path.includes("conversations") ? getConversations : getMessages)(get(path));
      expect(res.status, path).toBe(400);
    }
    expect(p.impl).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  it("posts exactly the fixed sender, the validated recipient and the exact body after STOP precheck", async () => {
    const p = provider([inbound(1, T0, "thanks")]);
    const { store, rows } = memoryStore();
    const res = await sendBusinessSms({ config, store, fetchImpl: p.impl }, admin, input({ body: "Hello there\nsecond line" }));
    expect(res).toMatchObject({ status: 200, body: { state: "sent", sid: "SM" + hex(999), from: BUSINESS_NUMBER, to: REMOTE } });
    expect(p.posts()).toHaveLength(1);
    const post = p.posts()[0];
    expect(post.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
    expect(Object.fromEntries(new URLSearchParams(post.body))).toEqual({ From: "+16103003001", To: REMOTE, Body: "Hello there\nsecond line" });
    expect(rows.get(REQ)).toMatchObject({ status: "sent", providerSid: "SM" + hex(999), actorId: admin.id });
    // The precheck is read-only and came first.
    expect(p.calls[0].method).toBe("GET");
  });

  it("validates input strictly: E.164, length, confirmation, and no unknown fields such as from/accountSid/url", () => {
    const ok = { requestId: REQ, to: REMOTE, body: "hi", confirmed: true };
    expect(sendSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ to: "2025550123" }, { to: "+0123" }, { to: "+1202555012345678" }, { body: "" }, { body: "   " }, { body: "x".repeat(1601) }, { requestId: "abc" }, { confirmed: false }, { confirmed: undefined }, { from: "+12025550000" }, { accountSid: SID }, { url: "https://evil" }, { statusCallback: "https://evil" }])
      expect(sendSchema.safeParse({ ...ok, ...bad }).success, JSON.stringify(bad)).toBe(false);
    expect(sendSchema.safeParse({ ...ok, body: "x".repeat(1600) }).success).toBe(true);
  });

  it("a repeated request id never creates another provider POST and replays the stored result", async () => {
    const p = provider([]);
    const { store } = memoryStore();
    const deps = { config, store, fetchImpl: p.impl };
    expect((await sendBusinessSms(deps, admin, input())).status).toBe(200);
    const again = await sendBusinessSms(deps, admin, input());
    expect(again).toMatchObject({ status: 200, body: { state: "sent", replay: true, sid: "SM" + hex(999) } });
    expect(p.posts()).toHaveLength(1);
  });

  it("concurrent claims of one request id yield exactly one POST", async () => {
    const p = provider([]);
    const { store } = memoryStore();
    const results = await Promise.all(Array.from({ length: 8 }, () => sendBusinessSms({ config, store, fetchImpl: p.impl }, admin, input())));
    expect(p.posts()).toHaveLength(1);
    expect(results.filter(r => r.body.state === "sent" && !r.body.replay)).toHaveLength(1);
    for (const r of results) expect(["sent", "pending"]).toContain(r.body.state);
  });

  it("rejects a reused request id with a different payload or actor, with no POST", async () => {
    const p = provider([]);
    const { store } = memoryStore();
    const deps = { config, store, fetchImpl: p.impl };
    await sendBusinessSms(deps, admin, input());
    for (const [actor, over] of [[admin, { body: "different" }], [admin, { to: "+12025550999" }], [{ id: rep.id }, {}]] as const) {
      const res = await sendBusinessSms(deps, actor, input(over));
      expect(res.status).toBe(409);
      expect(res.body.state).toBe("rejected");
    }
    expect(p.posts()).toHaveLength(1);
  });

  it("an unknown outcome (timeout, network, 5xx, 408) is not retried, surfaced clearly, and blocks the same text", async () => {
    for (const opts of [{ postThrows: true }, { postStatus: 503, postBody: { message: "down" } }, { postStatus: 408, postBody: { message: "timeout" } }, { postStatus: 200, postBody: {} }]) {
      const p = provider([], opts);
      const { store, rows } = memoryStore();
      const deps = { config, store, fetchImpl: p.impl };
      const res = await sendBusinessSms(deps, admin, input());
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ state: "unknown", error: expect.stringContaining("may or may not have been sent") });
      expect(rows.get(REQ)?.status).toBe("unknown");
      const same = await sendBusinessSms(deps, admin, input());
      expect(same).toMatchObject({ status: 409, body: { state: "unknown", replay: true } });
      const fresh = await sendBusinessSms(deps, admin, input({ requestId: REQ2 }));
      expect(fresh).toMatchObject({ status: 409, body: { state: "unknown" } });
      expect(p.posts()).toHaveLength(1);
    }
  });

  it("surfaces provider rejections, including opt-out error 21610, and never retries or overrides them", async () => {
    const p = provider([], { postStatus: 400, postBody: { code: 21610, message: "Attempt to send to unsubscribed recipient" } });
    const { store, rows } = memoryStore();
    const res = await sendBusinessSms({ config, store, fetchImpl: p.impl }, admin, input());
    expect(res).toMatchObject({ status: 422, body: { state: "failed", error: expect.stringContaining("21610") } });
    expect(rows.get(REQ)?.status).toBe("failed");
    await sendBusinessSms({ config, store, fetchImpl: p.impl }, admin, input());
    expect(p.posts()).toHaveLength(1);
  });

  it("refuses when the latest keyword is STOP, allows after START, and ignores older STOPs", async () => {
    const stop = provider([inbound(1, T0, "hello"), inbound(2, T0 + 1000, " stop "), inbound(3, T0 + 2000, "ok")]);
    const a = memoryStore();
    const refused = await sendBusinessSms({ config, store: a.store, fetchImpl: stop.impl }, admin, input());
    expect(refused).toMatchObject({ status: 409, body: { state: "failed", error: expect.stringContaining("STOP") } });
    expect(stop.posts()).toHaveLength(0);
    const start = provider([inbound(1, T0, "STOP"), inbound(2, T0 + 1000, "START")]);
    const b = memoryStore();
    expect((await sendBusinessSms({ config, store: b.store, fetchImpl: start.impl }, admin, input())).status).toBe(200);
    expect(start.posts()).toHaveLength(1);
    // STOP found on an older page still counts.
    const many = provider([inbound(1, T0, "STOP"), ...Array.from({ length: 250 }, (_, i) => inbound(i + 2, T0 + (i + 1) * 1000, "chat"))]);
    const c = memoryStore();
    expect((await sendBusinessSms({ config, store: c.store, fetchImpl: many.impl }, admin, input())).status).toBe(409);
    expect(many.posts()).toHaveLength(0);
  });

  it("fails closed when STOP history cannot be read", async () => {
    const down = provider([], { getStatus: 503 });
    const { store, rows } = memoryStore();
    const res = await sendBusinessSms({ config, store, fetchImpl: down.impl }, admin, input());
    expect(res).toMatchObject({ status: 503, body: { state: "failed", error: expect.stringContaining("Nothing was sent") } });
    expect(down.posts()).toHaveLength(0);
    expect(rows.get(REQ)?.status).toBe("failed");
    // A tampered next page during the precheck also blocks the send.
    const tampered = provider(Array.from({ length: 250 }, (_, i) => inbound(i + 1, T0 + i * 1000, "chat")), { nextUri: u => `https://evil.example${u}` });
    const other = memoryStore();
    expect((await sendBusinessSms({ config, store: other.store, fetchImpl: tampered.impl }, admin, input())).status).toBe(503);
    expect(tampered.posts()).toHaveLength(0);
  });

  it("is unavailable without credentials and refuses the business number as recipient; ledger outage sends nothing", async () => {
    const p = provider([]);
    const { store } = memoryStore();
    expect((await sendBusinessSms({ config: null, store, fetchImpl: p.impl }, admin, input())).status).toBe(503);
    expect((await sendBusinessSms({ config, store, fetchImpl: p.impl }, admin, input({ to: BUSINESS_NUMBER }))).status).toBe(400);
    const broken: SendStore = { claim: async () => { throw new Error("db down"); }, finish: async () => undefined };
    expect((await sendBusinessSms({ config, store: broken, fetchImpl: p.impl }, admin, input())).status).toBe(503);
    expect(p.impl).not.toHaveBeenCalled();
  });
});

describe("send route", () => {
  const good = { requestId: REQ, to: REMOTE, body: "Hello", confirmed: true };
  beforeEach(() => {
    vi.clearAllMocks(); m.profile.mockResolvedValue(admin); stubEnv();
    const mem = memoryStore(); m.claim.mockImplementation(mem.store.claim); m.finish.mockImplementation(mem.store.finish);
  });

  it("denies cross-site, anonymous and non-admin callers before any ledger or provider access", async () => {
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    expect((await postSend(sendReq(good, { origin: "https://evil.example", host: "localhost" }))).status).toBe(403);
    expect((await postSend(sendReq(good, { host: "localhost" }))).status).toBe(403);
    expect((await postSend(sendReq(good, { origin: "http://localhost", host: "localhost", "sec-fetch-site": "cross-site" }))).status).toBe(403);
    m.profile.mockResolvedValueOnce(null);
    expect((await postSend(sendReq(good))).status).toBe(401);
    m.profile.mockResolvedValueOnce(rep);
    expect((await postSend(sendReq(good))).status).toBe(403);
    expect(m.claim).not.toHaveBeenCalled();
    expect(p.impl).not.toHaveBeenCalled();
  });

  it("rejects unknown fields, bad numbers and missing confirmation without touching ledger or provider", async () => {
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    for (const body of [{ ...good, from: "+12025550000" }, { ...good, accountSid: SID }, { ...good, to: "12025550123" }, { ...good, confirmed: false }, { requestId: REQ, to: REMOTE, body: "x" }, "nope"])
      expect((await postSend(sendReq(body))).status).toBe(400);
    expect(m.claim).not.toHaveBeenCalled();
    expect(p.impl).not.toHaveBeenCalled();
  });

  it("sends once for an admin click, reports unavailable without env, and never leaks credentials", async () => {
    const p = provider([]); vi.stubGlobal("fetch", p.impl);
    const res = await postSend(sendReq(good));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain(TOKEN);
    expect(p.posts()).toHaveLength(1);
    expect(p.posts()[0].auth).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString("base64")}`);
    expect((await postSend(sendReq(good))).status).toBe(200);
    expect(p.posts()).toHaveLength(1);
    vi.unstubAllEnvs();
    const off = await postSend(sendReq({ ...good, requestId: REQ2 }));
    expect(off.status).toBe(503);
    expect(p.posts()).toHaveLength(1);
  });
});
