import { afterEach, expect, it, vi } from "vitest";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { SequentialSession } from "@/components/dialer/sequential-session";
import { dialerDiagnosticSchema } from "@/lib/dialer/diagnostic-schema";
import { POST as diagnosticRoute } from "@/app/api/dialer/diagnostics/route";
vi.mock("@/lib/auth", () => ({ getCurrentProfile: async () => ({ id: "11111111-1111-4111-8111-111111111111", role: "admin" }) }));
vi.mock("@/lib/leads/access", () => ({ salesLeadScope: () => true }));

const id1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const live = { id: id1, leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, expiresAt: "2026", locked: true, canStartNewIntent: false, recording: "do-not-record" };
const proof = (legs: Record<string, unknown> = {}) => ({ ...live, state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T20:00:00Z", locked: false, canStartNewIntent: true, ...legs });
type Reply = { intent: unknown } | { status: number } | "reject" | Promise<Response>;
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); vi.useRealTimers(); });

async function fixture() {
  vi.useFakeTimers();
  const replies: Reply[] = [];
  let fallback: Reply = { intent: live };
  const events: Record<string, () => void> = {};
  const call = { on: vi.fn((event: string, cb: () => void) => { events[event] = cb; }), disconnect: vi.fn((): void | Promise<unknown> => events.disconnect?.()), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  const diagnostics: Record<string, unknown>[] = [];
  let issued = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url.includes("/diagnostics")) { diagnostics.push(JSON.parse(String(init?.body))); return new Response(null, { status: 204 }); }
    if (url.endsWith("/hangup")) return Response.json({ requested: true });
    if (url === "/api/dialer/intents" && init?.method === "POST") { issued += 1; return Response.json({ intent: { id: issued === 1 ? id1 : `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${issued}` }, callingAvailable: true, recording: "do-not-record" }); }
    if (url.startsWith("/api/dialer/intents/")) {
      const reply = replies.length ? replies.shift()! : fallback;
      if (reply === "reject") throw new TypeError("Failed to fetch");
      if (reply instanceof Promise) return reply;
      if ("status" in reply) return Response.json({ error: "x" }, { status: reply.status });
      return Response.json(reply);
    }
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({ microphone: async () => undefined, createDevice: async () => device, schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel: () => undefined, fetch: fetcher });
  await dialer.recover();
  const next = vi.fn().mockResolvedValueOnce("lead-1").mockResolvedValue("lead-2");
  const session = new SequentialSession(dialer, { selection: () => ({ listId: "list", callerIdSid: "PN-fixture", passId: "11111111-1111-4111-8111-111111111111", passVersion: 1 }), next });
  cleanups.push(() => { session.dispose(); dialer.dispose(); });
  await session.start();
  events["media-active"]?.();
  await dialer.check();
  expect(dialer.snapshot).toMatchObject({ phase: "connected", autoAdvanceSafe: true, readUncertain: false, error: "" });
  return { dialer, session, device, call, events, fetcher, diagnostics, reply: (...r: Reply[]) => replies.push(...r), fallback: (r: Reply) => { fallback = r; } };
}

it.each([
  ["HTTP 500", { status: 500 } as Reply],
  ["HTTP 503", { status: 503 } as Reply],
  ["network reject", "reject" as Reply],
])("%s on a status read holds advancement without an error, then a same-intent read clears it", async (_label, failure) => {
  const f = await fixture();
  f.reply(failure); await f.dialer.check();
  expect(f.dialer.snapshot).toMatchObject({ readUncertain: true, autoAdvanceSafe: true, error: "", phase: "connected", hasCall: true });
  expect(f.session.snapshot.active).toBe(true);
  await f.dialer.check();
  expect(f.dialer.snapshot).toMatchObject({ readUncertain: false, autoAdvanceSafe: true, error: "" });
  f.dialer.hangUp();
  f.fallback({ intent: proof() }); await f.dialer.check();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});

it("a status read timeout is transient too", async () => {
  const f = await fixture();
  f.reply(new Promise<Response>(() => undefined));
  const pending = f.dialer.check(); await vi.advanceTimersByTimeAsync(12000); await pending;
  expect(f.dialer.snapshot).toMatchObject({ readUncertain: true, error: "", autoAdvanceSafe: true });
  expect(f.session.snapshot.active).toBe(true);
});

