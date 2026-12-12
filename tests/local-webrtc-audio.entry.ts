import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { SequentialSession } from "@/components/dialer/sequential-session";

async function sequenceWithRealAudio() {
  let count = 0;
  let settled = false;
  let answered = false;
  let toneSurvivedBrowserLeg = false;
  const RealAudio = window.AudioContext;
  const opened: AudioContext[] = [];
  const energies: number[] = [];
  class Observed extends RealAudio {
    constructor() {
      super();
      const index = opened.push(this) - 1;
      const create = this.createGain.bind(this);
      this.createGain = () => {
        const node = create();
        if (index !== 0) return node;
        const analyser = this.createAnalyser();
        analyser.fftSize = 1024;
        const connect = node.connect.bind(node);
        node.connect = ((destination: AudioNode) => {
          const connected = connect(destination);
          try { connect(analyser); } catch { /* tap already attached */ }
          return connected;
        }) as typeof node.connect;
        const bins = new Uint8Array(analyser.fftSize);
        const timer = window.setInterval(() => {
          if (this.state === "closed") { window.clearInterval(timer); return; }
          analyser.getByteTimeDomainData(bins);
          let energy = 0;
          for (const sample of bins) energy += Math.abs(sample - 128);
          energies.push(energy);
        }, 250);
        return node;
      };
    }
  }
  window.AudioContext = Observed as typeof AudioContext;
  const dialer = new BrowserDialer({
    microphone: async () => undefined,
    schedule: (fn, delay) => setTimeout(fn, delay), cancel: timer => clearTimeout(timer),
    fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (String(_url).includes("token")) return Response.json({ token: "local-fixture" });
      if (String(_url).includes("/hangup") || String(_url).includes("/diagnostics")) return Response.json({ requested: true });
      if (init?.method === "POST") return Response.json({ intent: { id: `intent-${count + 1}` }, callingAvailable: true, recording: "do-not-record" });
      const live = answered && !settled;
      return Response.json({ intent: count ? { id: `intent-${count}`, leadId: `lead-${count}`, state: settled ? "terminal" : live ? "connected" : "ringing", parentStatus: settled ? "canceled" : live ? "in-progress" : "ringing", childStatus: settled ? "completed" : live ? "in-progress" : "ringing", expiresAt: "fixture", finishedAt: null, locked: !settled, canStartNewIntent: settled, recording: "do-not-record" } : null });
    }) as typeof fetch,
    createDevice: async () => ({
      on() {}, destroy() {}, updateToken() {},
      connect: async () => {
        count++; settled = false;
        const listeners = new Map<string, Array<() => void>>();
        const call = {
          on: (name: string, fn: () => void) => listeners.set(name, [...(listeners.get(name) ?? []), fn]),
          mute() {}, sendDigits() {},
          disconnect() { settled = true; listeners.get("disconnect")?.forEach(fn => fn()); },
        };
        queueMicrotask(() => listeners.get("media-active")?.forEach(fn => fn()));
        return call;
      },
    }),
  });
  const session = new SequentialSession(dialer, { selection: () => ({ listId: "local-list", callerIdSid: "local-caller", passId: "11111111-1111-4111-8111-111111111111", passVersion: 1 }), next: async () => `lead-${count + 1}` });
  try {
    await dialer.recover(); await session.start();
    await new Promise(resolve => setTimeout(resolve, 50));
    const first = opened[0];
    toneSurvivedBrowserLeg = Boolean(first && first.state !== "closed" && (dialer.snapshot.localTone || dialer.snapshot.localToneBlocked));
    if (!session.snapshot.active || !toneSurvivedBrowserLeg) throw new Error("Real AudioContext stopped sequential Start");
    await new Promise(resolve => setTimeout(resolve, 2500));
    await first.suspend();
    await new Promise(resolve => setTimeout(resolve, 50));
    const suspendBlocked = dialer.snapshot.localToneBlocked === true && dialer.snapshot.localTone === false && first.state === "suspended";
    await first.resume();
    await dialer.enableLocalTone();
    await new Promise(resolve => setTimeout(resolve, 50));
    const resumed = dialer.snapshot.localTone === true && dialer.snapshot.localToneBlocked === false && first.state === "running";
    await new Promise(resolve => setTimeout(resolve, 10500));
    if (!suspendBlocked || !resumed || first.state === "closed") throw new Error(`tone recover blocked=${suspendBlocked} resumed=${resumed} state=${first.state} localTone=${dialer.snapshot.localTone} uiBlocked=${dialer.snapshot.localToneBlocked}`);
    const loud = Math.max(0, ...energies);
    let bursts = 0;
    let high = false;
    for (const energy of energies) {
      const on = energy > Math.max(8, loud * 0.45);
      if (on && !high) bursts += 1;
      high = on;
    }
    if (bursts < 3) throw new Error("Calling tone did not produce three real bursts");
    answered = true;
    const connectedAt = performance.now() + 5000;
    while (dialer.snapshot.phase !== "connected" && performance.now() < connectedAt) await new Promise(resolve => setTimeout(resolve, 100));
    if (dialer.snapshot.phase !== "connected" || dialer.snapshot.pollingPaused) throw new Error("Connected status did not stay observable");
    await new Promise(resolve => setTimeout(resolve, 120000));
    if (dialer.snapshot.pollingPaused || dialer.snapshot.phase !== "connected" || !session.snapshot.active) throw new Error("Long connected call stopped status checks");
    let nextContextRunning = false;
    for (let expected = 2; expected <= 3; expected++) {
      dialer.hangUp();
      // Real production polling; HTTP/SDK outcomes alone are synthetic.
      const deadline = performance.now() + 3500;
      while (count < expected && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      if (count !== expected || !session.snapshot.active) throw new Error("Sequential progression failed with real AudioContext");
      if (expected === 2) nextContextRunning = opened.length === 1 && opened[0].state === "running" && dialer.snapshot.localTone;
    }
    session.stop(); dialer.hangUp(); await dialer.check();
    await new Promise(resolve => setTimeout(resolve, 50));
    const closedBeforeLast = opened.slice(0, -1).filter(context => context.state === "closed").length;
    return { count, contexts: opened.length, closedBeforeLast, toneSurvivedBrowserLeg, lastBlocked: dialer.snapshot.localToneBlocked, bursts, suspendBlocked, resumed, nextContextRunning };
  } finally { session.dispose(); dialer.dispose(); window.AudioContext = RealAudio; }
}

