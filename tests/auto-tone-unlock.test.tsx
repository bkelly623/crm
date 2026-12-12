// @vitest-environment jsdom
// Calling tone after a delayed start. WebKit (and Chrome under a per-context
// gesture policy) only lets an AudioContext start when it is created or resumed
// inside the user's tap. Real DialerPanel, SingleLeadCall, BrowserDialer,
// SequentialSession and Telnyx adapter; the SDK client, fetch and AudioContext are fixtures.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
const rtc = vi.hoisted(() => ({ newCall: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: () => void) { if (event === "telnyx.ready") queueMicrotask(listener); }
    off() {}
    connect() {}
    disconnect() {}
    removeAllListeners() {}
    newCall(options: unknown) { return rtc.newCall(options); }
  },
}));

class FixtureStream { getTracks() { return []; } getAudioTracks() { return []; } }
const sid = "PN" + "1".repeat(32);
const intentId = (n: number) => `ccccccc${n}-1111-4111-8111-111111111111`;
const toneText = "Local calling tone. This is not provider-confirmed ringing.";

// True only while a tap's synchronous handlers run; anything after an await has lost it.
let gesture = false;
const tap = (name: string | RegExp) => {
  const element = screen.getByRole("button", { name });
  gesture = true;
  try { fireEvent.click(element); } finally { gesture = false; }
};
const audio = { contexts: [] as GestureContext[], started: 0, stopped: 0, closes: 0 };
const sounding = () => audio.started - audio.stopped;
class GestureContext {
  state = "suspended";
  allowed = gesture;
  currentTime = 0;
  destination = {};
  listeners = new Set<() => void>();
  constructor() { audio.contexts.push(this); }
  addEventListener(_name: string, fn: () => void) { this.listeners.add(fn); }
  removeEventListener(_name: string, fn: () => void) { this.listeners.delete(fn); }
  private emit(state: string) { this.state = state; this.listeners.forEach(fn => fn()); }
  resume() {
    if (this.state === "closed") return Promise.reject(new DOMException("closed", "InvalidStateError"));
    if (gesture) this.allowed = true;
    // Without a gesture the browser leaves resume() pending rather than rejecting it.
    if (!this.allowed) return new Promise<void>(() => undefined);
    if (this.state !== "running") this.emit("running");
    return Promise.resolve();
  }
  createOscillator() {
    const node = { frequency: { value: 0 }, connect() { return node; }, disconnect() {}, start() { audio.started += 1; }, stop() { audio.stopped += 1; } };
    return node;
  }
  createGain() { return { gain: { value: 0, setValueAtTime() {} }, connect() { return this; }, disconnect() {} }; }
  close() { audio.closes += 1; this.emit("closed"); return Promise.resolve(); }
}

beforeEach(() => {
  gesture = false; audio.contexts.length = 0; audio.started = 0; audio.stopped = 0; audio.closes = 0;
  vi.stubGlobal("MediaStream", FixtureStream);
  vi.stubGlobal("AudioContext", GestureContext);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.querySelectorAll("audio").forEach(a => a.remove()); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

it("manual: Call after a delayed microphone preparation plays the tone without Enable calling tone", async () => {
  const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: null, website: null };
  const number = { sid, phoneNumber: "+16105550101", friendlyName: "PA office" };
  rtc.newCall.mockReset();
  rtc.newCall.mockReturnValue({ id: "sdk-1", state: "new", on() {}, hangup: vi.fn(async () => undefined), muteAudio() {}, unmuteAudio() {} });
  const microphone = deferred<{ getTracks: () => Array<{ stop(): void }> }>();
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(() => microphone.promise) } });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [number], caller: { ...number, source: "locality" } });
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId(1) }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent: { id: intentId(1), leadId: lead.id, state: "ringing", expiresAt: "2099", parentStatus: "ringing", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
    return Response.json({ intent: null });
  }));
  const view = render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByRole("button", { name: "Call Owned fixture" });
  tap("Call Owned fixture");
  await new Promise(resolve => setTimeout(resolve, 50));
  microphone.resolve({ getTracks: () => [{ stop() {} }] });
  await waitFor(() => expect(rtc.newCall).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByText(toneText)).toBeTruthy());
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(audio.contexts).toHaveLength(1);
  expect(audio.contexts[0].state).toBe("running");
  expect(sounding()).toBe(2);
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  await act(async () => { tap("Hang up"); });
  expect(sounding()).toBe(0);
  expect(screen.queryByText(toneText)).toBeNull();
  expect(audio.closes).toBe(0);
  view.unmount();
  expect(audio.closes).toBe(1);
  expect(rtc.newCall).toHaveBeenCalledOnce();
});

