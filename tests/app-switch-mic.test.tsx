// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { bindDialerPageLifecycle } from "@/components/dialer/page-lifecycle";
import { dialerDiagnosticSchema } from "@/lib/dialer/diagnostic-schema";

const intentId = "11111111-1111-4111-8111-111111111111";
const connected = { id: intentId, leadId: "lead-1", state: "connected", expiresAt: "2099-01-01T00:00:00.000Z", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };

// jsdom has no MediaStreamTrack. This fixture models only the track contract a
// browser exposes (readyState, muted, enabled, mute/unmute/ended events). It does
// not capture audio and cannot show what an Android device does in the background.
class FixtureTrack extends EventTarget {
  kind = "audio"; readyState: "live" | "ended" = "live"; muted = false; enabled = true;
  constructor(private deviceId = "mic-device-1") { super(); }
  getSettings() { return { deviceId: this.deviceId }; }
  systemMute(on: boolean) { this.muted = on; this.dispatchEvent(new Event(on ? "mute" : "unmute")); }
  systemEnd() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
}
class FixtureStream {
  constructor(public tracks: FixtureTrack[] = []) {}
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
}
beforeEach(() => {
  vi.stubGlobal("MediaStream", FixtureStream);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  setVisibility("visible");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.querySelectorAll("audio").forEach(node => node.remove()); });

function setVisibility(state: "visible" | "hidden") { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); }
function switchApp(state: "visible" | "hidden") { setVisibility(state); document.dispatchEvent(new Event("visibilitychange")); }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

async function liveCall(options: { reacquire?: (deviceId: string, muted?: boolean) => Promise<void> } = {}) {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const track = new FixtureTrack();
  const local = new FixtureStream([track]);
  const call = {
    id: "call-1", direction: "outbound", state: "new",
    remoteStream: undefined as MediaStream | undefined, options: undefined as { remoteElement?: HTMLAudioElement; localStream?: MediaStream } | undefined,
    hangup: vi.fn(async () => undefined), muteAudio: vi.fn(() => { local.tracks.forEach(t => { t.enabled = false; }); }), unmuteAudio: vi.fn(), dtmf: vi.fn(),
    setAudioInDevice: vi.fn(options.reacquire ?? (async () => { local.tracks = [new FixtureTrack()]; })),
  };
  const sdk = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(),
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off(event: string, listener: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener)); },
    newCall: vi.fn((opts: { remoteElement?: HTMLAudioElement }) => { call.options = { ...opts }; return call; }),
  };
  const emitCall = (state: string) => {
    call.state = state;
    // Installed @telnyx/webrtc 2.27.10 keeps getUserMedia's stream on options.localStream.
    if (call.options && !call.options.localStream) call.options.localStream = local as unknown as MediaStream;
    handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
  };
  const requests: Array<{ url: string; method: string; body?: unknown }> = [];
  const dialer = new BrowserDialer({
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? "GET";
      requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url === "/api/dialer/intents" && method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
      if (url === `/api/dialer/intents/${intentId}`) return Response.json({ intent: connected });
      return Response.json({ intent: null });
    },
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const lifecycle = bindDialerPageLifecycle(dialer, { window, document, navigator });
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "6100000000000000001");
  emitCall("active");
  await settle();
  const diagnostics = () => requests.filter(r => r.url === "/api/dialer/diagnostics").map(r => r.body as Record<string, unknown>);
  const dispose = () => { lifecycle.dispose(); dialer.dispose(); };
  return { dialer, call, sdk, track, local, requests, diagnostics, emitCall, dispose };
}
const intentPosts = (requests: Array<{ url: string; method: string }>) => requests.filter(r => r.method === "POST" && r.url === "/api/dialer/intents").length;