it.each([
  ["HTTP 404", { status: 404 } as Reply],
  ["HTTP 403", { status: 403 } as Reply],
  ["malformed status", { intent: { id: id1, state: "bogus" } } as Reply],
  ["null status for an active call", { intent: null } as Reply],
  ["mismatched intent", { intent: { ...live, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" } } as Reply],
])("%s stays sticky and a later valid read never resurrects safety or the session", async (_label, bad) => {
  const f = await fixture();
  f.reply(bad); await f.dialer.check();
  expect(f.dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(f.dialer.snapshot).toMatchObject({ autoAdvanceSafe: false, readUncertain: false });
  expect(f.session.snapshot.active).toBe(false);
  f.fallback({ intent: proof() }); await f.dialer.check();
  expect(f.dialer.snapshot).toMatchObject({ terminalProof: true, autoAdvanceSafe: false });
  expect(f.session.snapshot.active).toBe(false);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("a failed Check server status (reconcile) is not treated as a transient read", async () => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.reconcile();
  expect(f.dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(f.session.snapshot.active).toBe(false);
});

it.each(["error", "reconnecting"])("SDK %s during a transient hold stays sticky after recovery", async event => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.check();
  f.events[event]();
  await f.dialer.check();
  f.dialer.hangUp(); f.fallback({ intent: proof() }); await f.dialer.check();
  expect(f.dialer.snapshot.autoAdvanceSafe).toBe(false);
  expect(f.session.snapshot.active).toBe(false);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("unexplained canceled parent after recovery remains a failure", async () => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.check();
  f.reply({ intent: proof({ parentStatus: "canceled" }) }); await f.dialer.check();
  expect(f.dialer.snapshot.error).toMatch(/Call failed or was canceled/);
  expect(f.session.snapshot.active).toBe(false);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("keeps explicit Hang up provenance across a failed read", async () => {
  const f = await fixture();
  f.dialer.hangUp();
  f.reply("reject"); await f.dialer.check();
  expect(f.dialer.snapshot.readUncertain).toBe(true);
  f.fallback({ intent: proof({ parentStatus: "canceled" }) }); await f.dialer.check();
  expect(f.dialer.snapshot.error).toBe("");
  await vi.advanceTimersByTimeAsync(0);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});

it("keeps the local hang-up timer across a failed read: an unfinished SDK hangup still fails closed", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  // Real timers for the hang-up deadline only; polling stays manual.
  (f.dialer as unknown as { deps: { schedule: typeof setTimeout; cancel: typeof clearTimeout } }).deps.schedule = ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout;
  (f.dialer as unknown as { deps: { cancel: typeof clearTimeout } }).deps.cancel = clearTimeout;
  f.call.disconnect.mockImplementation(() => new Promise(() => undefined));
  f.dialer.hangUp();
  f.reply({ status: 502 });
  await f.dialer.check();
  expect(f.dialer.snapshot).toMatchObject({ readUncertain: true, error: "" });
  await vi.advanceTimersByTimeAsync(8000);
  expect(f.dialer.snapshot.error).toMatch(/Hang up did not finish/);
  expect(f.dialer.snapshot.autoAdvanceSafe).toBe(false);
  f.fallback({ intent: proof({ parentStatus: "canceled" }) }); await f.dialer.check();
  expect(f.dialer.snapshot.autoAdvanceSafe).toBe(false);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("wrap-up from a cached proof after a failed read waits for a fresh same-intent read", async () => {
  const f = await fixture();
  let finish!: () => void;
  f.call.disconnect.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  f.dialer.hangUp();
  f.reply({ intent: proof() }); await f.dialer.check();
  expect(f.dialer.snapshot.phase).toBe("reconciling");
  f.reply({ status: 500 }); await f.dialer.check();
  finish(); await vi.advanceTimersByTimeAsync(0);
  expect(f.dialer.snapshot).toMatchObject({ phase: "wrapup", terminalProof: true, readUncertain: true });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.session.snapshot.active).toBe(true);
  f.fallback({ intent: proof() }); await f.dialer.check();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});

it("a stale read resolved after a visibility interruption never recovers the call", async () => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.check();
  let resolve!: (r: Response) => void;
  f.reply(new Promise<Response>(r => { resolve = r; }));
  const pending = f.dialer.check();
  f.dialer.interrupt();
  resolve(Response.json({ intent: proof() })); await pending;
  expect(f.dialer.snapshot).toMatchObject({ readUncertain: false, autoAdvanceSafe: false, terminalProof: false });
  expect(f.dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("Pause during a transient hold dominates; recovery and proof never restart the session", async () => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.check();
  f.session.stop();
  await f.dialer.check();
  f.dialer.hangUp(); f.fallback({ intent: proof() }); await f.dialer.check();
  expect(f.dialer.snapshot).toMatchObject({ phase: "wrapup", terminalProof: true, autoAdvanceSafe: true });
  expect(f.session.snapshot.active).toBe(false);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("publishes bounded, per-call diagnostics with triggers and check results the API accepts", async () => {
  const f = await fixture();
  f.reply({ status: 500 }); await f.dialer.check();
  f.reply("reject"); await f.dialer.check();
  await f.dialer.check();
  f.dialer.hangUp("skip"); f.fallback({ intent: proof() }); await f.dialer.check();
  await vi.advanceTimersByTimeAsync(0);
  for (const payload of f.diagnostics) expect(dialerDiagnosticSchema.safeParse(payload).success).toBe(true);
  const first = f.diagnostics.filter(d => d.intentId === id1);
  const failed = first.find(d => d.trigger === "read-failed");
  expect(failed).toMatchObject({ checkResult: "http-5xx", readFailures: 1, readUncertain: true, autoAdvanceSafe: true, errorCode: "none", phase: "connected", hasCall: true });
  expect(first.filter(d => d.trigger === "read-failed")).toHaveLength(1);
  expect(first.find(d => d.trigger === "read-recovered")).toMatchObject({ checkResult: "ok", readFailures: 0, readUncertain: false });
  expect(first.find(d => d.trigger === "action")).toMatchObject({ action: "skip", hangup: "none" });
  expect(first.find(d => d.trigger === "hangup-result")).toMatchObject({ hangup: "succeeded" });
  expect(first.some(d => d.trigger === "apply" && d.terminalProof === true && d.phase === "wrapup")).toBe(true);
  const seqs = first.map(d => d.seq as number);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  const second = f.diagnostics.filter(d => d.intentId !== id1);
  if (second.length) {
    expect(second[0].seq).toBe(1);
    expect(second[0]).toMatchObject({ action: "", checkResult: "none", readFailures: 0, toneStop: "" });
  }
  const text = JSON.stringify(f.diagnostics);
  expect(text).not.toMatch(/\+1\d{6,}|token|Failed to fetch|Call state uncertain/);
});

it("diagnostics API accepts the new bounded fields and rejects unknown or raw values", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const base = { intentId: id1, generation: 3, toneStop: "", audioState: "", sdkState: "", action: "", pollStop: "" };
  const post = (body: unknown) => diagnosticRoute(new Request("http://localhost/api/dialer/diagnostics", { method: "POST", body: JSON.stringify(body) }));
  expect((await post({ ...base, trigger: "read-failed", seq: 4, elapsedMs: 61000, phase: "connected", locked: true, hasCall: true, browserLegActive: true, autoAdvanceSafe: true, terminalProof: false, readUncertain: true, errorCode: "none", hangup: "none", callEvent: "media-active", checkResult: "network", readFailures: 1 })).status).toBe(204);
  expect((await post({ ...base, checkResult: "TypeError: Failed to fetch" })).status).toBe(400);
  expect((await post({ ...base, errorCode: "Call state uncertain" })).status).toBe(400);
  expect((await post({ ...base, error: "raw" })).status).toBe(400);
  expect((await post({ ...base, readFailures: 5000 })).status).toBe(400);
  expect(info).toHaveBeenCalledTimes(1);
  info.mockRestore();
});
