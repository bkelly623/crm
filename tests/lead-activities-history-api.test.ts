import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ profile: vi.fn(), scope: vi.fn(), find: vi.fn(), list: vi.fn(), mark: vi.fn(), page: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/leads/access", () => ({ salesLeadScope: m.scope }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.find } } }));
vi.mock("@/lib/leads/activities", () => ({ listLeadActivities: m.list, markEmailSentManually: m.mark }));
vi.mock("@/lib/leads/history-page", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/leads/history-page")>(), leadHistoryPage: m.page }));
import { GET as getActivities, POST as postActivity } from "@/app/api/leads/[id]/activities/route";
import { GET as getHistory } from "@/app/api/leads/[id]/history/route";
import type { HistoryCall, HistoryIntent, HistorySource } from "@/lib/leads/history-page";
import { leadAttempts } from "@/lib/leads/attempt-history";

const me = { id: "11111111-1111-4111-8111-111111111111", role: "sales_rep" };
const key = "22222222-2222-4222-8222-222222222222";
const ctx = (id = "lead-1") => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, headers: Record<string, string> = {}) => new Request("http://localhost/api/leads/lead-1/activities", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
beforeEach(() => {
  vi.clearAllMocks();
  m.profile.mockResolvedValue(me);
  m.scope.mockReturnValue({ setterId: me.id });
  m.find.mockResolvedValue({ id: "lead-1" });
});

it("activities require a signed-in sales profile and a lead visible in the current scope", async () => {
  m.profile.mockResolvedValueOnce(null);
  expect((await getActivities(new Request("http://localhost"), ctx())).status).toBe(401);
  m.scope.mockReturnValueOnce(null);
  expect((await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx())).status).toBe(403);
  // Reassigned or someone else's lead: the scoped lookup finds nothing.
  m.find.mockResolvedValue(null);
  expect((await getActivities(new Request("http://localhost"), ctx("lead-other"))).status).toBe(404);
  expect((await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx("lead-other"))).status).toBe(404);
  expect(m.find).toHaveBeenCalledWith({ where: { setterId: me.id, id: "lead-other" }, select: { id: true } });
  expect(m.mark).not.toHaveBeenCalled();
  expect(m.list).not.toHaveBeenCalled();
});

it.each([
  ["missing key", { kind: "email_sent_manual" }],
  ["bad key", { kind: "email_sent_manual", clientKey: "x" }],
  ["other kind", { kind: "email_sent", clientKey: key }],
  ["actor override", { kind: "email_sent_manual", clientKey: key, userId: "33333333-3333-4333-8333-333333333333" }],
  ["send request", { kind: "email_sent_manual", clientKey: key, send: true }],
])("POST rejects %s with a strict body", async (_label, body) => {
  expect((await postActivity(post(body), ctx())).status).toBe(400);
  expect(m.mark).not.toHaveBeenCalled();
});

it("POST is same-site only", async () => {
  const response = await postActivity(post({ kind: "email_sent_manual", clientKey: key }, { origin: "https://evil.example", host: "crm.example" }), ctx());
  expect(response.status).toBe(403);
  expect(m.mark).not.toHaveBeenCalled();
});

it("POST records the signed-in actor, returns the persisted marker, and replays without a second write", async () => {
  const activity = { id: "act-1", kind: "email_sent_manual", at: "2026-10-15T23:00:00.000Z", mine: true };
  m.mark.mockResolvedValueOnce({ activity, created: true }).mockResolvedValueOnce({ activity, created: false });
  const first = await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx());
  const replay = await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx());
  expect(first.status).toBe(201); expect(replay.status).toBe(200);
  expect(await first.json()).toEqual({ activity }); expect(await replay.json()).toEqual({ activity });
  expect(m.mark).toHaveBeenCalledWith("lead-1", me.id, key);
});

it("POST maps a reused key to 409 and a missing table to 503; GET lists or 503s", async () => {
  m.mark.mockResolvedValueOnce("conflict").mockResolvedValueOnce(null);
  expect((await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx())).status).toBe(409);
  const missing = await postActivity(post({ kind: "email_sent_manual", clientKey: key }), ctx());
  expect(missing.status).toBe(503);
  expect(JSON.stringify(await missing.json())).not.toMatch(/sent by|delivered/i);
  m.list.mockResolvedValueOnce([]).mockResolvedValueOnce(null);
  const listed = await getActivities(new Request("http://localhost"), ctx());
  expect(listed.status).toBe(200); expect(await listed.json()).toEqual({ activities: [] });
  expect(m.list).toHaveBeenCalledWith("lead-1", me.id);
  expect((await getActivities(new Request("http://localhost"), ctx())).status).toBe(503);
});

