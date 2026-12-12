import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { bindDialerPageLifecycle } from "@/components/dialer/page-lifecycle";

// Local loopback only: no provider socket, no phone call, synthetic HTTP.
type Result = Record<string, string | number | boolean | null | string[]>;
const output = window as unknown as { __phase?: string; __result?: Result };
const intentId = "11111111-1111-4111-8111-111111111111";

async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>(resolve => {
    const done = () => { if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", done); resolve(); } };
    pc.addEventListener("icegatheringstatechange", done);
  });
}
async function loopback() {
  const context = new AudioContext();
  await context.resume();
  const tone = context.createOscillator();
  const destination = context.createMediaStreamDestination();
  tone.connect(destination); tone.start();
  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  for (const track of destination.stream.getTracks()) sender.addTrack(track, destination.stream);
  const remote = new Promise<MediaStream>(resolve => { receiver.ontrack = event => resolve(event.streams[0] ?? new MediaStream([event.track])); });
  await sender.setLocalDescription(await sender.createOffer()); await gather(sender);
  await receiver.setRemoteDescription(sender.localDescription!);
  await receiver.setLocalDescription(await receiver.createAnswer()); await gather(receiver);
  await sender.setRemoteDescription(receiver.localDescription!);
  return { stream: await remote, receiver };
}
async function rtpBytes(receiver: RTCPeerConnection) {
  let bytes = 0;
  (await receiver.getStats()).forEach(report => { if (report.type === "inbound-rtp" && report.kind === "audio") bytes = Number(report.bytesReceived ?? 0); });
  return bytes;
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const result: Result = { kind: "background-visibility-loopback", telnyxCall: false };
  const { stream, receiver } = await loopback();
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = { id: "loopback", direction: "outbound", state: "new", options: undefined as { remoteElement?: HTMLAudioElement } | undefined, remoteStream: undefined as MediaStream | undefined, hangups: 0, hangup() { this.hangups++; queueMicrotask(() => notify("hangup")); }, muteAudio() {}, unmuteAudio() {} };
  let newCalls = 0, clientDisconnects = 0, posts = 0, reads = 0;
  const sdk = {
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off() {}, removeAllListeners() {}, disconnect() { clientDisconnects++; },
    newCall(options: { remoteElement?: HTMLAudioElement }) { newCalls++; call.options = options; return call; },
  };
  const notify = (state: string) => { call.state = state; handlers.get("telnyx.notification")?.forEach(fn => fn({ type: "callUpdate", call })); };
  const dialer = new BrowserDialer({
    microphone: async () => undefined,
    schedule: (fn, delay) => setTimeout(fn, delay), cancel: timer => clearTimeout(timer),
    createDevice: async () => adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com"),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("token")) return Response.json({ token: "local-fixture" });
      if (url.includes("/diagnostics") || url.includes("/hangup")) return Response.json({ requested: true });
      if (init?.method === "POST") { posts++; return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }); }
      if (url.includes(intentId)) reads++;
      return Response.json({ intent: posts ? { id: intentId, leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", expiresAt: "fixture", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } : null });
    }) as typeof fetch,
  });
  const wakeEvents: string[] = [];
  const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void>; addEventListener: (type: string, fn: () => void) => void }> } }).wakeLock;
  result.wakeLockSupported = Boolean(wakeLock);
  if (wakeLock) {
    const original = wakeLock.request.bind(wakeLock);
    wakeLock.request = async (type) => {
      wakeEvents.push(`request:${document.visibilityState}`);
      try {
        const sentinel = await original(type);
        wakeEvents.push("granted");
        sentinel.addEventListener("release", () => wakeEvents.push(`released:${document.visibilityState}`));
        return sentinel;
      } catch (error) { wakeEvents.push(`refused:${error instanceof Error ? error.name : "error"}`); throw error; }
    };
  }
  const lifecycle = bindDialerPageLifecycle(dialer);
  const log: string[] = [];
  document.addEventListener("visibilitychange", () => log.push(document.visibilityState));
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "caller-1");
  const element = call.options?.remoteElement;
  if (!element) throw new Error("adapter did not mount a remote element");
  call.remoteStream = stream;
  notify("active");
  for (let i = 0; i < 60 && dialer.snapshot.phase !== "connected"; i++) await wait(100);
  if (dialer.snapshot.phase !== "connected") throw new Error(`phase ${dialer.snapshot.phase}`);
  await wait(500);
  result.remoteAudioBeforeHide = dialer.snapshot.remoteAudio;
  const hiddenAt = new Promise<void>(resolve => document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") resolve(); }));
  const visibleAt = new Promise<void>(resolve => document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && log.includes("hidden")) resolve(); }));
  output.__phase = "connected";
  await hiddenAt;
  const hiddenTime = element.currentTime, hiddenBytes = await rtpBytes(receiver), readsAtHide = reads;
  result.phaseWhileHidden = dialer.snapshot.phase;
  await visibleAt;
  const readsBeforeVisibleRead = readsAtHide;
  result.currentTimeAdvancedWhileHidden = Number((element.currentTime - hiddenTime).toFixed(3));
  result.rtpBytesWhileHidden = (await rtpBytes(receiver)) - hiddenBytes;
  await wait(1500);
  result.visibilityLog = log;
  result.phaseAfterVisible = dialer.snapshot.phase;
  result.error = dialer.snapshot.error || null;
  result.hasCall = dialer.snapshot.hasCall;
  result.remoteAudioAfterVisible = dialer.snapshot.remoteAudio;
  result.elementConnected = element.isConnected;
  result.elementPaused = element.paused;
  result.trackState = stream.getAudioTracks()[0]?.readyState ?? "none";
  result.newCalls = newCalls; result.posts = posts; result.hangups = call.hangups; result.clientDisconnects = clientDisconnects;
  result.readsSinceHide = reads - readsBeforeVisibleRead;
  result.wakeEvents = [...wakeEvents];
  dialer.hangUp();
  await wait(200);
  result.wakeEventsAfterHangup = [...wakeEvents];
  lifecycle.dispose(); dialer.dispose(); receiver.close();
  output.__result = result;
}
main().catch(error => { output.__result = { kind: "background-visibility-loopback", failure: error instanceof Error ? error.message : String(error) }; });