type Result = Record<string, string | number | boolean | null>;

function client() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = {
    id: "local-loopback",
    direction: "outbound",
    state: "new",
    options: undefined as { remoteElement?: HTMLAudioElement } | undefined,
    hangup() { return undefined; },
    muteAudio() {},
    unmuteAudio() {},
    dtmf() {},
  };
  return {
    call,
    sdk: {
      on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
      off() {},
      disconnect() {},
      removeAllListeners() {},
      newCall(options: { remoteElement?: HTMLAudioElement }) { call.options = options; return call; },
    },
  };
}

async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>(resolve => {
    const done = () => { if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", done); resolve(); } };
    pc.addEventListener("icegatheringstatechange", done);
  });
}

async function main() {
  const result: Result = { kind: "local-webrtc-loopback", telnyxCall: false };
  const probe = document.createElement("audio");
  probe.autoplay = true;
  result.autoplayAttributeAfterProperty = probe.getAttribute("autoplay");
  const context = new AudioContext();
  await context.resume();
  result.audioContextState = context.state;
  const tone = context.createOscillator();
  const level = context.createGain();
  level.gain.value = 0.4;
  const destination = context.createMediaStreamDestination();
  tone.frequency.value = 440;
  tone.connect(level);
  level.connect(destination);
  tone.start();
  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  for (const track of destination.stream.getTracks()) sender.addTrack(track, destination.stream);
  const remote = new Promise<MediaStream>(resolve => { receiver.ontrack = event => resolve(event.streams[0] ?? new MediaStream([event.track])); });
  const offer = await sender.createOffer();
  await sender.setLocalDescription(offer);
  await gather(sender);
  await receiver.setRemoteDescription(sender.localDescription!);
  const answer = await receiver.createAnswer();
  await receiver.setLocalDescription(answer);
  await gather(receiver);
  await sender.setRemoteDescription(receiver.localDescription!);
  const stream = await remote;
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: "11111111-1111-4111-8111-111111111111" } });
  const element = fixture.call.options?.remoteElement;
  if (!element) throw new Error("adapter did not mount a remote element");
  result.elementConnected = element.isConnected;
  result.adapterAutoplayAttribute = element.getAttribute("autoplay");
  result.adapterAutoplayProperty = element.autoplay;
  // Local loopback only. The installed SDK assigns srcObject inside ontrack; this page cannot open that socket.
  element.srcObject = stream;
  await element.play();
  const started = element.currentTime;
  await new Promise(resolve => setTimeout(resolve, 700));
  result.currentTimeDelta = Number((element.currentTime - started).toFixed(3));
  result.paused = element.paused;
  let bytes = 0;
  const stats = await receiver.getStats();
  stats.forEach(report => {
    if (report.type === "inbound-rtp" && report.kind === "audio") bytes = Number(report.bytesReceived ?? 0);
  });
  result.rtpBytes = bytes;
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  const source = context.createMediaStreamSource(stream);
  source.connect(analyser);
  const bins = new Uint8Array(analyser.fftSize);
  await new Promise(resolve => setTimeout(resolve, 200));
  analyser.getByteTimeDomainData(bins);
  let energy = 0;
  for (const sample of bins) energy += Math.abs(sample - 128);
  result.waveformEnergy = energy;
  result.remoteTrackLive = stream.getAudioTracks()[0]?.readyState ?? "none";
  await wrapped.disconnect?.();
  result.elementRemoved = !element.isConnected;
  result.srcCleared = element.srcObject == null;
  sender.close();
  receiver.close();
  tone.stop();
  await context.close();
  result.senderClosed = sender.connectionState;
  const cadence = await sequenceWithRealAudio();
  result.sequentialCallsWithRealAudio = cadence.count;
  result.ringContexts = cadence.contexts;
  result.ringContextsClosedBeforeLast = cadence.closedBeforeLast;
  result.toneSurvivedBrowserLeg = cadence.toneSurvivedBrowserLeg;
  result.ringBursts = cadence.bursts;
  result.suspendRecovered = cadence.suspendBlocked && cadence.resumed;
  result.nextContextRunning = cadence.nextContextRunning;
  (window as unknown as { __mediaResult?: Result }).__mediaResult = result;
}

main().catch(error => {
  (window as unknown as { __mediaResult?: Result }).__mediaResult = { kind: "local-webrtc-loopback", error: error instanceof Error ? error.message : String(error) };
});
