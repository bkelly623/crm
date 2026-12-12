// @vitest-environment jsdom
// Architectural regression for Android Bluetooth ring routing investigation.
// Locks the CRM dual audio paths and serial-call ordering. Does NOT prove
// headset routing: jsdom has no Bluetooth, setSinkId, or OS audio mode.
import { afterEach, expect, it, vi } from "vitest";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { browserDependencies } from "@/components/dialer/voice-sdk-adapter";

const intentA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const intentB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.querySelectorAll("audio").forEach(node => node.remove());
});

it("preflight getUserMedia uses unconstrained audio:true then stops every track before Telnyx runs", async () => {
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }, { stop }] }));
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  await browserDependencies.microphone();
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true });
  expect(stop).toHaveBeenCalledTimes(2);
});

it("starts Web Audio ringback on context.destination before newCall, reuses that context after wrapUp, and never passes speakerId", async () => {
  const order: string[] = [];
  const destinations: unknown[] = [];
  let contexts = 0;
  let closed = 0;
  class Ctx {
    state = "running";
    destination = { id: "destination" };
    constructor() { contexts += 1; }
    resume() { return Promise.resolve(); }
    createBuffer() { return {}; }
    createBufferSource() {
      return { buffer: null as unknown, connect() {}, start() {} };
    }
    createOscillator() {
      const node = {
        frequency: { value: 0 },
        connect(target: unknown) { order.push("oscillator-connect"); destinations.push(target); return node; },
        start() { order.push("oscillator-start"); },
        stop() { order.push("oscillator-stop"); },
      };
      return node;
    }
    createGain() {
      const node = {
        gain: { value: 0, setValueAtTime() {} },
        connect(target: unknown) { order.push("gain-connect"); destinations.push(target); return node; },
      };
      return node;
    }
    close() { closed += 1; return Promise.resolve(); }
  }
  vi.stubGlobal("AudioContext", Ctx);

  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = {
    id: "call-1",
    direction: "outbound",
    state: "new",
    hangup: vi.fn(async () => undefined),
    muteAudio: vi.fn(),
    unmuteAudio: vi.fn(),
    dtmf: vi.fn(),
  };
  const sdk = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off(event: string, listener: (value?: unknown) => void) {
      handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener));
    },
    newCall: vi.fn((options: Record<string, unknown>) => {
      order.push("newCall");
      expect(options.audio).toBe(true);
      expect(options.remoteElement).toBeInstanceOf(HTMLAudioElement);
      expect(options).not.toHaveProperty("speakerId");
      expect(JSON.stringify(options)).not.toMatch(/speakerId|setSinkId/);
      return call;
    }),
  };

  let intent = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "t", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") {
      intent += 1;
      order.push(`intent-${intent}`);
      return Response.json({ intent: { id: intent === 1 ? intentA : intentB }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    }
    if (url.includes("/api/dialer/intents/")) {
      const id = url.split("/").pop();
      return Response.json({
        intent: {
          id, leadId: "lead-1", state: "terminal", expiresAt: "2026-01-01T00:00:00Z",
          parentStatus: "completed", childStatus: "completed", finishedAt: "2026-01-01T00:00:01Z",
          locked: false, canStartNewIntent: true, recording: "do-not-record",
        },
      });
    }
    return Response.json({ intent: null });
  });

  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => { order.push("preflight-mic"); },
    createDevice: async () => adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);

  await dialer.recover();
  dialer.unlockAudio();
  await dialer.prepare();
  expect(order).toContain("preflight-mic");
  expect(contexts).toBe(1);

  await dialer.start("lead-1", "PN" + "1".repeat(32));
  expect(order).toContain("oscillator-start");
  expect(order).toContain("newCall");
  expect(order.indexOf("oscillator-start")).toBeLessThan(order.indexOf("intent-1"));
  expect(order.indexOf("oscillator-start")).toBeLessThan(order.indexOf("newCall"));
  expect(destinations).toContainEqual({ id: "destination" });
  expect(contexts).toBe(1);
  expect(closed).toBe(0);

  await dialer.check();
  expect(dialer.snapshot.phase).toBe("wrapup");
  dialer.wrapUp();
  expect(closed).toBe(0);
  expect(contexts).toBe(1);

  const beforeSecond = order.length;
  await dialer.start("lead-2", "PN" + "1".repeat(32));
  const second = order.slice(beforeSecond);
  expect(second).toContain("oscillator-start");
  expect(second).toContain("newCall");
  expect(second.indexOf("oscillator-start")).toBeLessThan(second.indexOf("newCall"));
  expect(destinations).toContainEqual({ id: "destination" });
  // Second serial ring reuses the same unlocked AudioContext; only dispose closes it.
  expect(contexts).toBe(1);
  expect(closed).toBe(0);

  dialer.dispose();
  expect(closed).toBe(1);
});
