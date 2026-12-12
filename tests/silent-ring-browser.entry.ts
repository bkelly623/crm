import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

type Result = Record<string, string | number | boolean | null>;
const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const RealAudio = window.AudioContext;
const opened: AudioContext[] = [];
const energies: number[][] = [];
class Observed extends RealAudio {
  constructor() {
    super();
    const index = opened.push(this) - 1;
    energies[index] = [];
    const create = this.createGain.bind(this);
    this.createGain = () => {
      const node = create();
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
        energies[index].push(energy);
      }, 200);
      return node;
    };
  }
}
window.AudioContext = Observed as typeof AudioContext;

function sdk() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  let call = { id: "", direction: "outbound", state: "new", hangup() { return undefined; }, muteAudio() {}, unmuteAudio() {}, dtmf() {} };
  return {
    emit(state: string) { call.state = state; handlers.get("telnyx.notification")?.forEach(fn => fn({ type: "callUpdate", call })); },
    client: {
      on(event: string, fn: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
      off(event: string, fn: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== fn)); },
      disconnect() {}, removeAllListeners() {},
      newCall() { call = { ...call, id: `call-${Math.random()}`, state: "trying" }; return call; },
    },
  };
}

async function main() {
  const result: Result = { kind: "silent-ring-probe", userActivationAtLoad: navigator.userActivation?.hasBeenActive ?? null };
  const button = document.createElement("button");
  button.textContent = "Enable calling tone";
  Object.assign(button.style, { position: "fixed", left: "0", top: "0", width: "200px", height: "100px" });
  document.body.appendChild(button);
  let clicked: () => void = () => undefined;
  const click = new Promise<void>(resolve => { clicked = resolve; });
  const fixture = sdk();
  let call = 0;
  let settled = false;
  const dialer = new BrowserDialer({
    microphone: async () => undefined,
    schedule: (fn, delay) => setTimeout(fn, delay), cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
    createDevice: async () => adaptTelnyxClient(fixture.client, "sip:crm-park@sip.telnyx.com"),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/telnyx/token") return Response.json({ token: "local-fixture", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url.includes("/hangup") || url.includes("/diagnostics")) return Response.json({ requested: true });
      if (url === "/api/dialer/intents" && init?.method === "POST") { call += 1; settled = false; return Response.json({ intent: { id: ids[call - 1] }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }); }
      if (!call) return Response.json({ intent: null });
      const id = ids[call - 1];
      return Response.json({ intent: settled
        ? { id, leadId: `lead-${call}`, state: "terminal", expiresAt: "fixture", parentStatus: "completed", childStatus: "no-answer", finishedAt: "fixture", locked: false, canStartNewIntent: true, recording: "do-not-record" }
        : { id, leadId: `lead-${call}`, state: "ringing", expiresAt: "fixture", parentStatus: "ringing", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" } });
    }) as typeof fetch,
  });
  button.addEventListener("click", () => { void dialer.enableLocalTone(); clicked(); });
  const view = (prefix: string, index: number, from = 0) => {
    result[`${prefix}ContextState`] = opened[index]?.state ?? "none";
    result[`${prefix}LocalTone`] = dialer.snapshot.localTone;
    result[`${prefix}LocalToneBlocked`] = dialer.snapshot.localToneBlocked;
    result[`${prefix}Energy`] = Math.max(0, ...(energies[index] ?? []).slice(from));
  };
  try {
    await dialer.recover();
    await dialer.prepare();
    // Manual Call before this document has any user activation (fresh tab, reload, deep link).
    await dialer.start("lead-1", "PN" + "1".repeat(32));
    fixture.emit("ringing");
    await wait(1500);
    view("noActivation", 0);
    (window as unknown as { __stage?: string }).__stage = "await-click";
    await click;
    await wait(2500);
    view("afterEnable", 0);
    // Transient activation has expired; only sticky activation remains for the next call.
    await wait(5500);
    settled = true;
    await dialer.check();
    dialer.wrapUp();
    const nextFrom = energies[0].length;
    await dialer.start("lead-2", "PN" + "1".repeat(32));
    fixture.emit("ringing");
    await wait(1500);
    view("nextCall", 0, nextFrom);
    // Real microphone capture and remote WebRTC playback alongside the tone (parked browser leg media).
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    const sender = new RTCPeerConnection();
    const receiver = new RTCPeerConnection();
    mic.getTracks().forEach(track => sender.addTrack(track, mic));
    const remote = new Promise<MediaStream>(resolve => { receiver.ontrack = event => resolve(event.streams[0] ?? new MediaStream([event.track])); });
    sender.onicecandidate = event => { if (event.candidate) void receiver.addIceCandidate(event.candidate); };
    receiver.onicecandidate = event => { if (event.candidate) void sender.addIceCandidate(event.candidate); };
    await sender.setLocalDescription(await sender.createOffer());
    await receiver.setRemoteDescription(sender.localDescription!);
    await receiver.setLocalDescription(await receiver.createAnswer());
    await sender.setRemoteDescription(receiver.localDescription!);
    const element = document.createElement("audio");
    element.srcObject = await remote;
    document.body.appendChild(element);
    result.remotePlay = await element.play().then(() => "playing", (error: Error) => error.name);
    fixture.emit("active");
    const before = energies[0].length;
    await wait(6500);
    view("withMedia", 0, before);
    // Provider ended the browser leg (for example a rejected dispatch): no simulated ringing after it.
    fixture.emit("hangup");
    fixture.emit("destroy");
    await wait(300);
    const idleFrom = energies[0].length;
    await wait(1000);
    view("afterProviderHangup", 0);
    result.afterProviderHangupIdleEnergy = Math.max(0, ...energies[0].slice(idleFrom));
    mic.getTracks().forEach(track => track.stop());
    sender.close(); receiver.close();
    result.contexts = opened.length;
    dialer.dispose();
    await wait(200);
    result.disposedContextState = opened[0]?.state ?? "none";
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    dialer.dispose();
    (window as unknown as { __mediaResult?: Result }).__mediaResult = result;
  }
}

void main();