it("records visibility and local microphone track state as schema-valid diagnostics during an app switch", async () => {
  const h = await liveCall();
  switchApp("hidden");
  h.track.systemMute(true);
  await settle();
  h.track.systemMute(false);
  switchApp("visible");
  await settle();
  const sent = h.diagnostics();
  for (const payload of sent) expect(dialerDiagnosticSchema.safeParse(payload).success).toBe(true);
  expect(sent.some(d => d.trigger === "visibility" && d.visibility === "hidden" && d.micTrack === "live")).toBe(true);
  expect(sent.some(d => d.trigger === "mic-track" && d.micTrack === "muted" && d.visibility === "hidden")).toBe(true);
  expect(sent.some(d => d.trigger === "mic-track" && d.micTrack === "live")).toBe(true);
  expect(sent.some(d => d.trigger === "visibility" && d.visibility === "visible")).toBe(true);
  for (const payload of sent) expect(JSON.stringify(payload)).not.toMatch(/mic-device|\+1|sip:|token/);
  // A silenced (muted) but live track is the browser/OS withholding input: no re-acquire, no teardown.
  expect(h.call.setAudioInDevice).not.toHaveBeenCalled();
  expect(h.call.hangup).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.hasCall).toBe(true);
  h.dispose();
});

it("re-acquires an ended microphone track once on foreground through the SDK, on the same call", async () => {
  const h = await liveCall();
  switchApp("hidden");
  h.track.systemEnd();
  await settle();
  expect(h.diagnostics().some(d => d.trigger === "mic-track" && d.micTrack === "ended")).toBe(true);
  // Background: nothing is re-acquired while hidden.
  expect(h.call.setAudioInDevice).not.toHaveBeenCalled();
  switchApp("visible");
  await settle();
  expect(h.call.setAudioInDevice).toHaveBeenCalledOnce();
  // Device of the ended track; the mute argument is omitted so the SDK keeps its own mute state.
  expect(h.call.setAudioInDevice.mock.calls[0]).toEqual(["mic-device-1"]);
  expect(h.diagnostics().some(d => d.trigger === "mic-track" && d.micTrack === "live")).toBe(true);
  expect(h.sdk.newCall).toHaveBeenCalledOnce();
  expect(intentPosts(h.requests)).toBe(1);
  expect(h.call.hangup).not.toHaveBeenCalled();
  expect(h.call.unmuteAudio).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.error).toBe("");
  h.dispose();
});

it("keeps one in-flight re-acquire and one try per foreground when the browser refuses", async () => {
  let release: () => void = () => {};
  const h = await liveCall({ reacquire: () => new Promise<void>(resolve => { release = resolve; }) });
  h.track.systemEnd();
  switchApp("hidden"); switchApp("visible");
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(h.call.setAudioInDevice).toHaveBeenCalledOnce();
  release(); // SDK swallowed a getUserMedia failure: the track is still ended
  await settle();
  expect(h.diagnostics().filter(d => d.trigger === "mic-track").at(-1)?.micTrack).toBe("ended");
  await settle();
  expect(h.call.setAudioInDevice).toHaveBeenCalledOnce();
  switchApp("hidden"); switchApp("visible");
  await settle();
  release();
  await settle();
  expect(h.call.setAudioInDevice).toHaveBeenCalledTimes(2);
  expect(h.call.hangup).not.toHaveBeenCalled();
  h.dispose();
});

it("keeps user mute: a muted user's ended track is re-acquired without unmuting", async () => {
  const h = await liveCall();
  h.dialer.mute();
  expect(h.dialer.snapshot.muted).toBe(true);
  h.track.systemEnd();
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(h.call.setAudioInDevice.mock.calls[0]).toHaveLength(1);
  expect(h.call.unmuteAudio).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.muted).toBe(true);
  h.dispose();
});

it("never re-acquires for an ended, held or disposed call", async () => {
  const held = await liveCall();
  held.emitCall("held");
  held.track.systemEnd();
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(held.call.setAudioInDevice).not.toHaveBeenCalled();
  held.dispose();

  const ended = await liveCall();
  ended.emitCall("hangup");
  ended.track.systemEnd();
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(ended.call.setAudioInDevice).not.toHaveBeenCalled();
  ended.dispose();

  const disposed = await liveCall();
  disposed.dispose();
  disposed.track.systemEnd();
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(disposed.call.setAudioInDevice).not.toHaveBeenCalled();
});
