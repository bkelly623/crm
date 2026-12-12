import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

type Result = Record<string, string | number | boolean | null>;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;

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

function controller() {
  const fixture = sdk();
  const state = { call: 0, child: "ringing" as "ringing" | "in-progress" | "no-answer" };
  const dialer = new BrowserDialer({
    microphone: async () => undefined,
    schedule: (fn, delay) => setTimeout(fn, delay), cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
    createDevice: async () => adaptTelnyxClient(fixture.client, "sip:crm-park@sip.telnyx.com"),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/telnyx/token") return Response.json({ token: "local-fixture", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
      if (url.includes("/hangup") || url.includes("/diagnostics")) return Response.json({ requested: true });
      if (url === "/api/dialer/intents" && init?.method === "POST") { state.call += 1; state.child = "ringing"; return Response.json({ intent: { id: id(state.call) }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }); }
      if (!state.call) return Response.json({ intent: null });
      const base = { id: id(state.call), leadId: `lead-${state.call}`, expiresAt: "fixture", recording: "do-not-record" };
      if (state.child === "no-answer") return Response.json({ intent: { ...base, state: "terminal", parentStatus: "completed", childStatus: "no-answer", finishedAt: "fixture", locked: false, canStartNewIntent: true } });
      if (state.child === "in-progress") return Response.json({ intent: { ...base, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null, locked: true, canStartNewIntent: false } });
      return Response.json({ intent: { ...base, state: "ringing", parentStatus: "ringing", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false } });
    }) as typeof fetch,
  });
  return { dialer, fixture, state };
}

async function main() {
  const result: Result = { kind: "auto-tone-unlock-probe", userActivationAtLoad: navigator.userActivation?.hasBeenActive ?? null };
  const button = document.createElement("button");
  button.textContent = "Call";
  Object.assign(button.style, { position: "fixed", left: "0", top: "0", width: "200px", height: "100px" });
  document.body.appendChild(button);
  const fixed = controller();
  const control = controller();
  let clicked: () => void = () => undefined;
  const click = new Promise<void>(resolve => { clicked = resolve; });
  // Mirrors Call / Start session: the unlock is the only synchronous work in the tap.
  button.addEventListener("click", () => { fixed.dialer.unlockAudio(); clicked(); });
  const sample = (prefix: string, dialer: BrowserDialer, context: number, from: number) => {
    result[`${prefix}ContextState`] = opened[context]?.state ?? "none";
    result[`${prefix}LocalTone`] = dialer.snapshot.localTone;
    result[`${prefix}LocalToneBlocked`] = dialer.snapshot.localToneBlocked;
    result[`${prefix}Energy`] = Math.max(0, ...(energies[context] ?? []).slice(from));
  };
  try {
    await fixed.dialer.recover(); await control.dialer.recover();
    (window as unknown as { __stage?: string }).__stage = "await-click";
    await click;
    // Delayed preparation / list load: the tap's transient activation expires first.
    await wait(6000);
    result.transientAtStart = navigator.userActivation?.isActive ?? null;
    result.stickyAtStart = navigator.userActivation?.hasBeenActive ?? null;
    await fixed.dialer.prepare();
    await fixed.dialer.start("lead-1", "PN" + "1".repeat(32));
    fixed.fixture.emit("ringing");
    fixed.fixture.emit("active");
    await wait(1500);
    sample("first", fixed.dialer, 0, 0);
    // Control: the same delayed start on a controller nobody unlocked in the tap.
    await control.dialer.prepare();
    await control.dialer.start("lead-c", "PN" + "1".repeat(32));
    control.fixture.emit("ringing");
    await wait(1500);
    sample("control", control.dialer, 1, 0);
    control.dialer.dispose();
    for (const n of [2, 3]) {
      fixed.state.child = "no-answer";
      fixed.fixture.emit("hangup"); fixed.fixture.emit("destroy");
      await fixed.dialer.check();
      fixed.dialer.wrapUp();
      const from = energies[0].length;
      await fixed.dialer.start(`lead-${n}`, "PN" + "1".repeat(32));
      fixed.fixture.emit("ringing");
      await wait(1500);
      sample(n === 2 ? "second" : "third", fixed.dialer, 0, from);
    }
    fixed.state.child = "in-progress";
    await fixed.dialer.check();
    const answeredFrom = energies[0].length;
    await wait(1500);
    sample("answered", fixed.dialer, 0, answeredFrom);
    result.answeredPhase = fixed.dialer.snapshot.phase;
    result.fixedContexts = opened.filter((_, index) => index !== 1).length;
    fixed.dialer.dispose();
    await wait(300);
    result.disposedContextState = opened[0]?.state ?? "none";
    result.contexts = opened.length;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    fixed.dialer.dispose(); control.dialer.dispose();
    (window as unknown as { __mediaResult?: Result }).__mediaResult = result;
  }
}

void main();
