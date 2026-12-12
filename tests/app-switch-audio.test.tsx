// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { bindDialerPageLifecycle } from "@/components/dialer/page-lifecycle";

const intentId = "11111111-1111-4111-8111-111111111111";
const connected = { id: intentId, leadId: "lead-1", state: "connected", expiresAt: "2099-01-01T00:00:00.000Z", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };

// jsdom 26 has no MediaStream and no media pipeline. This models only the element
// contract a browser exposes: paused, play() and the pause/playing events.
class FixtureStream { getTracks() { return []; } getAudioTracks() { return []; } }
const media = { paused: new WeakMap<HTMLMediaElement, boolean>(), denyPlay: false, pendingPlay: false, resolvers: [] as Array<() => void> };
beforeEach(() => {
  vi.stubGlobal("MediaStream", FixtureStream);
  media.paused = new WeakMap(); media.denyPlay = false; media.pendingPlay = false; media.resolvers = [];
  Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, get(this: HTMLMediaElement) { return media.paused.get(this) ?? true; } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    if (media.denyPlay) return Promise.reject(new DOMException("blocked", "NotAllowedError"));
    const start = () => { media.paused.set(this, false); this.dispatchEvent(new Event("playing")); };
    if (media.pendingPlay) return new Promise<void>(resolve => { media.resolvers.push(() => { start(); resolve(); }); });
    start();
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (media.paused.get(this) === false) { media.paused.set(this, true); this.dispatchEvent(new Event("pause")); }
  });
  setVisibility("visible");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLMediaElement.prototype as { paused?: boolean }).paused;
  document.querySelectorAll("audio").forEach(node => node.remove());
});

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
function switchApp(state: "visible" | "hidden") { setVisibility(state); document.dispatchEvent(new Event("visibilitychange")); }
// What the OS/browser does to a backgrounded page's media: the element pauses on its own.
function systemPause(audio: HTMLMediaElement) { media.paused.set(audio, true); audio.dispatchEvent(new Event("pause")); }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

