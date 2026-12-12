// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Call } from "@telnyx/webrtc";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

// Drives the installed @telnyx/webrtc 2.27.10 Call class: its real hangup(),
// setState(), handleMessage(BYE) and _finalize(). Only the websocket session and
// the RTCPeerConnection are faked; notification delivery is synchronous like Tt().
const ACTIVE = 7;
const intentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const park = "sip:park@example.com";
class FakeTrack { readyState = "live"; stop = vi.fn(() => { this.readyState = "ended"; }); }
class FakeMediaStream { constructor(private tracks: FakeTrack[]) {} getTracks() { return this.tracks; } }
const live = { id: intentId, leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
const settled = (legs: Record<string, unknown> = {}) => ({ ...live, state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T20:00:00Z", locked: false, canStartNewIntent: true, ...legs });
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("MediaStream", FakeMediaStream); vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ""; });

async function harness(options: { execute?: () => Promise<unknown>; finalizeThrows?: boolean } = {}) {
  const execute = vi.fn(options.execute ?? (async () => ({})));
  const session = { sessionid: "s", uuid: "u", options: {}, mediaConstraints: { audio: true, video: false }, calls: {}, execute, startSignalingHealthMonitor: vi.fn(), ...(options.finalizeThrows ? {} : { trackCallReportUpload: vi.fn() }) };
  type SdkCall = { state: string; peer: unknown; options: Record<string, unknown>; setState(state: number): void; hangup(...args: unknown[]): Promise<void>; handleMessage(message: unknown): void; _dispatchNotification(notification: unknown): void };
  const call = new (Call as unknown as new (session: unknown, options: unknown) => SdkCall)(session, { destinationNumber: park, audio: true });
  const mic = new FakeTrack(), remote = new FakeTrack(), peer = { close: vi.fn(), tryCollectTimings: vi.fn() };
  call.options.localStream = new FakeMediaStream([mic]); call.options.remoteStream = new FakeMediaStream([remote]); call.peer = peer;
  const listeners: ((notification?: unknown) => void)[] = [];
  call._dispatchNotification = notification => { for (const fn of [...listeners].reverse()) fn(notification); };
  const client = {
    on: (event: string, fn: (value?: unknown) => void) => { if (event === "telnyx.notification") listeners.push(fn); },
    off: (_event: string, fn: (value?: unknown) => void) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    newCall: vi.fn(() => call), disconnect: vi.fn(), removeAllListeners: vi.fn(),
  };
  let status: unknown = null;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("token")) return Response.json({ token: "fixture", provider: "telnyx", parkDestination: park });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" });
    if (url.endsWith("/hangup")) return Response.json({ requested: true });
    if (url.includes("/diagnostics")) return Response.json({ ok: true });
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent: status });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({ fetch: fetcher, microphone: async () => undefined, createDevice: async () => adaptTelnyxClient(client, park), schedule: (fn, ms) => setTimeout(fn, ms), cancel: timer => clearTimeout(timer), tokenPath: "/api/telnyx/token" });
  await dialer.recover(); await dialer.prepare();
  await dialer.start("lead-1", "PN-fixture");
  call.setState(ACTIVE);
  status = live; await dialer.check();
  expect(dialer.snapshot).toMatchObject({ phase: "connected", hasCall: true, browserLegActive: true, autoAdvanceSafe: true, error: "" });
  expect(document.querySelector("[data-crm-remote-audio]")).not.toBeNull();
  return { call, execute, mic, remote, peer, listeners, dialer, fetcher, serve: (value: unknown) => { status = value; }, hangupPosts: () => fetcher.mock.calls.filter(([url]) => String(url).endsWith("/hangup")).length };
}

it("local Hang up: SDK enters hangup synchronously, BYE acked, media finalized, proof keeps auto-advance safe", async () => {
  const h = await harness();
  h.dialer.hangUp();
  expect(h.call.state).toBe("hangup");
  expect(h.dialer.snapshot.hasCall).toBe(false);
  expect(document.querySelector("[data-crm-remote-audio]")).toBeNull();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.call.state).toBe("destroy");
  expect(h.execute).toHaveBeenCalledTimes(1);
  expect(h.mic.stop).toHaveBeenCalled();
  expect(h.remote.stop).toHaveBeenCalled();
  expect(h.peer.close).toHaveBeenCalled();
  h.serve(settled({ parentStatus: "canceled" })); await h.dialer.check();
  expect(h.dialer.snapshot).toMatchObject({ phase: "wrapup", terminalProof: true, autoAdvanceSafe: true, error: "" });
  const sdkHangup = vi.spyOn(h.call, "hangup");
  h.dialer.hangUp("skip");
  expect(sdkHangup).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.autoAdvanceSafe).toBe(true);
});

