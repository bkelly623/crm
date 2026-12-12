import { afterEach, expect, it, vi } from "vitest";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { SequentialSession } from "@/components/dialer/sequential-session";

const staleId = "22222222-2222-4222-8222-222222222222";
const base = { id: staleId, leadId: "lead-1", expiresAt: "2026-01-01T00:00:00.000Z", finishedAt: null, recording: "do-not-record" };
const issued = { ...base, state: "issued", parentStatus: null, childStatus: null, locked: true, canStartNewIntent: false };
const expired = { ...base, state: "expired", parentStatus: null, childStatus: null, locked: false, canStartNewIntent: true };
const stale = { ...base, state: "uncertain", parentStatus: "completed", childStatus: "ringing", locked: true, canStartNewIntent: false };
const settled = { ...base, state: "terminal", parentStatus: "completed", childStatus: "failed", finishedAt: "2026-01-01T00:01:00.000Z", locked: false, canStartNewIntent: true };
const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); });

function harness(route: (url: string, method: string) => Response | Promise<Response>) {
  const timers: Array<{ fn: () => void; delay: number }> = [];
  const requests: Array<{ url: string; method: string }> = [];
  const dialer = new BrowserDialer({
    fetch: async (input, init) => { const url = String(input), method = init?.method ?? "GET"; requests.push({ url, method }); return route(url, method); },
    microphone: async () => undefined,
    createDevice: async () => { throw new Error("no device in this test"); },
    schedule: (fn, delay) => { timers.push({ fn, delay }); return timers.length as unknown as ReturnType<typeof setTimeout>; },
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  });
  cleanups.push(() => dialer.dispose());
  const tick = async () => { const next = timers.shift(); if (!next) return undefined; next.fn(); await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)); return next.delay; };
  return { dialer, requests, timers, tick };
}
const reconciles = (requests: Array<{ url: string; method: string }>) => requests.filter(r => r.method === "POST" && r.url.endsWith("/reconcile"));

it("plain polling covers the 60s issued TTL so a server-side expiry sweep restores calling", async () => {
  let elapsed = 0;
  const h = harness((url, method) => {
    if (method === "POST" && url.endsWith("/reconcile")) return Response.json({ intent: elapsed >= 60000 ? expired : issued });
    return Response.json({ intent: elapsed >= 60000 ? expired : issued });
  });
  await h.dialer.recover();
  expect(h.dialer.snapshot.phase).toBe("reconciling");
  expect(reconciles(h.requests)).toHaveLength(1);
  while (h.dialer.snapshot.locked && h.dialer.snapshot.phase !== "wrapup" && h.timers.length) elapsed += (await h.tick()) ?? 0;
  expect(h.dialer.snapshot.phase).toBe("wrapup");
  expect(elapsed).toBeLessThanOrEqual(75000);
  h.dialer.wrapUp();
  expect(h.dialer.snapshot.locked).toBe(false);
  expect(h.requests.some(r => r.method === "POST" && r.url === "/api/dialer/intents")).toBe(false);
});

it("runs one more proof-based reconcile at the end of the poll budget, then pauses holding the lease", async () => {
  const h = harness(() => Response.json({ intent: stale }));
  await h.dialer.recover();
  expect(reconciles(h.requests)).toHaveLength(1);
  for (let i = 0; i < 20 && h.timers.length; i++) await h.tick();
  expect(reconciles(h.requests)).toHaveLength(2);
  expect(h.dialer.snapshot.pollingPaused).toBe(true);
  expect(h.dialer.snapshot.locked).toBe(true);
  expect(h.dialer.snapshot.recoveryHeld).toBe(true);
  expect(h.dialer.snapshot.error).toBe("");
  expect(h.requests.some(r => r.method === "POST" && (r.url === "/api/dialer/intents" || r.url.endsWith("/hangup")))).toBe(false);
});

it("a failed automatic reconcile keeps the hold without the sticky uncertain error", async () => {
  const h = harness((url, method) => method === "POST" ? Response.json({ error: "Call state remains uncertain" }, { status: 409 }) : Response.json({ intent: stale }));
  await h.dialer.recover();
  expect(h.dialer.snapshot.locked).toBe(true);
  expect(h.dialer.snapshot.phase).toBe("reconciling");
  expect(h.dialer.snapshot.error).toBe("");
  expect(h.dialer.snapshot.recoveryHeld).toBe(true);
});

it("explicit Check server status still escalates a failed reconcile to uncertain", async () => {
  const h = harness((url, method) => method === "POST" ? Response.json({ error: "Call state remains uncertain" }, { status: 409 }) : Response.json({ intent: stale }));
  await h.dialer.recover();
  await h.dialer.reconcile();
  expect(h.dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(h.dialer.snapshot.locked).toBe(true);
});

it("a recovered settle never arms sequential auto-advance or requests the next lead", async () => {
  const next = vi.fn(async () => "lead-2");
  const h = harness((url, method) => method === "POST" && url.endsWith("/reconcile") ? Response.json({ intent: settled }) : Response.json({ intent: stale }));
  const session = new SequentialSession(h.dialer, {
    selection: () => ({ listId: "list-1", callerIdSid: "6100000000000000001", passId: "11111111-1111-4111-8111-111111111111", passVersion: 1 }),
    next,
  });
  cleanups.push(() => session.dispose());
  await h.dialer.recover();
  expect(h.dialer.snapshot.phase).toBe("wrapup");
  expect(h.dialer.snapshot.autoAdvanceSafe).toBe(false);
  expect(session.snapshot.active).toBe(false);
  expect(next).not.toHaveBeenCalled();
  expect(h.requests.some(r => r.method === "POST" && r.url === "/api/dialer/intents")).toBe(false);
});