async function liveCall() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = { id: "call-1", direction: "outbound", state: "new", remoteStream: undefined as MediaStream | undefined, options: undefined as { remoteElement?: HTMLAudioElement } | undefined, hangup: vi.fn(async () => undefined), muteAudio: vi.fn(), unmuteAudio: vi.fn(), dtmf: vi.fn() };
  const sdk = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(),
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off(event: string, listener: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener)); },
    newCall: vi.fn((options: { remoteElement?: HTMLAudioElement }) => { call.options = options; return call; }),
  };
  const emitCall = (state: string, stream?: MediaStream) => {
    call.state = state;
    if (stream && call.options?.remoteElement) {
      call.remoteStream = stream;
      // Installed @telnyx/webrtc 2.27.10 attachMediaStream: autoplay/playsinline + srcObject, no play().
      const element = call.options.remoteElement;
      if (!element.getAttribute("autoplay")) element.setAttribute("autoplay", "autoplay");
      element.srcObject = stream;
    }
    handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
  };
  const requests: Array<{ url: string; method: string }> = [];
  const dialer = new BrowserDialer({
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? "GET";
      requests.push({ url, method });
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
  const stream = new MediaStream();
  emitCall("active", stream);
  await settle();
  const audio = call.options!.remoteElement!;
  const dispose = () => { lifecycle.dispose(); dialer.dispose(); };
  return { dialer, call, sdk, audio, stream, requests, emitCall, dispose };
}
const playCalls = () => vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
const intentPosts = (requests: Array<{ url: string; method: string }>) => requests.filter(r => r.method === "POST" && r.url === "/api/dialer/intents").length;

it("resumes the same live call's paused remote audio after an app switch without redialing", async () => {
  const h = await liveCall();
  expect(h.dialer.snapshot.remoteAudio).toBe("playing");
  switchApp("hidden");
  media.denyPlay = true; // a backgrounded page may not be allowed to restart playback
  systemPause(h.audio);
  await settle();
  expect(h.dialer.snapshot.remoteAudio).not.toBe("playing");
  media.denyPlay = false;
  switchApp("visible");
  await settle();
  expect(h.dialer.snapshot.remoteAudio).toBe("playing");
  expect(h.audio.paused).toBe(false);
  expect(h.call.options!.remoteElement).toBe(h.audio);
  expect(h.audio.isConnected).toBe(true);
  expect(h.audio.srcObject).toBe(h.stream);
  expect(h.sdk.newCall).toHaveBeenCalledOnce();
  expect(intentPosts(h.requests)).toBe(1);
  expect(h.call.hangup).not.toHaveBeenCalled();
  expect(h.sdk.disconnect).not.toHaveBeenCalled();
  expect(h.dialer.snapshot.hasCall).toBe(true);
  expect(h.dialer.snapshot.error).toBe("");
  // Foreground status reconciliation still reads the same intent.
  expect(h.requests.some(r => r.method === "GET" && r.url === `/api/dialer/intents/${intentId}`)).toBe(true);
  h.dispose();
});

it("resumes a pause while still visible on the same element", async () => {
  const h = await liveCall();
  systemPause(h.audio);
  await settle();
  expect(h.dialer.snapshot.remoteAudio).toBe("playing");
  expect(h.audio.paused).toBe(false);
  expect(h.audio.srcObject).toBe(h.stream);
  h.dispose();
});

it("reports a refused resume as blocked, retries only on bounded events, then a tap restores it", async () => {
  const h = await liveCall();
  const before = playCalls();
  media.denyPlay = true;
  systemPause(h.audio);
  await settle();
  expect(h.dialer.snapshot.remoteAudio).toBe("blocked");
  for (let i = 0; i < 3; i++) { systemPause(h.audio); await settle(); }
  expect(playCalls() - before).toBeLessThanOrEqual(3);
  for (let i = 0; i < 5; i++) { switchApp("hidden"); switchApp("visible"); await settle(); }
  // One attempt per foreground event at most; never a self-retriggering loop.
  expect(playCalls() - before).toBeLessThanOrEqual(3 + 5);
  expect(h.dialer.snapshot.remoteAudio).toBe("blocked");
  media.denyPlay = false;
  await h.dialer.enableRemoteAudio();
  expect(h.dialer.snapshot.remoteAudio).toBe("playing");
  expect(h.sdk.newCall).toHaveBeenCalledOnce();
  expect(intentPosts(h.requests)).toBe(1);
  h.dispose();
});

it("keeps user mute while remote playback resumes", async () => {
  const h = await liveCall();
  h.dialer.mute();
  expect(h.call.muteAudio).toHaveBeenCalledOnce();
  switchApp("hidden");
  systemPause(h.audio);
  switchApp("visible");
  await settle();
  expect(h.dialer.snapshot.remoteAudio).toBe("playing");
  expect(h.audio.paused).toBe(false);
  expect(h.dialer.snapshot.muted).toBe(true);
  expect(h.call.unmuteAudio).not.toHaveBeenCalled();
  h.dispose();
});

it("a late play promise after hangup cannot resurrect audio, and ended calls are not resumed", async () => {
  const h = await liveCall();
  media.pendingPlay = true;
  systemPause(h.audio);
  await settle();
  expect(media.resolvers).toHaveLength(1);
  h.emitCall("hangup");
  await settle();
  const after = playCalls();
  media.resolvers.forEach(resolve => resolve());
  await settle();
  expect(h.audio.isConnected).toBe(false);
  expect(h.audio.srcObject).toBeNull();
  expect(h.dialer.snapshot.remoteAudio).toBe("idle");
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(playCalls()).toBe(after);
  h.dispose();
});

it("dispose detaches media listeners so a later pause or foreground never plays", async () => {
  const h = await liveCall();
  const audio = h.audio;
  h.dispose();
  const after = playCalls();
  media.paused.set(audio, false);
  systemPause(audio);
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(playCalls()).toBe(after);
});

it("resumes once when a recovering call becomes active again, on the same element", async () => {
  const h = await liveCall();
  h.emitCall("recovering");
  media.denyPlay = true;
  systemPause(h.audio);
  await settle();
  expect(h.dialer.snapshot.remoteAudio).toBe("blocked");
  media.denyPlay = false;
  h.emitCall("active");
  await settle();
  expect(h.audio.paused).toBe(false);
  expect(h.audio.srcObject).toBe(h.stream);
  expect(h.sdk.newCall).toHaveBeenCalledOnce();
  expect(intentPosts(h.requests)).toBe(1);
  h.dispose();
});

it("does not resume while the call is held or reconnecting", async () => {
  const h = await liveCall();
  h.emitCall("held");
  const before = playCalls();
  systemPause(h.audio);
  switchApp("hidden"); switchApp("visible");
  await settle();
  expect(playCalls()).toBe(before);
  h.dispose();
});
