// @vitest-environment jsdom
// Silent ringing: Chrome keeps AudioContext.resume() pending (it does not reject)
// when the page has no user activation. Real BrowserDialer, Telnyx adapter,
// BrowserCallControls, DialerPanel and SequentialSession; only the SDK client,
// fetch and AudioContext are fixtures. See tests/silent-ring-browser.test.ts for real Chrome.
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { BrowserCallControls } from "@/components/dialer/browser-call-controls";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));

class FixtureStream { getTracks() { return []; } getAudioTracks() { return []; } }
const sid = "PN" + "1".repeat(32);
const intentId = (n: number) => `bbbbbbb${n}-1111-4111-8111-111111111111`;
const toneText = "Local calling tone. This is not provider-confirmed ringing.";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

type Ctx = { state: string; closed: boolean; listeners: Set<() => void> };
const contexts: Ctx[] = [];
// Without activation Chrome leaves the context suspended and the resume() promise unsettled.
let activated = false;
class PendingContext {
  state = "suspended";
  closed = false;
  currentTime = 0;
  destination = {};
  listeners = new Set<() => void>();
  constructor() { contexts.push(this); }
  addEventListener(_name: string, fn: () => void) { this.listeners.add(fn); }
  removeEventListener(_name: string, fn: () => void) { this.listeners.delete(fn); }
  createOscillator() { return { frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; }
  createGain() { return { gain: { value: 0, setValueAtTime() {} }, connect() { return this; } }; }
  resume() {
    if (!activated) return new Promise<void>(() => undefined);
    this.state = "running"; this.listeners.forEach(fn => fn());
    return Promise.resolve();
  }
  close() { this.closed = true; this.state = "closed"; return Promise.resolve(); }
}

beforeEach(() => {
  contexts.length = 0; activated = false;
  vi.stubGlobal("MediaStream", FixtureStream);
  vi.stubGlobal("AudioContext", PendingContext);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.querySelectorAll("audio").forEach(a => a.remove()); });

function sdk() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const calls: { id: string; state: string; hangup: ReturnType<typeof vi.fn> }[] = [];
  const notify = (call: (typeof calls)[number], state: string) => { call.state = state; handlers.get("telnyx.notification")?.forEach(fn => fn({ type: "callUpdate", call })); };
  const client = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(),
    on(event: string, fn: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    off(event: string, fn: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)); },
    newCall: vi.fn(() => {
      const call = { id: `sdk-${calls.length + 1}`, state: "new", hangup: vi.fn(async () => { notify(call, "hangup"); notify(call, "destroy"); }) };
      calls.push(call);
      return call;
    }),
  };
  return { client, calls, notify, current: () => calls[calls.length - 1] };
}

