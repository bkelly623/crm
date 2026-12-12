// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const sid = "PN" + "1".repeat(32);
const pass = { id: "11111111-1111-4111-8111-111111111111", version: 1 };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
type Read = Response | "reject";
const live = (n: number) => ({ id: `intent-${n}`, leadId: `lead-${n}`, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" });
const settled = (n: number, legs: Record<string, unknown> = {}) => ({ ...live(n), state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T20:00:00Z", locked: false, canStartNewIntent: true, ...legs });

// Same panel + controller + session wiring as setup(true) in sequential-dialer-ui,
// with per-request control over the active intent's status reads.
async function setup() {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  let leadIndex = 0, issued = 0;
  const reads: { url: string; outcome: string }[] = [];
  const served = new Map<string, unknown>();
  let failing: Read | null = null;
  const once: Read[] = [];
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn((): void | Promise<unknown> => events.get("disconnect")?.()), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  m.microphone.mockReset(); m.microphone.mockResolvedValue(undefined); m.createDevice.mockReset(); m.createDevice.mockResolvedValue(device);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) { leadIndex += 1; return Response.json({ lead: { id: `lead-${leadIndex}`, businessName: `Business ${leadIndex}`, phone: "+1202555010" + leadIndex, sdrStatus: "no_contact" }, pass }); }
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (init?.method === "PATCH") return Response.json({ success: true });
    if (url.endsWith("/hangup")) return Response.json({ requested: true });
    if (url.includes("/diagnostics")) return Response.json({ ok: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") { issued += 1; return Response.json({ intent: { id: `intent-${issued}` }, callingAvailable: true, recording: "do-not-record" }); }
    if (url.startsWith("/api/dialer/intents/")) {
      const id = url.split("/")[4];
      const n = Number(id.replace("intent-", ""));
      const next = once.length ? once.shift()! : failing ?? Response.json({ intent: served.has(id) ? served.get(id) : n === 1 ? live(1) : { ...live(n), state: "ringing", childStatus: "ringing" } });
      reads.push({ url, outcome: next === "reject" ? "reject" : String(next.status) });
      if (next === "reject") throw new TypeError("Failed to fetch");
      return next;
    }
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher); render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  vi.useFakeTimers();
  return {
    call, device, fetcher, reads,
    emit: (event: string) => events.get(event)?.(),
    serve: (intent: unknown, id = "intent-1") => { served.set(id, intent); },
    failAll: (kind: "500" | "reject") => { failing = kind === "reject" ? "reject" : Response.json({ error: "unavailable" }, { status: 500 }); },
    failOnce: (kind: "500" | "reject") => { once.push(kind === "reject" ? "reject" : Response.json({ error: "unavailable" }, { status: 500 })); },
    dialedLeads: () => fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)).leadId),
    hangupPosts: () => fetcher.mock.calls.filter(([url]) => String(url).endsWith("/hangup")).length,
  };
}
// Start → browser leg active → server proves recipient answered → a long call of
// successful 15s status polls (voicemail greeting + message is also a long answered call).
async function longAnsweredCall(f: Awaited<ReturnType<typeof setup>>, durationMs: number) {
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.emit("media-active");
  f.serve(live(1));
  await advance(1000);
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  await advance(durationMs);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
}

// RED: exact reported shape. One failed status request during a long answered or
// voicemail call, then the SAME intent reads back coherently. Explicit Hang up/Skip
// later gets authoritative both-terminal + released proof; the session should continue.
it.each([
  ["answered conversation", "Hang up", "500", 120_000],
  ["answered conversation", "Skip & next", "reject", 120_000],
  ["voicemail", "Hang up", "reject", 45_000],
  ["voicemail", "Skip & next", "500", 45_000],
] as const)("RED %s: one failed status read, recovered same-intent status, then %s (%s) settles and dials the next lead", async (_kind, control, failure, durationMs) => {
  const f = await setup();
  await longAnsweredCall(f, durationMs);
  const before = f.reads.length;
  f.failOnce(failure);
  await advance(15_000);
  expect(f.reads.slice(before).map(r => r.outcome)).toContain(failure === "reject" ? "reject" : "500");
  await advance(15_000);
  // The recovered read is the same intent, same live legs: no regression, no mismatch.
  expect(f.reads.at(-1)).toMatchObject({ url: "/api/dialer/intents/intent-1", outcome: "200" });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  // Session opt-in should survive a transient, recovered status read.
  expect.soft(screen.queryByText(/Session paused/), "session opt-in was revoked by a recovered status read").toBeNull();

  click(control);
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  expect(f.hangupPosts()).toBe(1);
  // No auto-next before proof: server still reports the live call.
  await advance(2000);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.serve(settled(1));
  await advance(15_000);
  expect(screen.queryByText("Recipient connected")).toBeNull();
  expect(screen.queryByText(/Session paused|Call state uncertain|Call failed/)?.textContent ?? null).toBeNull();
  expect(f.dialedLeads()).toEqual(["lead-1", "lead-2"]);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
});

// RED: the failed read lands after an explicit Hang up while settlement is pending.
// uncertain() drops the explicit-hangup provenance, so a parent "canceled" caused
// by this browser's own Hang up is then classified as a call failure.
it("RED a failed status read after explicit Hang up must not erase that Hang up's provenance", async () => {
  const f = await setup();
  await longAnsweredCall(f, 60_000);
  click("Hang up");
  f.failOnce("reject");
  await advance(1000);
  expect(f.reads.at(-1)?.outcome).toBe("reject");
  f.serve(settled(1, { parentStatus: "canceled", childStatus: "completed" }));
  await advance(15_000);
  expect.soft(screen.queryByText(/Call failed or was canceled/), "own Hang up reclassified as failure").toBeNull();
  expect(f.dialedLeads()).toEqual(["lead-1", "lead-2"]);
});

// Guards: genuine uncertainty must keep blocking auto-next. These pass today and
// must keep passing after any fix.
it.each(["500", "reject"] as const)("GUARD unrecovered transport failure (%s) never auto-dials after Hang up", async failure => {
  const f = await setup();
  await longAnsweredCall(f, 60_000);
  f.failAll(failure);
  await advance(15_000);
  click("Hang up");
  expect(f.hangupPosts()).toBe(1);
  await advance(120_000);
  expect(f.dialedLeads()).toEqual(["lead-1"]);
  // Held visibly: either the old sticky stop or the transient-read hold notice.
  expect([...screen.queryAllByRole("alert"), ...screen.queryAllByRole("status")].map(a => a.textContent).join(" ")).toMatch(/Call state uncertain|Session paused|Server status check failed/);
});

it("GUARD a status read for a different intent is not recovered proof", async () => {
  const f = await setup();
  await longAnsweredCall(f, 60_000);
  f.serve({ ...live(1), id: "intent-999" });
  await advance(15_000);
  f.serve(live(1));
  await advance(15_000);
  click("Hang up");
  f.serve(settled(1));
  await advance(30_000);
  expect(f.dialedLeads()).toEqual(["lead-1"]);
});

it.each([
  ["failed parent", { state: "uncertain", parentStatus: "failed" }],
  ["unexplained canceled parent", { state: "uncertain", parentStatus: "canceled" }],
])("GUARD a recovered read reporting %s before Hang up does not auto-dial", async (_label, legs) => {
  const f = await setup();
  await longAnsweredCall(f, 60_000);
  f.failOnce("500");
  await advance(15_000);
  f.serve({ ...live(1), ...legs });
  await advance(15_000);
  click("Hang up");
  f.serve(settled(1, { parentStatus: (legs as { parentStatus: string }).parentStatus }));
  await advance(30_000);
  expect(f.dialedLeads()).toEqual(["lead-1"]);
});

it.each(["Pause", "End session"])("GUARD %s after a recovered status read keeps precedence over auto-next", async control => {
  const f = await setup();
  await longAnsweredCall(f, 60_000);
  f.failOnce("500");
  await advance(15_000);
  await advance(15_000);
  click(control);
  if (control === "Pause") click("Hang up");
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  f.serve(settled(1));
  await advance(30_000);
  expect(f.dialedLeads()).toEqual(["lead-1"]);
});

it("CONTROL without a failed read, the same long call → Hang up → proof dials the next lead", async () => {
  const f = await setup();
  await longAnsweredCall(f, 120_000);
  click("Hang up");
  await advance(2000);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.serve(settled(1));
  await advance(15_000);
  expect(f.dialedLeads()).toEqual(["lead-1", "lead-2"]);
});