it("history route is scoped, validates the cursor, and 503s on read failure", async () => {
  const get = (qs = "", id = "lead-1") => getHistory(new Request(`http://localhost/api/leads/${id}/history${qs}`), ctx(id));
  m.profile.mockResolvedValueOnce(null); expect((await get()).status).toBe(401);
  expect((await get("?beforeAt=2026-10-15T00:00:00.000Z")).status).toBe(400);
  expect((await get("?beforeAt=yesterday&beforeId=call:abc")).status).toBe(400);
  expect((await get("?beforeAt=2026-10-15T00:00:00.000Z&beforeId=lead:abc")).status).toBe(400);
  m.find.mockResolvedValueOnce(null); expect((await get("", "lead-other")).status).toBe(404);
  expect(m.page).not.toHaveBeenCalled();
  m.page.mockResolvedValueOnce({ attempts: [], next: null });
  expect((await get("?beforeAt=2026-10-15T00:00:00.000Z&beforeId=call:abc")).status).toBe(200);
  expect(m.page).toHaveBeenCalledWith("lead-1", { at: "2026-10-15T00:00:00.000Z", id: "call:abc" });
  m.page.mockRejectedValueOnce(new Error("db")); expect((await get()).status).toBe(503);
});

it("cursor ids are literal lowercase UUIDs or call ids; malformed or normalizable input is rejected", async () => {
  const { parseHistoryCursor } = await vi.importActual<typeof import("@/lib/leads/history-page")>("@/lib/leads/history-page");
  const at = "2026-10-15T00:00:00.000Z";
  const good = "intent:0f8fad5b-d9cb-469f-a165-70867728950e";
  expect(parseHistoryCursor(at, good)).toEqual({ at, id: good });
  expect(parseHistoryCursor(at, "call:cm123abc")).toEqual({ at, id: "call:cm123abc" });
  for (const bad of ["intent:------------------------------------", "intent:0f8fad5bd9cb469fa16570867728950e0000", "intent:0F8FAD5B-D9CB-469F-A165-70867728950E", "intent:0f8fad5b-d9cb-469f-a165-70867728950", "intent:0f8fad5b-d9cb-469f-a165-70867728950e ", " intent:0f8fad5b-d9cb-469f-a165-70867728950e", "intent:{0f8fad5b-d9cb-469f-a165-70867728950e}", "call:a b", "call:", "lead:x"])
    expect(parseHistoryCursor(at, bad)).toBe("invalid");
  expect(parseHistoryCursor("2026-10-15T00:00:00Z", good)).toBe("invalid");
});