it("manual call: a pending resume shows Enable calling tone instead of claiming a tone, and a provider hangup clears it", async () => {
  vi.useFakeTimers();
  const fixture = sdk();
  const diagnostics: Record<string, unknown>[] = [];
  let intent: Record<string, unknown> | null = null;
  const dialer = new BrowserDialer({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/telnyx/token") return Response.json({ token: "fixture", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url === "/api/dialer/diagnostics") { diagnostics.push(JSON.parse(String(init?.body))); return Response.json({ ok: true }); }
      if (url === "/api/dialer/intents" && init?.method === "POST") {
        intent = { id: intentId(1), leadId: "lead-1", state: "ringing", parentStatus: "ringing", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
        return Response.json({ intent: { id: intentId(1) }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
      }
      return Response.json({ intent });
    }) as typeof fetch,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.client, "sip:crm-park@sip.telnyx.com"),
    schedule: (fn, delay) => setTimeout(fn, delay),
    cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const controller = createRef<BrowserDialer>();
  controller.current = dialer;
  const view = render(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />);
  dialer.subscribe(() => view.rerender(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />));
  await act(async () => { await dialer.recover(); await dialer.prepare(); await dialer.start("lead-1", sid); });
  fixture.notify(fixture.current(), "ringing");
  expect(contexts[0].state).toBe("suspended");
  expect(screen.queryByText(toneText)).toBeNull();
  expect(dialer.snapshot.localTone).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(contexts[0].state).toBe("suspended");
  expect(dialer.snapshot.localTone).toBe(false);
  expect(dialer.snapshot.localToneBlocked).toBe(true);
  expect(screen.queryByText(toneText)).toBeNull();
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  expect(screen.getByText(/Browser suspended the calling tone/)).toBeTruthy();
  expect(diagnostics.some(d => d.trigger === "audio-state" && d.audioState === "suspended")).toBe(true);
  expect(dialer.snapshot.phase).not.toBe("connected");
  // The tap is the user activation: same call, same context, no redial.
  activated = true;
  await act(async () => { dialer.pageVisible(); });
  expect(contexts).toHaveLength(1);
  expect(contexts[0].state).toBe("running");
  expect(dialer.snapshot.localTone).toBe(true);
  expect(screen.getByText(toneText)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  expect(fixture.client.newCall).toHaveBeenCalledTimes(1);
  // Provider ends the browser leg (for example a rejected dispatch): no ringing continues.
  fixture.notify(fixture.current(), "hangup"); fixture.notify(fixture.current(), "destroy");
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  // The tone stops; the unlocked context stays silent for the next call until teardown.
  expect(contexts[0].closed).toBe(false);
  expect(dialer.snapshot.localTone).toBe(false);
  expect(dialer.snapshot.localToneBlocked).toBe(false);
  expect(screen.queryByText(toneText)).toBeNull();
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  dialer.dispose();
  expect(contexts[0].closed).toBe(true);
});

it("manual call: a tone that is still pending at hangup never turns into a blocked prompt afterwards", async () => {
  vi.useFakeTimers();
  const fixture = sdk();
  const dialer = new BrowserDialer({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/telnyx/token") return Response.json({ token: "fixture", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId(1) }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
      return Response.json({ intent: null });
    }) as typeof fetch,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.client, "sip:crm-park@sip.telnyx.com"),
    schedule: (fn, delay) => setTimeout(fn, delay),
    cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  await dialer.recover(); await dialer.prepare(); await dialer.start("lead-1", sid);
  dialer.hangUp();
  await vi.advanceTimersByTimeAsync(3000);
  expect(dialer.snapshot.localTone).toBe(false);
  expect(dialer.snapshot.localToneBlocked).toBe(false);
  dialer.dispose();
  expect(contexts[0].closed).toBe(true);
});

it("sequential session: each auto-advanced call with a pending resume offers Enable calling tone and the session keeps advancing", async () => {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  m.microphone.mockResolvedValue(undefined);
  const fixture = sdk();
  const device = adaptTelnyxClient(fixture.client, "sip:crm-park@sip.telnyx.com");
  const connect = vi.spyOn(device, "connect");
  m.createDevice.mockResolvedValue(device);
  let n = 0;
  let intent: Record<string, unknown> | null = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${n + 1}`, businessName: `Business ${n + 1}`, phone: "+1202" + "5550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/dialer/diagnostics" || init?.method === "PATCH") return Response.json({ ok: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") {
      n += 1;
      intent = { id: intentId(n), leadId: `lead-${n}`, state: "dialing", parentStatus: null, childStatus: null, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
      return Response.json({ intent: { id: intentId(n) }, callingAvailable: true, recording: "do-not-record" });
    }
    return Response.json({ intent });
  }));
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  vi.useFakeTimers();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await act(async () => { click("Start session"); });
  for (let i = 1; i <= 2; i++) {
    const call = fixture.current();
    fixture.notify(call, "ringing");
    intent = { ...intent!, state: "ringing", parentStatus: "initiated", childStatus: "ringing" };
    await tick(1500);
    expect(contexts.filter(c => !c.closed)).toHaveLength(1);
    expect(screen.queryByText(toneText)).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  expect(screen.getByText(/Browser suspended the calling tone/)).toBeTruthy();
    expect(screen.queryByText(/Session paused/)).toBeNull();
    fixture.notify(call, "hangup"); fixture.notify(call, "destroy");
    intent = { ...intent!, state: "terminal", parentStatus: "completed", childStatus: "no-answer", finishedAt: "2026-10-29T00:00:00Z", locked: false, canStartNewIntent: true };
    await tick(2000);
    expect(connect).toHaveBeenCalledTimes(i + 1);
  }
  // A browser that refuses without activation still gets one reused context, not one per call.
  expect(contexts).toHaveLength(1);
  expect(screen.queryByText(/Session paused/)).toBeNull();
});