it("sequential: delayed list load, automatic second and third calls, pause/resume and answer all keep one unlocked context", async () => {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  m.microphone.mockResolvedValue(undefined);
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const calls: { id: string; state: string; hangup: ReturnType<typeof vi.fn> }[] = [];
  const notify = (call: (typeof calls)[number], state: string) => { call.state = state; handlers.get("telnyx.notification")?.forEach(fn => fn({ type: "callUpdate", call })); };
  const sdk = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(),
    on(event: string, fn: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    off(event: string, fn: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)); },
    newCall: vi.fn(() => {
      const call = { id: `sdk-${calls.length + 1}`, state: "new", hangup: vi.fn(async () => { notify(call, "hangup"); notify(call, "destroy"); }) };
      calls.push(call);
      return call;
    }),
  };
  const device = adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com");
  const connect = vi.spyOn(device, "connect");
  m.createDevice.mockResolvedValue(device);
  let n = 0;
  let intent: Record<string, unknown> | null = null;
  let firstLead: ReturnType<typeof deferred<void>> | null = deferred<void>();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) {
      if (firstLead) { const wait = firstLead.promise; await wait; firstLead = null; }
      return Response.json({ lead: { id: `lead-${n + 1}`, businessName: `Business ${n + 1}`, phone: "+1202" + "5550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    }
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/dialer/diagnostics" || init?.method === "PATCH") return Response.json({ ok: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") {
      n += 1;
      intent = { id: intentId(n), leadId: `lead-${n}`, state: "dialing", parentStatus: null, childStatus: null, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
      return Response.json({ intent: { id: intentId(n) }, callingAvailable: true, recording: "do-not-record" });
    }
    if (init?.method === "POST" && url.endsWith("/hangup")) return Response.json({ requested: true });
    return Response.json({ intent });
  }));
  const view = render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  tap("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  tap("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  vi.useFakeTimers();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const status = (patch: Record<string, unknown>) => { intent = { ...intent!, ...patch }; };
  const ringing = async () => {
    const call = calls[calls.length - 1];
    notify(call, "ringing");
    status({ state: "ringing", parentStatus: "initiated", childStatus: "ringing" });
    // The parked browser leg going active is not the recipient answering.
    notify(call, "active");
    await tick(1500);
    expect(audio.contexts).toHaveLength(1);
    expect(audio.contexts[0].state).toBe("running");
    expect(sounding()).toBe(2);
    expect(screen.getByText(toneText)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
    return call;
  };
  const noAnswer = async (call: (typeof calls)[number]) => {
    notify(call, "hangup"); notify(call, "destroy");
    status({ state: "terminal", parentStatus: "completed", childStatus: "no-answer", finishedAt: "2026-11-14T00:00:00Z", locked: false, canStartNewIntent: true });
    await tick(2000);
  };

  await act(async () => { tap("Start session"); });
  // The list request outlives the tap's transient activation.
  await tick(6000);
  expect(connect).not.toHaveBeenCalled();
  firstLead!.resolve();
  await tick(100);
  expect(connect).toHaveBeenCalledTimes(1);
  await noAnswer(await ringing());
  // The first call's tone stopped; only the automatically started next call rings.
  expect(audio.stopped).toBe(2);
  expect(sounding()).toBe(2);
  // Automatic next calls: no tap at all.
  expect(connect).toHaveBeenCalledTimes(2);
  await noAnswer(await ringing());
  expect(connect).toHaveBeenCalledTimes(3);
  const third = await ringing();
  await act(async () => { tap("Pause"); });
  await noAnswer(third);
  expect(sounding()).toBe(0);
  await tick(15000);
  expect(connect).toHaveBeenCalledTimes(3);
  // Explicit resume after pause.
  await act(async () => { tap("Start session"); });
  await tick(100);
  expect(connect).toHaveBeenCalledTimes(4);
  await ringing();
  status({ state: "connected", parentStatus: "in-progress", childStatus: "in-progress" });
  await tick(2500);
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expect(sounding()).toBe(0);
  expect(screen.queryByText(toneText)).toBeNull();
  expect(audio.contexts).toHaveLength(1);
  expect(audio.closes).toBe(0);
  view.unmount();
  expect(audio.closes).toBe(1);
  expect(audio.contexts).toHaveLength(1);
  expect(sounding()).toBe(0);
});

it("controller teardown closes the shared context once and a late issuance never resurrects audio", async () => {
  const issuance = deferred<Response>();
  const dialer = new BrowserDialer({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/telnyx/token") return Response.json({ token: "fixture", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url === "/api/dialer/intents" && init?.method === "POST") return issuance.promise;
      return Response.json({ intent: null });
    }) as typeof fetch,
    microphone: async () => undefined,
    createDevice: async () => ({ on() {}, connect: vi.fn(), updateToken() {}, destroy() {} }),
    schedule: (fn, delay) => setTimeout(fn, delay),
    cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  await dialer.recover(); await dialer.prepare();
  void dialer.start("lead-1", sid);
  expect(sounding()).toBe(2);
  dialer.dispose();
  expect(sounding()).toBe(0);
  expect(audio.closes).toBe(1);
  issuance.resolve(Response.json({ intent: { id: intentId(1) }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }));
  await new Promise(resolve => setTimeout(resolve, 20));
  await dialer.enableLocalTone();
  dialer.unlockAudio();
  expect(audio.contexts).toHaveLength(1);
  expect(sounding()).toBe(0);
  expect(audio.closes).toBe(1);
});
