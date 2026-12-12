// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { BrowserCallControls } from "@/components/dialer/browser-call-controls";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const intentId = "11111111-1111-4111-8111-111111111111";
const tones = { started: 0, stopped: 0, resumed: 0, closed: 0, frequencies: [] as number[], levels: [] as number[] };

class FakeAudioContext {
  state = "suspended";
  destination = {};
  constructor() { tones.started += 1; }
  resume() { tones.resumed += 1; this.state = "running"; return Promise.resolve(); }
  createOscillator() {
    const tone = { frequency: { value: 0 }, connect() { return tone; }, start() { tones.frequencies.push(tone.frequency.value); }, stop() { tones.stopped += 1; } };
    return tone;
  }
  createGain() {
    let level = 0;
    const gain = {};
    Object.defineProperty(gain, "value", { get: () => level, set: value => { level = value; tones.levels.push(value); } });
    return { gain, connect() { return this; } };
  }
  close() { tones.closed += 1; return Promise.resolve(); }
}

function client() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = { id: "call-1", direction: "outbound", state: "new", hangup: vi.fn(async () => undefined), muteAudio: vi.fn(), unmuteAudio: vi.fn(), dtmf: vi.fn() };
  return {
    call,
    emit(state: string) {
      call.state = state;
      handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
    },
    sdk: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(),
      on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
      off(event: string, listener: (value?: unknown) => void) {
        handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener));
      },
      newCall: vi.fn(() => call),
    },
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); tones.started = 0; tones.stopped = 0; tones.resumed = 0; tones.closed = 0; tones.frequencies = []; tones.levels = []; });