it("server-first BYE: SDK finalizes media synchronously with no app hangup; a later Hang up/Skip only reconciles", async () => {
  const h = await harness();
  h.call.handleMessage({ method: "telnyx_rtc.bye", params: {} });
  expect(h.call.state).toBe("destroy");
  expect(h.execute).not.toHaveBeenCalled();
  expect(h.mic.stop).toHaveBeenCalled();
  expect(h.dialer.snapshot).toMatchObject({ hasCall: false, phase: "reconciling", error: "", autoAdvanceSafe: true });
  const sdkHangup = vi.spyOn(h.call, "hangup");
  h.dialer.hangUp("skip");
  expect(sdkHangup).not.toHaveBeenCalled();
  expect(h.hangupPosts()).toBe(1);
  h.serve(settled()); await vi.advanceTimersByTimeAsync(2000);
  expect(h.dialer.snapshot).toMatchObject({ phase: "wrapup", terminalProof: true, autoAdvanceSafe: true, error: "" });
});

// Characterization, not a desired-behavior assertion: when the server BYE removes the
// browser call before the click, no explicit-hangup provenance is recorded, so a
// parent "canceled" is classified as failure. Whether production parents are stored
// as canceled/failed in this order needs DB parent_status/child_status evidence.
it("CHARACTERIZATION server-first BYE then Hang up, parent canceled: classified as failure (needs DB evidence)", async () => {
  const h = await harness();
  h.call.handleMessage({ method: "telnyx_rtc.bye", params: {} });
  h.dialer.hangUp();
  h.serve(settled({ parentStatus: "canceled" })); await vi.advanceTimersByTimeAsync(2000);
  expect(h.dialer.snapshot).toMatchObject({ phase: "wrapup", terminalProof: true, autoAdvanceSafe: false });
  expect(h.dialer.snapshot.error).toMatch(/Call failed or was canceled/);
});

it("BYE never acknowledged: SDK resolves at its 5s cap and finalizes media before the dialer's 8s failure timer", async () => {
  const h = await harness({ execute: () => new Promise(() => undefined) });
  h.dialer.hangUp();
  await vi.advanceTimersByTimeAsync(4999);
  expect(h.call.state).toBe("hangup");
  expect(h.mic.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(h.call.state).toBe("destroy");
  expect(h.mic.stop).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(h.dialer.snapshot.error).toBe("");
  expect(h.dialer.snapshot.autoAdvanceSafe).toBe(true);
});

it("BYE rejected (call already gone server-side): SDK swallows it, finalizes media, resolves", async () => {
  const h = await harness({ execute: async () => { throw new Error("CALL DOES NOT EXIST"); } });
  h.dialer.hangUp();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.call.state).toBe("destroy");
  expect(h.mic.stop).toHaveBeenCalled();
  expect(h.dialer.snapshot.error).toBe("");
  expect(h.dialer.snapshot.autoAdvanceSafe).toBe(true);
});

it("_finalize throwing after media release rejects SDK hangup; the dialer then reports failure and stays unsafe after proof", async () => {
  const h = await harness({ finalizeThrows: true });
  h.dialer.hangUp();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.call.state).toBe("destroy");
  expect(h.mic.stop).toHaveBeenCalled();
  expect(h.peer.close).toHaveBeenCalled();
  expect(h.dialer.snapshot.error).toMatch(/Hang up did not finish/);
  h.serve(settled()); await h.dialer.check();
  expect(h.dialer.snapshot).toMatchObject({ terminalProof: true, autoAdvanceSafe: false });
});

it("a notification subscriber throwing on hangup rejects SDK hangup before finalize: no local media cleanup guarantee", async () => {
  const h = await harness();
  h.listeners.push(notification => { if ((notification as { call?: { state?: string } })?.call?.state === "hangup") throw new Error("subscriber failed"); });
  h.dialer.hangUp();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.call.state).toBe("hangup");
  expect(h.mic.stop).not.toHaveBeenCalled();
  expect(h.peer.close).not.toHaveBeenCalled();
  expect(h.execute).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.hasCall).toBe(true);
  expect(h.dialer.snapshot.error).toMatch(/Hang up did not finish/);
  expect(document.querySelector("[data-crm-remote-audio]")).toBeNull();
});
