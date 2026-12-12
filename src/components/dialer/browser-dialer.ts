import { z } from "zod";
import { diagnosticPhases, type DiagnosticCallEvent, type DiagnosticCheckResult, type DiagnosticErrorCode, type DiagnosticTrigger } from "@/lib/dialer/diagnostic-schema";
const intentSchema = z.object({
  id: z.string().min(1), leadId: z.string().min(1), state: z.enum(["issued", "dialing", "ringing", "connected", "uncertain", "terminal", "expired", "canceled"]),
  expiresAt: z.string(), parentStatus: z.string().nullable(), childStatus: z.string().nullable(), finishedAt: z.string().nullable(),
  locked: z.boolean(), canStartNewIntent: z.boolean(), recording: z.literal("do-not-record"),
});
type Intent = z.infer<typeof intentSchema>;
class MismatchError extends Error { constructor() { super("Intent status does not match the active call."); } }
const notIssued = z.object({
  issued: z.literal(false),
  reason: z.enum(["forbidden", "invalid_caller", "unavailable", "disabled", "misconfigured", "schema_inactive", "parking_required"]),
});
const reservedHold = z.object({ issued: z.literal(false), reason: z.literal("reserved"), intent: intentSchema });
function rejectionMessage(reason: z.infer<typeof notIssued>["reason"]) {
  if (reason === "forbidden") return "This lead cannot be called.";
  if (reason === "invalid_caller") return "That caller number cannot be used.";
  if (reason === "unavailable") return "Calling is unavailable. Retry Call when you are ready.";
  return "Calling is unavailable. Check server configuration.";
}
function errorCode(error: string): DiagnosticErrorCode {
  if (!error) return "none";
  if (error.startsWith("Call state uncertain")) return "uncertain";
  if (error.startsWith("Hang up did not finish")) return "hangup-failed";
  if (error.startsWith("Call failed or was canceled")) return "failed-or-canceled";
  if (error.startsWith("The call did not start")) return "not-started";
  if (error.startsWith("Browser call was canceled or rejected")) return "sdk-canceled";
  if (error.startsWith("Calling unavailable: token refresh")) return "refresh-failed";
  if (error.startsWith("Browser audio")) return "audio";
  if (error.startsWith("This lead cannot") || error.startsWith("That caller number") || error.startsWith("Calling is unavailable")) return "rejected";
  return "other";
}
// Only transport-level read failures can recover. A 4xx (absent, forbidden,
// invalid) or an unreadable body is not a transient read.
function recoverableRead(error: unknown): DiagnosticCheckResult | null {
  if (error instanceof Error && error.message === "Request timed out") return "timeout";
  const status = error && typeof error === "object" && "status" in error ? (error as { status?: unknown }).status : undefined;
  if (typeof status === "number") return status >= 500 ? "http-5xx" : null;
  return "network";
}
const freshDiagnostic = () => ({ generation: 0, toneStop: "", audioState: "", sdkState: "", action: "", pollStop: "", callEvent: "" as DiagnosticCallEvent, checkResult: "none" as DiagnosticCheckResult, readFailures: 0 });
export interface DialerDependencies {
  fetch: typeof fetch;
  microphone: () => Promise<void>;
  createDevice: (token: string, session?: { token?: string; parkDestination?: string; provider?: string }) => Promise<VoiceDevice>;
  schedule: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel: (timer: ReturnType<typeof setTimeout>) => void;
  tokenPath?: string;
}
export interface VoiceCall {
  on(event: string, listener: () => void): unknown;
  disconnect(): void | Promise<unknown>;
  mute(muted: boolean): void;
  sendDigits(digits: string): void;
  remoteAudio?: "idle" | "playing" | "blocked";
  enableRemoteAudio?: () => Promise<void>;
  resumeRemoteAudio?: () => Promise<void>;
  micState?: () => "none" | "live" | "muted" | "ended";
  recoverMicrophone?: () => Promise<void>;
}
export interface VoiceDevice {
  on(event: string, listener: () => void): unknown;
  connect(options: { params: { IntentId: string } }): Promise<VoiceCall>;
  updateToken(token: string): void;
  destroy(): void;
}
export class BrowserDialer {
  snapshot = { locked: true, ready: false, phase: "recovering", error: "", muted: false, hasCall: false, preparing: false, checking: false, pollingPaused: false, autoAdvanceSafe: false, terminalProof: false, readUncertain: false, remoteAudio: "idle" as "idle" | "playing" | "blocked", browserLegActive: false, localTone: false, localToneBlocked: false, recoveryHeld: false };
  private budgetReconciled = false;
  private ringback?: { stop: () => void; resume: () => Promise<boolean> };
  private audio?: AudioContext;
  private toneWatch?: ReturnType<typeof setTimeout>;
  private hangupTicket = 0;
  private hangupTimer?: ReturnType<typeof setTimeout>;
  private hangup?: { generation: number; intentId: string; ticket: number; state: "pending" | "succeeded" | "failed" };
  private device?: VoiceDevice;
  private call?: VoiceCall;
  private intent?: Intent;
  private intentId?: string;
  private issuanceAttempted = false;
  private dead = false;
  private generation = 0;
  private refreshing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private polls = 0;
  private liveSteps = 0;
  private diagnostic = freshDiagnostic();
  private diagnosticSeq = 0;
  private callStartedAt = 0;
  private childRank = -1;
  private parentRank = -1;
  private requests = new Set<AbortController>();
  private listeners = new Set<() => void>();
  constructor(private deps: DialerDependencies) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;
  // Read-only identity of the existing proof; does not change release criteria.
  get terminalIntentId() { return this.snapshot.terminalProof ? this.intent?.id : undefined; }
  // Read-only identity of a server-confirmed recipient-connected call.
  get connectedIntent() {
    const intent = this.intent;
    return this.snapshot.phase === "connected" && intent?.state === "connected" && intent.childStatus === "in-progress" ? { id: intent.id, leadId: intent.leadId } : undefined;
  }
  private set(patch: Partial<typeof this.snapshot>) {
    if (this.dead) return;
    this.snapshot = { ...this.snapshot, ...patch, ...(patch.error ? { autoAdvanceSafe: false } : {}) }; this.listeners.forEach(fn => fn());
  }
  private async request(path: string, options: RequestInit = {}) {
    const abort = new AbortController(); this.requests.add(abort);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("Request timed out")); }, 12000); });
    try {
      return await Promise.race([(async () => {
        const response = await this.deps.fetch(path, { credentials: "same-origin", cache: "no-store", ...options, signal: abort.signal });
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          const failure = new Error("Request failed");
          Object.assign(failure, { status: response.status, body });
          throw failure;
        }
        return body;
      })(), timeout]);
    } finally { clearTimeout(timer); this.requests.delete(abort); }
  }
  private async token() {
    const data = await this.request(this.deps.tokenPath ?? "/api/twilio/token");
    if (typeof data.token !== "string" || !data.token) throw new Error();
    if ((this.deps.tokenPath ?? "/api/twilio/token") !== "/api/twilio/token" &&
        (data.provider !== "telnyx" || typeof data.parkDestination !== "string" || !data.parkDestination.startsWith("sip:"))) throw new Error();
    return data as { token: string; parkDestination?: string; provider?: string };
  }
  private audioContext() {
    if (this.dead) return undefined;
    if (this.audio && this.audio.state !== "closed") return this.audio;
    const Context = globalThis.AudioContext;
    if (!Context) return undefined;
    this.audio = new Context();
    return this.audio;
  }
  // Must run synchronously inside the user's tap, before any await. Browsers that
  // only start audio from a gesture keep this one context for every later call,
  // including automatic sequential calls. Nothing audible plays until a ringback.
  unlockAudio() {
    try {
      const context = this.audioContext();
      if (!context) return;
      void context.resume().catch(() => undefined);
      if (typeof context.createBuffer === "function" && typeof context.createBufferSource === "function") {
        const source = context.createBufferSource();
        source.buffer = context.createBuffer(1, 1, 22050);
        source.connect(context.destination);
        source.start(0);
      }
    } catch { /* a missing tone must not block the call */ }
  }
  async prepare() {
    if (this.dead || this.snapshot.preparing || this.snapshot.locked) return;
    this.set({ preparing: true, ready: false, error: "" });
    const generation = ++this.generation;
    try {
      await this.deps.microphone();
      if (this.dead || generation !== this.generation) return;
      const session = await this.token();
      if (this.dead || generation !== this.generation) return;
      const device = await this.deps.createDevice(session.token, session);
      if (this.dead || generation !== this.generation) { device.destroy(); return; }
      this.device?.destroy(); this.device = device;
      device.on("tokenWillExpire", async () => {
        if (this.dead || this.device !== device || this.refreshing) return;
        this.refreshing = true;
        try {
          const session = await this.token();
          if (!this.dead && this.device === device) device.updateToken(session.token);
        } catch {
          this.set({ ready: false, error: "Calling unavailable: token refresh failed. Check your sign-in and prepare again after wrap-up." });
          if (this.snapshot.locked) this.uncertain();
        } finally { this.refreshing = false; }
      });
      device.on("error", () => { if (!this.dead && this.device === device) { this.set({ ready: false, error: "Browser audio unavailable. Prepare again before calling." }); if (this.snapshot.locked) this.uncertain(); } });
      this.set({ ready: true, phase: "ready", error: "" });
    } catch (error) {
      if (!this.dead && generation === this.generation) {
        const detail = error instanceof Error && /Telnyx registration|microphone|Secure microphone|timed out/i.test(error.message) ? error.message : "Calling unavailable. Check microphone permission, HTTPS and server configuration.";
        this.set({ ready: false, error: detail });
      }
    }
    finally { if (!this.dead && generation === this.generation) this.set({ preparing: false }); }
  }
  private beginRingback() {
    this.endRingback();
    try {
      const context = this.audioContext();
      if (!context) return;
      const low = context.createOscillator();
      const high = context.createOscillator();
      const level = context.createGain();
      low.frequency.value = 440; high.frequency.value = 480; level.gain.value = 0.04;
      low.connect(level); high.connect(level); level.connect(context.destination);
      low.start(); high.start();
      const timers: ReturnType<typeof setTimeout>[] = [];
      const events = context as { state: string; currentTime?: number; addEventListener?: (type: string, listener: () => void) => void; removeEventListener?: (type: string, listener: () => void) => void };
      const gain = level.gain as { value: number; setValueAtTime?: (value: number, time: number) => void };
      let done = false;
      let cadence: ReturnType<typeof setInterval> | undefined;
      let unlock: ReturnType<typeof setTimeout> | undefined;
      // Phone audio focus suspends the audio clock with the context. Scheduling
      // the cadence there keeps the 2s/4s pattern from drifting on a frozen timer.
      if (typeof gain.setValueAtTime === "function" && typeof events.currentTime === "number") {
        const arm = () => {
          if (done || typeof events.currentTime !== "number") return;
          const start = events.currentTime;
          for (let i = 0; i < 40; i++) {
            gain.setValueAtTime?.(0.04, start + i * 6);
            gain.setValueAtTime?.(0, start + i * 6 + 2);
          }
          timers.push(setTimeout(arm, 200000));
        };
        arm();
      } else {
        const pulse = () => { level.gain.value = 0.04; timers.push(setTimeout(() => { level.gain.value = 0; }, 2000)); };
        pulse();
        cadence = setInterval(pulse, 6000);
      }
      let ringback: { stop: () => void; resume: () => Promise<boolean> };
      let recovery: ReturnType<typeof setTimeout> | undefined;
      let recoveryAttempts = 0;
      // Capture/audio-focus changes can suspend an already gesture-unlocked
      // context after startup. Resume this context; never recreate or redial.
      const recoverTone = () => {
        if (done || this.dead || this.ringback !== ringback || recovery !== undefined || recoveryAttempts >= 3 || events.state === "running" || events.state === "closed") return;
        recovery = this.deps.schedule(() => {
          recovery = undefined;
          if (done || this.dead || this.ringback !== ringback) return;
          recoveryAttempts++;
          void resume().then(() => { if (!done) recoverTone(); });
        }, 150);
      };
      const onState = () => {
        if (this.dead || this.ringback !== ringback) return;
        const running = events.state === "running";
        const audioState = events.state === "running" || events.state === "suspended" || events.state === "closed" || events.state === "interrupted" ? events.state : "";
        this.note({ audioState });
        this.set({ localTone: running, localToneBlocked: !running });
        this.publishDiagnostic("audio-state");
        if (!running) recoverTone();
      };
      const stop = () => {
        if (done) return;
        done = true;
        events.removeEventListener?.("statechange", onState);
        if (recovery !== undefined) this.deps.cancel(recovery);
        if (unlock !== undefined) this.deps.cancel(unlock);
        if (cadence !== undefined) clearInterval(cadence); timers.forEach(clearTimeout);
        try { low.stop(); } catch { /* already stopped */ }
        try { high.stop(); } catch { /* already stopped */ }
        try { level.disconnect(); } catch { /* already disconnected */ }
      };
      const resume = async () => {
        try { await context.resume(); return context.state === "running"; }
        catch { return false; }
      };
      ringback = { stop, resume };
      this.ringback = ringback;
      events.addEventListener?.("statechange", onState);
      if (!this.dead) this.set({ localTone: events.state === "running", localToneBlocked: false });
      // Without user activation Chrome leaves resume() pending instead of rejecting it,
      // so an unsettled resume must report suspension, never claim audible tone.
      let decided = false;
      const decide = (running: boolean) => {
        if (decided || this.dead || this.ringback !== ringback) return;
        decided = true;
        if (unlock !== undefined) { this.deps.cancel(unlock); unlock = undefined; }
        if (running) { this.set({ localTone: true, localToneBlocked: false }); return; }
        this.note({ audioState: events.state === "suspended" || events.state === "interrupted" || events.state === "closed" ? events.state : "" });
        this.set({ localTone: false, localToneBlocked: true });
        this.publishDiagnostic("audio-state");
      };
      unlock = this.deps.schedule(() => { unlock = undefined; decide(events.state === "running"); }, 1000);
      void resume().then(decide);
      this.armToneWatch(this.generation);
    } catch { /* a missing tone must not block the call */ }
  }
  private armToneWatch(generation: number) {
    if (this.toneWatch !== undefined) this.deps.cancel(this.toneWatch);
    this.toneWatch = this.deps.schedule(() => {
      this.toneWatch = undefined;
      void this.observeRecipient(generation);
    }, 1000);
  }
  private async observeRecipient(generation: number) {
    if (this.dead || generation !== this.generation || !this.ringback) return;
    const intentId = this.intentId;
    if (!intentId) { this.armToneWatch(generation); return; }
    try {
      const data = await this.request(`/api/dialer/intents/${encodeURIComponent(intentId)}`);
      if (this.dead || generation !== this.generation || !this.ringback) return;
      const recovering = this.snapshot.readUncertain && this.intentId === intentId;
      if (data.intent && this.apply(data.intent, recovering ? { readUncertain: false } : {}) && recovering) {
        this.note({ checkResult: "ok", readFailures: 0 });
        this.publishDiagnostic("read-recovered");
      }
    } catch { /* the normal poll still reconciles; a tone watch must not mark the call uncertain */ }
    if (!this.dead && generation === this.generation && this.ringback) this.armToneWatch(generation);
  }
  private note(patch: Partial<typeof this.diagnostic>) {
    this.diagnostic = { ...this.diagnostic, ...patch, generation: this.generation };
  }
  private publishDiagnostic(trigger: DiagnosticTrigger) {
    const id = this.intentId;
    if (!id || this.dead) return;
    const voice = this.snapshot;
    const phase = (diagnosticPhases as readonly string[]).includes(voice.phase) ? voice.phase as typeof diagnosticPhases[number] : undefined;
    const payload = {
      intentId: id, ...this.diagnostic, trigger,
      seq: this.diagnosticSeq = Math.min(this.diagnosticSeq + 1, 100000),
      elapsedMs: Math.min(Math.max(0, Math.round(Date.now() - this.callStartedAt)), 86_400_000),
      ...(phase ? { phase } : {}),
      locked: voice.locked, hasCall: voice.hasCall, browserLegActive: voice.browserLegActive,
      autoAdvanceSafe: voice.autoAdvanceSafe, terminalProof: voice.terminalProof, readUncertain: voice.readUncertain,
      errorCode: errorCode(voice.error), hangup: this.hangup?.generation === this.generation ? this.hangup.state : "none",
      remoteAudio: voice.remoteAudio,
      ...(typeof document !== "undefined" && (document.visibilityState === "visible" || document.visibilityState === "hidden") ? { visibility: document.visibilityState } : {}),
      ...(this.call?.micState ? { micTrack: this.call.micState() } : {}),
    };
    void this.request("/api/dialer/diagnostics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(() => undefined);
  }
  private serverHangup() {
    const id = this.intentId;
    if (!id) return;
    void this.request(`/api/dialer/intents/${encodeURIComponent(id)}/hangup`, { method: "POST" }).catch(() => undefined);
  }
  // Returns whether a local tone was actually running, so callers can publish
  // after their own state change instead of reporting the pre-change snapshot.
  private endRingback(reason = "", publish: DiagnosticTrigger | false = "tone-stop") {
    const had = Boolean(this.ringback);
    if (reason) this.note({ toneStop: reason });
    if (this.toneWatch !== undefined) { this.deps.cancel(this.toneWatch); this.toneWatch = undefined; }
    this.ringback?.stop(); this.ringback = undefined;
    if (!this.dead && (this.snapshot.localTone || this.snapshot.localToneBlocked)) this.set({ localTone: false, localToneBlocked: false });
    if (reason && publish) this.publishDiagnostic(publish);
    return had;
  }
  async enableLocalTone() {
    const ringback = this.ringback;
    if (!ringback || this.dead) return;
    const running = await ringback.resume();
    if (this.dead || this.ringback !== ringback) return;
    this.set({ localTone: running, localToneBlocked: !running });
  }
  private dropHangup() {
    ++this.hangupTicket; this.hangup = undefined;
    if (this.hangupTimer !== undefined) { this.deps.cancel(this.hangupTimer); this.hangupTimer = undefined; }
  }
  private explicitHangup(intentId: string) {
    const mark = this.hangup;
    return mark?.intentId === intentId && mark.generation === this.generation && (mark.state === "pending" || mark.state === "succeeded");
  }
  async start(leadId: string, callerIdSid: string, listPass?: { listId: string; passId: string; version: number }) {
    if (this.dead || !this.device || !this.snapshot.ready || this.snapshot.locked || !leadId || !callerIdSid) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") { this.set({ error: "Keep this page visible to start a call. Nothing was dialed." }); return; }
    const device = this.device, generation = ++this.generation;
    this.dropHangup(); this.polls = 0; this.liveSteps = 0; this.childRank = -1; this.parentRank = -1; this.issuanceAttempted = true; this.budgetReconciled = false;
    this.diagnostic = freshDiagnostic(); this.diagnosticSeq = 0; this.callStartedAt = Date.now();
    // Publish the new call's safety state before audio emits subscriber updates.
    this.set({ locked: true, phase: "dialing", error: "", muted: false, pollingPaused: false, autoAdvanceSafe: true, terminalProof: false, readUncertain: false, remoteAudio: "idle", browserLegActive: false, recoveryHeld: false });
    this.beginRingback();
    try {
      const data = await this.request("/api/dialer/intents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leadId, callerIdSid, ...(listPass ? { listId: listPass.listId, passId: listPass.passId, passVersion: listPass.version } : {}) }) });
      if (this.dead || generation !== this.generation) return;
      if (typeof data.intent?.id !== "string" || !data.intent.id || data.recording !== "do-not-record" || data.callingAvailable !== true) throw new Error();
      this.intentId = data.intent.id;
      const call = await device.connect({ params: { IntentId: data.intent.id } });
      if (this.dead || generation !== this.generation) {
        this.endRingback();
        const pending = call.disconnect();
        if (pending && typeof (pending as Promise<unknown>).then === "function") void (pending as Promise<unknown>).catch(() => { /* cancelled generation; the server hold stays */ });
        return;
      }
      this.call = call; this.set({ hasCall: true, remoteAudio: call.remoteAudio ?? "idle" });
      const current = () => !this.dead && generation === this.generation && this.call === call;
      // Parent accept and SDK active are the browser leg, not proof the recipient answered.
      call.on("media-active", () => { if (current()) { this.note({ sdkState: "active", callEvent: "media-active" }); this.set({ browserLegActive: true }); this.publishDiagnostic("media-active"); } });
      // SDK held is the browser leg, including park, not proof the recipient answered.
      call.on("accept", () => { if (current()) { this.note({ callEvent: "accept" }); this.poll(); } });
      call.on("remote-audio", () => { if (current()) this.setRemoteAudio(call.remoteAudio ?? "idle"); });
      call.on("mic-track", () => { if (current()) this.publishDiagnostic("mic-track"); });
      for (const event of ["error", "reconnecting"] as const) call.on(event, () => { if (current()) { this.note({ callEvent: event }); this.set({ ready: false }); this.uncertain(); this.poll(); } });
      for (const event of ["disconnect", "cancel", "reject"] as const) call.on(event, () => {
        if (!current()) return;
        this.call = undefined;
        this.note({ callEvent: event });
        this.endRingback();
        this.set({ hasCall: false, remoteAudio: "idle", browserLegActive: false, locked: true, phase: "reconciling", ...(event !== "disconnect" ? { error: "Browser call was canceled or rejected. Check server status before starting again manually." } : {}) });
        this.publishDiagnostic("call-event");
        this.poll();
      });
      this.poll();
    } catch (error) {
      if (this.dead || generation !== this.generation) return;
      const body = error && typeof error === "object" && "body" in error ? (error as { body?: unknown }).body : undefined;
      const rejected = notIssued.safeParse(body);
      if (rejected.success) {
        this.issuanceAttempted = false;
        this.endRingback();
        this.set({ locked: false, hasCall: false, autoAdvanceSafe: false, phase: this.snapshot.ready ? "ready" : "review", error: rejectionMessage(rejected.data.reason) });
        return;
      }
      const reserved = reservedHold.safeParse(body);
      if (reserved.success) {
        this.endRingback();
        try { this.apply(reserved.data.intent); } catch { this.uncertain(); }
        this.poll();
        return;
      }
      this.uncertain(); this.poll();
    }
  }
  private uncertain() {
    this.endRingback(); this.dropHangup();
    this.set({ locked: true, phase: "reconciling", readUncertain: false, error: "Call state uncertain. Check server status; do not retry dialing." });
    this.publishDiagnostic("uncertain");
  }
  // Returns false when a same-intent read is ignored as a regression.
  private apply(value: unknown, extra: Partial<typeof this.snapshot> = {}) {
    const intent = intentSchema.parse(value);
    if (this.intentId && intent.id !== this.intentId) throw new MismatchError();
    const childRank = this.statusRank(intent.childStatus);
    const parentRank = this.statusRank(intent.parentStatus);
    if (this.intent?.id === intent.id) {
      const stillProven = intent.canStartNewIntent === true && !intent.locked && ["terminal", "expired", "canceled"].includes(intent.state);
      if (this.snapshot.terminalProof && !stillProven) return false;
      if ((childRank < this.childRank || parentRank < this.parentRank) && childRank < 4 && parentRank < 4) return false;
    }
    this.childRank = Math.max(this.childRank, childRank);
    this.parentRank = Math.max(this.parentRank, parentRank);
    this.intent = intent; this.intentId = intent.id;
    const proven = intent.canStartNewIntent === true && !intent.locked && ["terminal", "expired", "canceled"].includes(intent.state);
    const terminal = (status: string | null) => status !== null && ["completed", "busy", "failed", "no-answer", "canceled"].includes(status);
    // A recipient failure is an outcome, not a browser/device failure. It may
    // arrive before parent settlement; wait for proof without poisoning opt-in.
    // Only a canceled parent from this call's own explicit Hang up is normal.
    const blocked = intent.state === "canceled" || intent.parentStatus === "failed" || intent.childStatus === "canceled";
    const explicit = this.explicitHangup(intent.id);
    const failed = blocked || (intent.parentStatus === "canceled" && !explicit);
    const awaitingHangup = explicit && this.hangup?.state === "pending" && !failed;
    const notDialed = proven && terminal(intent.parentStatus) && intent.childStatus == null;
    // queued and initiated are still before the recipient answers. Telnyx stores
    // call.initiated as ringing; these ranks stay so an early status cannot mute the tone.
    const stopsTone = proven || failed || childRank >= 3;
    const hadTone = stopsTone && this.endRingback(childRank >= 3 && !proven && !failed ? "answer" : failed ? "failure" : "terminal", false);
    this.set({ ...extra, locked: true, terminalProof: !awaitingHangup && proven && terminal(intent.parentStatus) && terminal(intent.childStatus), phase: awaitingHangup ? "reconciling" : proven ? "wrapup" : intent.state === "connected" && intent.childStatus === "in-progress" ? "connected" : intent.state === "ringing" ? "ringing" : "reconciling", error: awaitingHangup ? this.snapshot.error : failed ? "Call failed or was canceled. Review the call before starting again manually." : notDialed ? "The call did not start. Complete wrap-up, then call again yourself. This does not redial." : "" });
    if (stopsTone) this.publishDiagnostic(hadTone ? "tone-stop" : "apply");
    return true;
  }
  wrapUp() {
    if (this.dead || this.snapshot.phase !== "wrapup" || !this.intent?.canStartNewIntent || this.intent.locked) return;
    ++this.generation; this.dropHangup(); this.stopPoll(); this.endRingback();
    this.childRank = -1; this.parentRank = -1;
    this.call?.disconnect(); this.call = undefined;
    this.intent = undefined; this.intentId = undefined; this.issuanceAttempted = false;
    this.set({ locked: false, hasCall: false, muted: false, readUncertain: false, remoteAudio: "idle", browserLegActive: false, recoveryHeld: false, error: "", phase: this.snapshot.ready ? "ready" : "review" });
  }
  // A held, non-live intent with no call object in this browser. The server, not
  // this predicate, decides whether it ended: absence of a local call is no proof.
  private staleHold() {
    return !this.dead && this.snapshot.locked && !this.call && this.snapshot.phase === "reconciling" && Boolean(this.intentId);
  }
  // Server reconcile only settles from provider/DB proof; a failed request keeps
  // the hold without escalating to the sticky uncertain state.
  private async autoReconcile() {
    await this.check(true, true);
    if (!this.dead) this.set({ recoveryHeld: this.staleHold() });
  }
  async check(reconcile = false, quiet = false) {
    if (this.dead || this.snapshot.checking) return;
    this.set({ checking: true });
    const generation = this.generation;
    const intentId = this.intentId;
    try {
      let data: { intent?: unknown } | null;
      try {
        const path = intentId ? `/api/dialer/intents/${encodeURIComponent(intentId)}${reconcile ? "/reconcile" : ""}` : "/api/dialer/intents";
        data = await this.request(path, reconcile && intentId ? { method: "POST" } : {});
      } catch (error) {
        if (this.dead || generation !== this.generation) return;
        const kind = recoverableRead(error);
        // Only a plain status read of the call this generation already tracks
        // can be transient. Reconcile, recovery and 4xx stay sticky.
        if (kind && !reconcile && intentId && this.intentId === intentId) this.readFailed(kind);
        else if (quiet) this.note({ checkResult: kind ?? "http-4xx" });
        else { this.note({ checkResult: kind ?? "http-4xx" }); this.uncertain(); }
        return;
      }
      if (this.dead || generation !== this.generation) return;
      if (data?.intent === null && !this.intentId && !this.issuanceAttempted) { this.set({ locked: false, phase: this.snapshot.ready ? "ready" : "review", error: "" }); return; }
      const recovering = this.snapshot.readUncertain && Boolean(intentId) && this.intentId === intentId;
      let accepted: boolean;
      try {
        accepted = this.apply(data?.intent, recovering ? { readUncertain: false } : {});
      } catch (error) {
        this.note({ checkResult: error instanceof MismatchError ? "mismatch" : "malformed" });
        this.uncertain();
        return;
      }
      if (!accepted) { this.note({ checkResult: "regressed" }); return; }
      this.note({ checkResult: "ok", readFailures: 0 });
      if (recovering) this.publishDiagnostic("read-recovered");
    } finally { this.set({ checking: false }); }
  }
  // A failed status read leaves the call, its explicit Hang up provenance and the
  // hang-up timer untouched; it only holds advancement until a same-intent read.
  private readFailed(kind: DiagnosticCheckResult) {
    const first = !this.snapshot.readUncertain;
    this.note({ checkResult: kind, readFailures: Math.min(this.diagnostic.readFailures + 1, 1000) });
    if (first) { this.set({ readUncertain: true }); this.publishDiagnostic("read-failed"); }
  }
  async recover() {
    this.dropHangup(); await this.check();
    if (this.staleHold()) await this.autoReconcile();
    this.poll();
  }
  async reconcile() { await this.check(true); }
  private statusRank(status: string | null) {
    if (status == null) return -1;
    if (status === "queued") return 0;
    if (status === "initiated") return 1;
    if (status === "ringing") return 2;
    if (status === "in-progress") return 3;
    if (status === "completed" || status === "busy" || status === "failed" || status === "no-answer" || status === "canceled") return 4;
    return 2;
  }
  private stopPoll() { if (this.timer !== undefined) this.deps.cancel(this.timer); this.timer = undefined; }
  private livePhase() {
    return this.snapshot.phase === "dialing" || this.snapshot.phase === "ringing" || this.snapshot.phase === "connected";
  }
  private renewSettlement() {
    this.polls = 0;
    this.liveSteps = 0;
    this.budgetReconciled = false;
    this.stopPoll();
    if (this.snapshot.pollingPaused) this.set({ pollingPaused: false });
    this.poll();
  }
  private poll() {
    // Wrap-up reached from a cached status still needs a fresh read after a failed one.
    if (this.dead || this.timer !== undefined || !this.snapshot.locked || (this.snapshot.phase === "wrapup" && !this.snapshot.readUncertain)) return;
    const live = this.livePhase();
    if (!live && this.polls >= 8) {
      if (!this.budgetReconciled && this.staleHold()) {
        this.budgetReconciled = true;
        this.timer = this.deps.schedule(async () => { this.timer = undefined; await this.autoReconcile(); this.poll(); }, 15000);
        return;
      }
      this.note({ pollStop: "failure-budget" });
      this.set({ pollingPaused: true });
      this.publishDiagnostic("poll-stop");
      return;
    }
    const step = live ? Math.min(this.liveSteps, 4) : this.polls;
    const delay = Math.min(1000 * 2 ** step, 15000);
    if (live) this.liveSteps = Math.min(this.liveSteps + 1, 4);
    else this.polls += 1;

    this.timer = this.deps.schedule(async () => { this.timer = undefined; await this.check(); this.poll(); }, delay);
  }
  mute() { if (this.call) { try { this.call.mute(!this.snapshot.muted); this.set({ muted: !this.snapshot.muted }); } catch { this.uncertain(); } } }
  async enableRemoteAudio() {
    const call = this.call;
    if (!call?.enableRemoteAudio) return;
    await call.enableRemoteAudio();
    if (!this.dead && this.call === call) this.setRemoteAudio(call.remoteAudio ?? "blocked");
  }
  private setRemoteAudio(remoteAudio: "idle" | "playing" | "blocked") {
    if (this.snapshot.remoteAudio === remoteAudio) return;
    this.set({ remoteAudio });
    this.publishDiagnostic("remote-audio");
  }
  digits(digits: string) { if (this.call && /^[0-9*#w]{1,32}$/.test(digits)) { try { this.call.sendDigits(digits); } catch { this.uncertain(); } } }
  hangUp(action: "hangup" | "skip" = "hangup") {
    if (!this.snapshot.locked) return;
    this.note({ action });
    this.endRingback("hangup", false);
    this.publishDiagnostic("action");
    this.serverHangup();
    if (this.call) {
      // Provenance is recorded before disconnect so a same-call parent cancel
      // can be recognized. A failed or replaced call never regains that mark.
      if (this.hangup?.state === "pending" && this.hangup.generation === this.generation) { this.renewSettlement(); return; }
      const generation = this.generation;
      const intentId = this.intentId;
      const call = this.call;
      if (intentId) {
        const ticket = ++this.hangupTicket;
        this.hangup = { generation, intentId, ticket, state: "pending" };
        let closed = false;
        const finish = (ok: boolean) => {
          if (closed || this.dead || ticket !== this.hangupTicket || this.generation !== generation || this.intentId !== intentId || this.hangup?.ticket !== ticket) return;
          closed = true;
          if (this.hangupTimer !== undefined) { this.deps.cancel(this.hangupTimer); this.hangupTimer = undefined; }
          if (!ok) {
            this.hangup = { generation, intentId, ticket, state: "failed" };
            this.set({ locked: true, phase: "reconciling", error: "Hang up did not finish in this browser. Check server status before calling again." });
            this.publishDiagnostic("hangup-result");
            return;
          }
          this.hangup = { generation, intentId, ticket, state: "succeeded" };
          if (this.intent) { try { this.apply(this.intent); } catch { if (!this.dead) this.uncertain(); } }
          this.publishDiagnostic("hangup-result");
        };
        this.hangupTimer = this.deps.schedule(() => finish(false), 8000);
        this.set({ phase: "reconciling" });
        let pending: unknown;
        try { pending = call.disconnect(); } catch (error) { pending = Promise.reject(error); }
        if (!this.dead && ticket === this.hangupTicket && this.generation === generation && this.intentId === intentId) {
          if (pending && typeof (pending as Promise<unknown>).then === "function") void Promise.resolve(pending as Promise<unknown>).then(() => finish(true), () => finish(false));
          else finish(true);
        }
      } else {
        this.set({ phase: "reconciling" });
        let pending: unknown;
        try { pending = call.disconnect(); } catch (error) { pending = Promise.reject(error); }
        if (pending && typeof (pending as Promise<unknown>).then === "function") {
          void Promise.resolve(pending as Promise<unknown>).then(() => undefined, () => { if (!this.dead && this.generation === generation) this.set({ locked: true, phase: "reconciling", error: "Hang up did not finish in this browser. Check server status before calling again." }); });
        }
      }
      this.renewSettlement();
      return;
    } else if (this.device && this.snapshot.phase === "dialing") {
      ++this.generation; this.dropHangup();
      try { this.device.destroy(); } catch { /* Late connect still disconnects on the generation change. */ }
      this.device = undefined; this.set({ ready: false });
      this.uncertain(); this.renewSettlement();
      return;
    } else if (this.intentId) {
      this.renewSettlement();
      void this.reconcile();
      return;
    } else if (this.device) {
      ++this.generation; this.dropHangup();
      try { this.device.destroy(); } catch { /* Provider state still requires reconciliation. */ }
      this.device = undefined; this.set({ ready: false });
    }
    this.uncertain(); this.renewSettlement();
  }
  interrupt() {
    ++this.generation; this.dropHangup(); this.stopPoll(); this.endRingback();
    const audioInterrupted = this.snapshot.preparing || this.snapshot.ready;
    this.set({ ready: false, preparing: false });
    if (this.snapshot.locked) this.uncertain();
    else if (audioInterrupted) this.set({ phase: "review", error: "Browser audio preparation interrupted. Keep this page visible and prepare browser calling again." });
  }
  // A tab/app switch or screen-off is not teardown: the call, its media,
  // listeners, polling and an in-flight issuance stay bound to this generation.
  // Only an unfinished microphone/device preparation is abandoned.
  pageHidden() {
    if (this.dead) return;
    if (this.snapshot.preparing && !this.snapshot.locked) this.interrupt();
    if (this.snapshot.locked) this.publishDiagnostic("visibility");
  }
  // Background timers may have been throttled; read status once. A plain read
  // never redials, reissues or reconnects, and apply() keeps terminal proof.
  pageVisible() {
    if (this.dead) return;
    if (this.ringback) void this.enableLocalTone();
    // Same call, same element: never reconnects or redials. Mute is the microphone
    // track and is untouched; the adapter resumes only an active call's paused media.
    const call = this.call;
    if (call?.resumeRemoteAudio) void call.resumeRemoteAudio().catch(() => undefined);
    if (call?.recoverMicrophone) void call.recoverMicrophone().catch(() => undefined);
    if (!this.snapshot.locked || !this.intentId) return;
    this.publishDiagnostic("visibility");
    if (this.snapshot.phase === "wrapup" && this.snapshot.terminalProof && !this.snapshot.readUncertain) return;
    void this.check().then(() => { if (!this.snapshot.pollingPaused) this.poll(); });
  }
  dispose() {
    if (this.dead) return;
    this.dead = true; ++this.generation; this.dropHangup(); this.stopPoll(); this.endRingback(); this.listeners.clear();
    const audio = this.audio; this.audio = undefined;
    if (audio) void audio.close().catch(() => { /* already closing */ });
    this.requests.forEach(request => request.abort()); this.requests.clear();
    try { this.call?.disconnect(); } finally { this.device?.destroy(); }
    // Local teardown NEVER releases a server lease.
  }
}
