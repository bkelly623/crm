// @vitest-environment jsdom
// Oct 22 repros through the real DialerPanel, BrowserDialer, SequentialSession and
// Telnyx adapter. Only the SDK client, fetch and AudioContext are fixtures.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));

class FixtureStream { getTracks() { return []; } getAudioTracks() { return []; } }
const sid = "PN" + "1".repeat(32);
const intentId = (n: number) => `aaaaaaa${n}-1111-4111-8111-111111111111`;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

// Android Chrome: an AudioContext created without a fresh gesture may start (and stay) suspended.
type Ctx = { state: string; closed: boolean; resume: () => Promise<void>; close: () => Promise<void> };
const contexts: Ctx[] = [];
function audioContext(startSuspended: () => boolean) {
  return class {
    state = startSuspended() ? "suspended" : "running";
    closed = false;
    currentTime = 0;
    destination = {};
    constructor() { contexts.push(this as unknown as Ctx); }
    addEventListener() {}
    removeEventListener() {}
    createOscillator() { return { frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; }
    createGain() { return { gain: { value: 0, setValueAtTime() {} }, connect() { return this; } }; }
    resume() { return this.state === "suspended" ? Promise.reject(new DOMException("no gesture", "NotAllowedError")) : Promise.resolve(); }
    close() { this.closed = true; this.state = "closed"; return Promise.resolve(); }
  };
}

beforeEach(() => {
  contexts.length = 0;
  vi.stubGlobal("MediaStream", FixtureStream);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.querySelectorAll("audio").forEach(a => a.remove()); });

async function setup() {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  m.microphone.mockResolvedValue(undefined);
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const calls: { id: string; state: string; remoteStream?: MediaStream; options?: { remoteElement?: HTMLAudioElement }; hangup: ReturnType<typeof vi.fn> }[] = [];
  const notify = (call: (typeof calls)[number], state: string) => {
    call.state = state;
    handlers.get("telnyx.notification")?.forEach(fn => fn({ type: "callUpdate", call }));
  };
  const sdk = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(),
    on(event: string, fn: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    off(event: string, fn: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)); },
    newCall: vi.fn((options: { remoteElement?: HTMLAudioElement }) => {
      const call = { id: `sdk-${calls.length + 1}`, state: "new", options, hangup: vi.fn(async () => { notify(call, "hangup"); notify(call, "destroy"); }) };
      calls.push(call);
      return call;
    }),
  };
  const device = adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com");
  const connect = vi.spyOn(device, "connect");
  m.createDevice.mockResolvedValue(device);
  let n = 0;
  const failures = { nextLead: 0 };
  let intent: Record<string, unknown> | null = null;
  const diagnostics: Record<string, unknown>[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead") && failures.nextLead > 0) { failures.nextLead -= 1; return Response.json({ error: "unavailable" }, { status: 503 }); }
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${n + 1}`, businessName: `Business ${n + 1}`, phone: "+1202" + "5550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/dialer/diagnostics") { diagnostics.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }
    if (init?.method === "PATCH") return Response.json({ success: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") {
      n += 1;
      intent = { id: intentId(n), leadId: `lead-${n}`, state: "dialing", parentStatus: null, childStatus: null, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
      return Response.json({ intent: { id: intentId(n) }, callingAvailable: true, recording: "do-not-record" });
    }
    return Response.json({ intent });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  const status = (patch: Record<string, unknown>) => { intent = { ...intent!, ...patch }; };
  const settled = (patch: Record<string, unknown>) => status({ state: "terminal", finishedAt: "2026-10-22T21:20:09Z", locked: false, canStartNewIntent: true, ...patch });
  const tick = (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  return { sdk, calls, notify, connect, diagnostics, failures, status, settled, tick, current: () => calls[calls.length - 1], fetcher };
}

// Child times out (no answer event). The server ends the parked parent with normal_clearing
// about 1.5 s later; the SDK sees a remote hangup. This is 16 of the 18 Oct 22 timeouts.
async function unansweredTimeout(f: Awaited<ReturnType<typeof setup>>, parentStatus: string) {
  const call = f.current();
  f.notify(call, "ringing");
  f.status({ state: "ringing", parentStatus: "initiated", childStatus: "ringing" });
  await f.tick(1000);
  f.status({ state: "uncertain", childStatus: "no-answer" });
  await f.tick(1000);
  f.notify(call, "hangup"); f.notify(call, "destroy");
  f.settled({ parentStatus, childStatus: "no-answer" });
  await f.tick(2000);
}

it("repeated ordinary unanswered timeouts with a remote SDK hangup each advance exactly once", async () => {
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  expect(f.connect).toHaveBeenCalledTimes(1);
  for (let i = 1; i <= 3; i++) {
    await unansweredTimeout(f, "completed");
    expect(f.connect).toHaveBeenCalledTimes(i + 1);
    expect(screen.queryByText(/Session paused|needs manual review/)).toBeNull();
  }
  expect(f.sdk.newCall).toHaveBeenCalledTimes(4);
});

it("a browser-side cancel of the unanswered parent without Hang up stays guarded (Oct 22 21:19 order)", async () => {
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  await unansweredTimeout(f, "canceled");
  await f.tick(15000);
  expect(f.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Session paused/)).toBeTruthy();
});

it("Skip & next after the SDK already ended the call (call object gone, intent present) is the offered control and advances once on proof", async () => {
  const control = "Skip & next";
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  const call = f.current();
  f.notify(call, "ringing");
  f.status({ state: "ringing", parentStatus: "initiated", childStatus: "ringing" });
  await f.tick(1000);
  f.notify(call, "hangup"); f.notify(call, "destroy");
  await f.tick(500);
  expect(screen.queryByRole("button", { name: "Hang up" })).toBeNull();
  expect(screen.getByRole("button", { name: "End session" })).toBeTruthy();
  const button = screen.queryAllByRole("button", { name: control })[0];
  expect(button, `${control} must stay available while the intent is still held`).toBeTruthy();
  await act(async () => { fireEvent.click(button); });
  expect(f.fetcher.mock.calls.some(([url, init]) => String(url).endsWith(`${intentId(1)}/hangup`) && init?.method === "POST")).toBe(true);
  expect(f.connect).toHaveBeenCalledTimes(1);
  f.settled({ parentStatus: "completed", childStatus: "no-answer" });
  await f.tick(4000);
  expect(f.connect).toHaveBeenCalledTimes(2);
  await f.tick(15000);
  expect(f.connect).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Session paused/)).toBeNull();
});

it("Android: auto-advanced calls reuse the context started by Start session instead of creating suspended ones, and never pause the session", async () => {
  let created = 0;
  vi.stubGlobal("AudioContext", audioContext(() => ++created > 1));
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  for (let i = 1; i <= 3; i++) {
    expect(contexts).toHaveLength(1);
    expect(contexts[0].state).toBe("running");
    expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
    await unansweredTimeout(f, "completed");
  }
  expect(contexts).toHaveLength(1);
  expect(contexts[0].closed).toBe(false);
  expect(f.connect).toHaveBeenCalledTimes(4);
  expect(screen.queryByText(/Session paused/)).toBeNull();
});

it("Android autoplay: a rejected play() on an auto-advanced call shows Enable call audio, is attributable in diagnostics, and leaves one audio element per call", async () => {
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const play = vi.spyOn(HTMLAudioElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLAudioElement.prototype, "pause").mockImplementation(() => undefined);
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  await unansweredTimeout(f, "completed");
  expect(f.connect).toHaveBeenCalledTimes(2);
  expect(document.querySelectorAll("audio[data-crm-remote-audio]")).toHaveLength(1);
  play.mockRejectedValueOnce(new DOMException("autoplay", "NotAllowedError"));
  const call = f.current();
  call.remoteStream = new MediaStream();
  await act(async () => { f.notify(call, "active"); await Promise.resolve(); });
  await f.tick(100);
  expect(screen.getByRole("button", { name: "Enable call audio" })).toBeTruthy();
  expect(f.diagnostics.some(d => d.intentId === intentId(2) && d.remoteAudio === "blocked" && d.trigger === "remote-audio")).toBe(true);
  await act(async () => { click("Enable call audio"); });
  await f.tick(100);
  expect(screen.getByText(/Browser audio playback enabled/)).toBeTruthy();
  expect(f.diagnostics.some(d => d.intentId === intentId(2) && d.remoteAudio === "playing")).toBe(true);
  for (const d of f.diagnostics) expect(JSON.stringify(d)).not.toMatch(/\+1202|fixture|sip:/);
});

it("a transient next-lead failure after a settled call stops without retry; Complete wrap-up then Start session resumes with one call", async () => {
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const f = await setup(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.failures.nextLead = 1;
  await unansweredTimeout(f, "completed");
  await f.tick(15000);
  expect(f.connect).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole("alert").some(e => e.textContent === "unavailable")).toBe(true);
  expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { click("Complete wrap-up"); });
  await f.tick(100);
  const start = screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement;
  expect(start.disabled).toBe(false);
  await act(async () => { fireEvent.click(start); });
  await f.tick(1000);
  expect(f.connect).toHaveBeenCalledTimes(2);
  await f.tick(15000);
  expect(f.connect).toHaveBeenCalledTimes(2);
});

it("Hang up before the browser call object exists destroys the device and stays guarded as an uncertain dispatch", async () => {
  vi.stubGlobal("AudioContext", audioContext(() => false));
  const f = await setup(); vi.useFakeTimers();
  f.connect.mockImplementationOnce(() => new Promise(() => undefined));
  await act(async () => { click("Start session"); });
  await f.tick(100);
  await act(async () => { click("Hang up"); });
  expect(f.fetcher.mock.calls.some(([url, init]) => String(url).endsWith(`${intentId(1)}/hangup`) && init?.method === "POST")).toBe(true);
  expect(f.sdk.disconnect).toHaveBeenCalled();
  f.settled({ parentStatus: "canceled", childStatus: null });
  await f.tick(15000);
  expect(f.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Session paused|Call state uncertain/)).toBeTruthy();
});

it("remoteAudio diagnostics accept only the bounded playback enum", async () => {
  const { dialerDiagnosticSchema } = await import("@/lib/dialer/diagnostic-schema");
  const base = { intentId: intentId(1), generation: 1, toneStop: "", audioState: "", sdkState: "active", action: "", pollStop: "", trigger: "remote-audio" };
  for (const remoteAudio of ["idle", "playing", "blocked"]) expect(dialerDiagnosticSchema.safeParse({ ...base, remoteAudio }).success).toBe(true);
  expect(dialerDiagnosticSchema.safeParse(base).success).toBe(true);
  for (const remoteAudio of ["NotAllowedError: play() failed", "+12025550102", true]) expect(dialerDiagnosticSchema.safeParse({ ...base, remoteAudio }).success).toBe(false);
});