// In-memory source implementing the canonical keyset contract.
type Call = HistoryCall;
const canon = (a: { at: string; id: string }, b: { at: string; id: string }) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function memorySource(calls: Call[], intents: HistoryIntent[], log: { calls: number[]; intents: number[] } = { calls: [], intents: [] }): HistorySource {
  const page = <T>(rows: T[], key: (r: T) => { at: string; id: string }, after: { at: string; id: string } | null, take: number) =>
    rows.map(r => ({ r, k: key(r) })).filter(x => !after || canon(after, x.k) < 0).sort((a, b) => canon(a.k, b.k)).slice(0, take).map(x => x.r);
  return {
    async calls(_lead, after, take) { log.calls.push(take); return page(calls, c => ({ at: c.startedAt.toISOString(), id: `call:${c.id}` }), after, take); },
    async intents(_lead, after, take) { log.intents.push(take); return page(intents, i => ({ at: i.created_at.toISOString(), id: `intent:${i.id}` }), after, take); },
    async storedChildren(_lead, children) { return new Set(calls.flatMap(c => [c.twilioCallSid, c.providerCallId]).filter((v): v is string => Boolean(v) && children.includes(v as string))); },
  };
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const call = (id: string, at: Date, extra: Partial<Call> = {}): Call => ({ id, status: "completed", startedAt: at, twilioCallSid: null, providerCallId: null, recordingUrl: null, ...extra });
const intent = (n: number, at: Date, child: string | null): HistoryIntent => ({ id: uuid(n), state: "terminal", created_at: at, parent_call_sid: `P${n}`, child_call_sid: child, telnyx_parent_call_control_id: null, telnyx_child_call_control_id: null, finished_at: at });
function oracle(calls: Call[], intents: HistoryIntent[]) {
  return leadAttempts({
    calls: calls.map(c => ({ id: c.id, status: c.status, startedAt: c.startedAt, twilioCallSid: c.twilioCallSid, providerCallId: c.providerCallId, recordingUrl: c.recordingUrl })),
    callIntents: intents.map(i => ({ id: i.id, state: i.state, createdAt: i.created_at, parentCallSid: i.parent_call_sid, childCallSid: i.child_call_sid, finishedAt: i.finished_at })),
  }).sort(canon).map(a => a.id);
}
async function walk(source: HistorySource, limit: number, budget?: number) {
  const { leadHistoryPage } = await vi.importActual<typeof import("@/lib/leads/history-page")>("@/lib/leads/history-page");
  const seen: string[] = []; const sizes: number[] = [];
  let cursor: { at: string; id: string } | null = null;
  for (let guard = 0; guard < 500; guard++) {
    const page = await leadHistoryPage("lead-1", cursor, limit, source, budget);
    expect(page.attempts.length).toBeLessThanOrEqual(limit);
    expect(JSON.stringify(page)).not.toContain("provider.example");
    seen.push(...page.attempts.map(a => a.id)); sizes.push(page.attempts.length);
    if (!page.next) return { seen, sizes };
    cursor = page.next;
  }
  throw new Error("pagination did not terminate");
}
const t = (s: number, ms = 0) => new Date(Date.UTC(2026, 9, 1, 0, 0, s, ms));

it("pages both sources with ties at the cursor millisecond: no gaps, no duplicates, exact order, no recording URLs", async () => {
  const tie = t(30);
  const calls = Array.from({ length: 23 }, (_, i) => call(`c${String(i).padStart(2, "0")}`, i < 6 ? tie : t(i * 2), { recordingUrl: i % 3 === 0 ? `https://api.provider.example/rec/${i}.mp3` : null }));
  const intents = Array.from({ length: 19 }, (_, i) => intent(i, i < 5 ? tie : t(i * 3 + 1), `C${i}`));
  calls[20].twilioCallSid = "C3"; calls[22].providerCallId = "C17";
  const expected = oracle(calls, intents);
  expect(expected).not.toContain(`intent:${uuid(3)}`);
  for (const limit of [1, 4, 7, 25]) expect((await walk(memorySource(calls, intents), limit)).seen).toEqual(expected);
});

it("RED fixture: more than a page of duplicate intents before an older unbound intent still fills the page and never ends early", async () => {
  const { leadHistoryPage } = await vi.importActual<typeof import("@/lib/leads/history-page")>("@/lib/leads/history-page");
  // 30 newest intents are all the same attempts as call rows stored much later in the
  // calls ordering; only 3 calls (fewer than a page) are newer than the unbound intents.
  const calls = [call("a1", t(59)), call("a2", t(58)), call("a3", t(57)), ...Array.from({ length: 30 }, (_, i) => call(`z${String(i).padStart(2, "0")}`, t(1, i), { twilioCallSid: `D${i}` }))];
  const intents = [...Array.from({ length: 30 }, (_, i) => intent(i, t(50, i), `D${i}`)), intent(100, t(20), "U1"), intent(101, t(19), null), intent(102, t(18), "U3")];
  const first = await leadHistoryPage("lead-1", null, 5, memorySource(calls, intents));
  expect(first.attempts.map(a => a.id)).toEqual(["call:a1", "call:a2", "call:a3", `intent:${uuid(100)}`, `intent:${uuid(101)}`]);
  expect(first.next).toEqual({ at: t(19).toISOString(), id: `intent:${uuid(101)}` });
  expect((await walk(memorySource(calls, intents), 5)).seen).toEqual(oracle(calls, intents));
  expect((await walk(memorySource(calls, intents), 5)).seen).toHaveLength(36);
});

it("more than 200 rows in one millisecond across both sources page deterministically with bounded fetches", async () => {
  const tie = t(10, 7);
  const calls = Array.from({ length: 230 }, (_, i) => call(`k${String(i).padStart(3, "0")}`, tie));
  const intents = Array.from({ length: 210 }, (_, i) => intent(i, tie, i % 7 === 0 ? `k${i}` : null));
  calls.push(call("older", t(9)));
  const log = { calls: [] as number[], intents: [] as number[] };
  const expected = oracle(calls, intents);
  expect(expected.length).toBe(441);
  const { seen } = await walk(memorySource(calls, intents, log), 25);
  expect(seen).toEqual(expected);
  expect(Math.max(...log.calls, ...log.intents)).toBe(26);
  // Reordered storage does not change the result.
  expect((await walk(memorySource([...calls].reverse(), [...intents].reverse()), 25)).seen).toEqual(expected);
});

it("an exhausted scan budget returns its scan position as next, never a false end", async () => {
  const calls = [call("new", t(59)), ...Array.from({ length: 80 }, (_, i) => call(`d${String(i).padStart(2, "0")}`, t(5), { twilioCallSid: `X${i}` })), call("old", t(1))];
  const intents = Array.from({ length: 80 }, (_, i) => intent(i, t(40, i), `X${i}`));
  const { leadHistoryPage } = await vi.importActual<typeof import("@/lib/leads/history-page")>("@/lib/leads/history-page");
  const short = await leadHistoryPage("lead-1", null, 5, memorySource(calls, intents), 10);
  expect(short.next).not.toBeNull();
  expect(short.attempts.length).toBeLessThan(5);
  const { seen } = await walk(memorySource(calls, intents), 5, 10);
  expect(seen).toEqual(oracle(calls, intents));
});
