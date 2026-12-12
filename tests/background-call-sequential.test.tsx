// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
// Real panel, hook, lifecycle binding and controller. Only HTTP and the voice
// device are synthetic; nothing here places a call or touches a provider.
const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  Reflect.deleteProperty(navigator, "wakeLock");
});
const sid = "PN" + "1".repeat(32);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  fireEvent(document, new Event("visibilitychange"));
}
const live = { state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null };
async function setup() {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  m.microphone.mockReset(); m.createDevice.mockReset();
  let intent: unknown = null;
  let leadIndex = 0;
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn((): void | Promise<unknown> => events.get("disconnect")?.()), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  m.microphone.mockResolvedValue(undefined); m.createDevice.mockResolvedValue(device);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${++leadIndex}`, businessName: `Business ${leadIndex}`, phone: "+1202" + "5550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (init?.method === "PATCH") return Response.json({ success: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: `intent-${leadIndex}` }, callingAvailable: true, recording: "do-not-record" });
    if (init?.method === "POST") return Response.json({ requested: true });
    return Response.json({ intent });
  });
  vi.stubGlobal("fetch", fetcher); render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  const posts = () => fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/dialer/intents" && init?.method === "POST").length;
  const reads = () => fetcher.mock.calls.filter(([url, init]) => String(url).startsWith("/api/dialer/intents/intent-1") && !init?.method).length;
  return { device, call, fetcher, posts, reads, emit: (event: string) => events.get(event)?.(), setIntent: (overrides = {}) => { intent = { id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true, recording: "do-not-record", expiresAt: "2026", finishedAt: null, ...overrides }; } };
}
async function connected() {
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.emit("media-active"); f.setIntent(live);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  return f;
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
function expectCallUntouched(f: Awaited<ReturnType<typeof setup>>) {
  expect(f.call.disconnect).not.toHaveBeenCalled();
  expect(f.device.destroy).not.toHaveBeenCalled();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(m.microphone).toHaveBeenCalledTimes(1);
  expect(m.createDevice).toHaveBeenCalledTimes(1);
  expect(f.posts()).toBe(1);
}

it("connected -> hidden -> visible keeps the call, media and controller; foreground reads status once", async () => {
  const f = await connected();
  setVisibility("hidden");
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expect(screen.queryByText(/Call state uncertain/)).toBeNull();
  const before = f.reads();
  setVisibility("visible");
  expect(f.reads()).toBe(before + 1);
  await flush();
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
  expect(screen.queryByText(/Call state uncertain/)).toBeNull();
  expectCallUntouched(f);
  expect(f.fetcher.mock.calls.some(([url]) => String(url).includes("/reconcile"))).toBe(false);
});

it("foreground read settles a call that ended while hidden, never advances unseen, and cannot be reverted by a stale read", async () => {
  const f = await connected();
  setVisibility("hidden");
  expect(screen.getByRole("alert").textContent).toMatch(/paused while this page was hidden/i);
  f.setIntent();
  setVisibility("visible");
  await flush();
  expect(screen.getByText("Call settled by server — complete your wrap-up")).toBeTruthy();
  f.setIntent(live);
  setVisibility("hidden"); setVisibility("visible");
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(screen.getByText("Call settled by server — complete your wrap-up")).toBeTruthy();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.posts()).toBe(1);
});

it("a call ending while hidden cannot auto-call the next lead; only explicit Start session resumes", async () => {
  const f = await connected();
  setVisibility("hidden");
  f.setIntent();
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  setVisibility("visible");
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes("next-lead"))).toHaveLength(1);
  click("Complete wrap-up");
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(f.posts()).toBe(2);
});

it("Pause before hiding still wins: no hang up and no next call after settlement", async () => {
  const f = await connected();
  click("Pause");
  setVisibility("hidden"); setVisibility("visible");
  f.setIntent();
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.call.disconnect).not.toHaveBeenCalled();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("End session after returning still hangs up this call and never calls another", async () => {
  const f = await connected();
  setVisibility("hidden"); setVisibility("visible"); await flush();
  click("End session");
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  f.setIntent({ parentStatus: "canceled" });
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.posts()).toBe(1);
});

it.each(["offline", "pagehide"])("real %s still interrupts: call state uncertain, no hang up, no next call", async event => {
  const f = await connected();
  fireEvent(window, new Event(event));
  expect(screen.getAllByRole("alert").some(node => /Call state uncertain/.test(node.textContent ?? ""))).toBe(true);
  f.setIntent();
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.call.disconnect).not.toHaveBeenCalled();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("hiding while the intent request is pending attaches that one call, issues nothing else and never auto-advances", async () => {
  const f = await setup(); vi.useFakeTimers();
  const original = f.fetcher.getMockImplementation()!;
  let release!: () => void;
  f.fetcher.mockImplementation((url, init) => String(url) === "/api/dialer/intents" && init?.method === "POST"
    ? new Promise<Response>(resolve => { release = () => resolve(Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" })); })
    : original(url, init));
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.posts()).toBe(1);
  expect(f.device.connect).not.toHaveBeenCalled();
  setVisibility("hidden");
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.device.connect).toHaveBeenCalledWith({ params: { IntentId: "intent-1" } });
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
  f.setIntent();
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  setVisibility("visible");
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.posts()).toBe(1);
  expect(f.call.disconnect).not.toHaveBeenCalled();
});

it("holds a screen wake lock during the call, reacquires after the browser drops it while hidden, and releases on end and unmount", async () => {
  const sentinels: Array<{ release: ReturnType<typeof vi.fn>; addEventListener: (type: string, fn: () => void) => void; fire: () => void }> = [];
  const request = vi.fn(async () => {
    const listeners: Array<() => void> = [];
    const sentinel = { release: vi.fn(async () => undefined), addEventListener: (_type: string, fn: () => void) => { listeners.push(fn); }, fire: () => listeners.forEach(fn => fn()) };
    sentinels.push(sentinel);
    return sentinel;
  });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const f = await connected();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("screen");
  setVisibility("hidden"); sentinels[0].fire();
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  setVisibility("visible"); await flush();
  expect(request).toHaveBeenCalledTimes(2);
  click("End session");
  expect(sentinels[1].release).toHaveBeenCalledTimes(1);
  f.setIntent({ parentStatus: "canceled" });
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(request).toHaveBeenCalledTimes(2);
  cleanup();
  expect(sentinels[1].release).toHaveBeenCalledTimes(1);
});

it("a denied wake lock leaves the call untouched", async () => {
  const request = vi.fn(async () => { throw new DOMException("denied", "NotAllowedError"); });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const f = await connected();
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expectCallUntouched(f);
});