it("plays a user-started ringback only while dialing or ringing, and does not call local active connected", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const fixture = client();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const controller = createRef<BrowserDialer>();
  controller.current = dialer;
  const view = render(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />);
  dialer.subscribe(() => view.rerender(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />));
  await dialer.recover();
  expect(tones.started).toBe(0);
  await dialer.prepare();
  expect(tones.started).toBe(0);
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  expect(tones.started).toBe(1);
  expect(tones.resumed).toBe(1);
  expect(tones.frequencies).toEqual([440, 480]);
  expect(screen.getByText("Calling / waiting for answer")).toBeTruthy();
  expect(screen.getByText("Local calling tone. This is not provider-confirmed ringing.")).toBeTruthy();
  expect(screen.queryByText("Recipient connected")).toBeNull();
  fixture.emit("ringing");
  expect(tones.stopped).toBe(0);
  expect(screen.queryByText("Recipient connected")).toBeNull();
  fixture.emit("active");
  expect(tones.stopped).toBe(0);
  expect(dialer.snapshot.browserLegActive).toBe(true);
  expect(dialer.snapshot.localTone).toBe(true);
  expect(screen.getByText("Local calling tone. This is not provider-confirmed ringing.")).toBeTruthy();
  expect(dialer.snapshot.phase).not.toBe("connected");
  expect(screen.getByText("Calling / waiting for answer")).toBeTruthy();
  expect(screen.queryByText("Recipient connected")).toBeNull();
  fetcher.mockImplementation(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    return Response.json({ intent: { id: intentId, leadId: "lead-1", state: "connected", expiresAt: "2026-01-01T00:00:00Z", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
  });
  await dialer.check();
  expect(dialer.snapshot.phase).toBe("connected");
  expect(tones.stopped).toBe(2);
  expect(dialer.snapshot.localTone).toBe(false);
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  expect(screen.queryByText("Calling / waiting for answer")).toBeNull();
  expect(screen.queryByText("Local calling tone. This is not provider-confirmed ringing.")).toBeNull();
  dialer.dispose();
});

it("repeats 2s on and 4s off through browser-leg active and past 40s until the child is answered", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const fixture = client();
  let placed = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") { placed = true; return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }); }
    if (!placed) return Response.json({ intent: null });
    return Response.json({ intent: { id: intentId, leadId: "lead-1", state: "ringing", expiresAt: "2026-01-01T00:00:00Z", parentStatus: "in-progress", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  fixture.emit("active");
  expect(dialer.snapshot.localTone).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(tones.levels.at(-1)).toBe(0);
  await vi.advanceTimersByTimeAsync(4000);
  expect(tones.levels.at(-1)).toBe(0.04);
  await vi.advanceTimersByTimeAsync(2000);
  expect(tones.levels.at(-1)).toBe(0);
  await vi.advanceTimersByTimeAsync(4000);
  expect(tones.levels.at(-1)).toBe(0.04);
  await vi.advanceTimersByTimeAsync(40000);
  expect(tones.closed).toBe(0);
  expect(dialer.snapshot.localTone).toBe(true);
  dialer.mute();
  expect(dialer.snapshot.muted).toBe(true);
  expect(dialer.snapshot.localTone).toBe(true);
  fetcher.mockImplementation(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    return Response.json({ intent: { id: intentId, leadId: "lead-1", state: "ringing", expiresAt: "2026-01-01T00:00:00Z", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
  });
  await dialer.check();
  expect(tones.stopped).toBe(2);
  expect(dialer.snapshot.localTone).toBe(false);
  fixture.emit("active");
  // The silent context is reused for the next call; only controller teardown closes it.
  expect(tones.closed).toBe(0);
  expect(dialer.snapshot.localTone).toBe(false);
  dialer.dispose();
  expect(tones.closed).toBe(1);
});

it("shows a recoverable suspended tone without claiming it is playing", async () => {
  class Suspended extends FakeAudioContext {
    resume() { tones.resumed += 1; this.state = "suspended"; return Promise.resolve(); }
  }
  vi.stubGlobal("AudioContext", Suspended);
  const fixture = client();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const controller = createRef<BrowserDialer>();
  controller.current = dialer;
  const view = render(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />);
  dialer.subscribe(() => view.rerender(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />));
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  await waitFor(() => expect(dialer.snapshot.localToneBlocked).toBe(true));
  expect(dialer.snapshot.localTone).toBe(false);
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  expect(screen.getByText(/Browser suspended the calling tone/)).toBeTruthy();
  expect(screen.queryByText("Local calling tone. This is not provider-confirmed ringing.")).toBeNull();
  Suspended.prototype.resume = function () { tones.resumed += 1; this.state = "running"; return Promise.resolve(); };
  await dialer.enableLocalTone();
  expect(dialer.snapshot.localTone).toBe(true);
  expect(dialer.snapshot.localToneBlocked).toBe(false);
  fixture.emit("held");
  expect(dialer.snapshot.localTone).toBe(true);
  expect(tones.closed).toBe(0);
  dialer.dispose();
});

it("keeps the calling tone for pre-ring child statuses and stops it for answer or a terminal child", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const fixture = client();
  let childStatus: string | null = "queued";
  let placed = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") { placed = true; return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }); }
    if (!placed) return Response.json({ intent: null });
    return Response.json({ intent: { id: intentId, leadId: "lead-1", state: childStatus === "in-progress" ? "connected" : "dialing", expiresAt: "2026-01-01T00:00:00Z", parentStatus: "in-progress", childStatus, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  await dialer.check();
  expect(childStatus).toBe("queued");
  expect(dialer.snapshot.localTone).toBe(true);
  expect(tones.closed).toBe(0);
  childStatus = "initiated";
  await dialer.check();
  expect(dialer.snapshot.localTone).toBe(true);
  expect(tones.closed).toBe(0);
  childStatus = "in-progress";
  await dialer.check();
  expect(dialer.snapshot.localTone).toBe(false);
  expect(tones.stopped).toBe(2);
  dialer.dispose();
});

it("shows the tone control when the context suspends after it had started", async () => {
  const contexts: Array<FakeAudioContext & { listeners: Set<() => void>; suspend(): void }> = [];
  class Live extends FakeAudioContext {
    listeners = new Set<() => void>();
    constructor() { super(); contexts.push(this); }
    addEventListener(_name: string, fn: () => void) { this.listeners.add(fn); }
    removeEventListener(_name: string, fn: () => void) { this.listeners.delete(fn); }
    suspend() { this.state = "suspended"; this.listeners.forEach(fn => fn()); }
  }
  vi.stubGlobal("AudioContext", Live);
  const fixture = client();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const controller = createRef<BrowserDialer>();
  controller.current = dialer;
  const view = render(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />);
  dialer.subscribe(() => view.rerender(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />));
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  await waitFor(() => expect(dialer.snapshot.localTone).toBe(true));
  contexts[0].suspend();
  expect(dialer.snapshot.localTone).toBe(false);
  expect(dialer.snapshot.localToneBlocked).toBe(true);
  expect(tones.closed).toBe(0);
  expect(screen.queryByRole("button", { name: "Enable calling tone" })).toBeNull();
  expect(screen.getByText(/Browser suspended the calling tone/)).toBeTruthy();
  contexts[0].state = "running";
  await dialer.enableLocalTone();
  expect(dialer.snapshot.localTone).toBe(true);
  expect(dialer.snapshot.localToneBlocked).toBe(false);
  dialer.dispose();
});
