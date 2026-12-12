import type { DialerDependencies, VoiceCall, VoiceDevice } from "./browser-dialer";
import { browserDependencies } from "./voice-sdk-adapter";

const parkUri = /^sip:[A-Za-z0-9._~-]+@[A-Za-z0-9.-]+$/;
const intentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READY_MS = 12000;
const AUTO_RESUMES = 3;

type TelnyxCallLike = {
  id?: string;
  direction?: string;
  state?: string;
  remoteStream?: MediaStream;
  localStream?: MediaStream;
  options?: { remoteElement?: HTMLMediaElement | string | Function; remoteStream?: MediaStream; localStream?: MediaStream };
  setAudioInDevice?: (deviceId: string, muted?: boolean) => Promise<void>;
  hangup?: () => unknown;
  answer?: () => unknown;
  muteAudio?: () => void;
  unmuteAudio?: () => void;
  dtmf?: (digits: string) => void;
  sendDigits?: (digits: string) => void;
};
type TelnyxClientLike = {
  on: (event: string, listener: (value?: unknown) => void) => void;
  off?: (event: string, listener: (value?: unknown) => void) => void;
  newCall: (options: { destinationNumber: string; audio: true; remoteElement?: HTMLAudioElement; customHeaders: { name: string; value: string }[] }) => TelnyxCallLike;
  disconnect: () => void;
  removeAllListeners?: () => void;
  connect?: () => void;
};

// @telnyx/webrtc 2.27.10 copies session.remoteElement, then newCall options.
// ontrack stores remoteStream and calls attachMediaStream only when that
// element resolves. An unset element is a no-op: no srcObject and no play().
function mountRemoteAudio(live: Set<HTMLAudioElement>) {
  if (typeof document === "undefined") return undefined;
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.setAttribute("playsinline", "playsinline");
  audio.dataset.crmRemoteAudio = "call";
  // Keep the element in the document. display:none can suppress mobile playback.
  audio.style.position = "fixed";
  audio.style.width = "1px";
  audio.style.height = "1px";
  audio.style.opacity = "0";
  audio.style.pointerEvents = "none";
  document.body.appendChild(audio);
  live.add(audio);
  return audio;
}

function releaseRemoteAudio(audio: HTMLAudioElement | undefined, live: Set<HTMLAudioElement>) {
  if (!audio) return;
  live.delete(audio);
  try { audio.pause(); } catch { /* element already gone */ }
  audio.srcObject = null;
  audio.remove();
}

function playRemote(audio: HTMLAudioElement) {
  try {
    const pending = audio.play?.();
    if (pending && typeof pending.then === "function") return pending.then(() => true, () => false);
    return Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}

function sameCall(call: TelnyxCallLike, notice: TelnyxCallLike) {
  return notice === call || Boolean(call.id && notice.id === call.id);
}

// @telnyx/webrtc 2.27.10 delivers call updates on the client, not Call.on.
// hangup() sets state hangup and then destroy. destroy after hangup is the
// normal end, not a separate failure.
// `owned` holds each open wrapper's teardown so device destroy runs the same
// cleanup as a call end (listeners off, element released, no late resume) without
// a per-call provider hangup; client.disconnect() ends the provider session.
function trackCall(client: TelnyxClientLike, call: TelnyxCallLike, remoteElement: HTMLAudioElement | undefined, live: Set<HTMLAudioElement>, owned: Set<() => void>): VoiceCall {
  const listeners = new Map<string, Array<() => void>>();
  const emit = (event: string) => listeners.get(event)?.forEach(listener => listener());
  let sawHangup = false;
  let current = "";
  let delivered = false;
  const ready = (names: string[]) => names.every(name => (listeners.get(name)?.length ?? 0) > 0);
  const tryDeliver = () => {
    if (delivered || !current) return;
    if (current === "active" || current === "ringing") {
      if (!ready(["accept"])) return;
      delivered = true; emit("accept");
      if (current === "active") emit("media-active");
    } else if (current === "held") {
      delivered = true; emit("held");
    } else if (current === "hangup") {
      if (!ready(["disconnect"])) return;
      delivered = true; sawHangup = true; emit("disconnect");
    } else if (current === "recovering") {
      if (!ready(["reconnecting"])) return;
      delivered = true; emit("reconnecting");
    } else if (current === "destroy") {
      client.off?.("telnyx.notification", onNotification);
      if (sawHangup || !ready(["error", "cancel", "reject"])) { if (sawHangup) delivered = true; return; }
      delivered = true; emit("error"); emit("cancel"); emit("reject");
    } else delivered = true;
  };
  const observe = (state: string) => {
    if (!state || state === current) return;
    current = state;
    delivered = false;
    if (state === "hangup") sawHangup = true;
    tryDeliver();
  };
  let audio = remoteElement;
  let playback: VoiceCall["remoteAudio"] = "idle";
  let playbackAttempted = false;
  // The browser may pause the remote element after playback started (for example
  // on an app switch). Resume uses this same element and stream, only while the
  // call is active, one play() at a time, and at most AUTO_RESUMES automatic tries
  // between foreground/user events so a refused play() cannot loop.
  let resuming = false;
  let autoResumes = 0;
  const setPlayback = (next: VoiceCall["remoteAudio"]) => {
    if (!audio) return;
    playback = next;
    wrapped.remoteAudio = next;
    emit("remote-audio");
  };
  const resume = async (automatic: boolean) => {
    const element = audio;
    if (!element || !playbackAttempted || resuming || current !== "active" || !element.srcObject || !element.paused) return;
    if (automatic) {
      if (autoResumes >= AUTO_RESUMES) return;
      autoResumes += 1;
    }
    resuming = true;
    const playing = await playRemote(element);
    resuming = false;
    if (audio !== element) return;
    setPlayback(playing ? "playing" : "blocked");
  };
  const onPause = () => {
    if (!audio || !playbackAttempted) return;
    setPlayback("blocked");
    void resume(true);
  };
  const onPlaying = () => { if (audio && playbackAttempted && playback !== "playing") setPlayback("playing"); };
  // Local capture. @telnyx/webrtc 2.27.10 keeps getUserMedia's stream on
  // options.localStream; its own track listeners only feed debug stats and it
  // never re-acquires an ended track. muteAudio() only sets enabled=false.
  let closed = false;
  let micTrack: MediaStreamTrack | undefined;
  let micRecovering = false;
  // The user's latest mute choice through this wrapper. The SDK's setAudioInDevice
  // captures its mute flag before getUserMedia and writes it back on completion.
  let userMuted = false;
  let muteSeq = 0;
  const localTrack = () => (call.localStream ?? call.options?.localStream)?.getAudioTracks?.()[0];
  const onMic = () => { if (!closed) emit("mic-track"); };
  const unbindMic = () => {
    for (const event of ["mute", "unmute", "ended"]) micTrack?.removeEventListener(event, onMic);
    micTrack = undefined;
  };
  const bindMic = () => {
    if (closed) return;
    const track = localTrack();
    if (track === micTrack) return;
    unbindMic();
    micTrack = track;
    if (!track) return;
    for (const event of ["mute", "unmute", "ended"]) track.addEventListener(event, onMic);
    emit("mic-track");
  };
  const wrapped: VoiceCall = {
    remoteAudio: "idle",
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      tryDeliver();
    },
    async enableRemoteAudio() {
      const element = audio;
      if (!element) return;
      const stream = call.remoteStream ?? call.options?.remoteStream;
      if (!element.srcObject && stream) element.srcObject = stream;
      if (!element.srcObject) return;
      autoResumes = 0;
      const playing = await playRemote(element);
      if (audio !== element) return;
      setPlayback(playing ? "playing" : "blocked");
    },
    async resumeRemoteAudio() {
      autoResumes = 0;
      await resume(true);
    },
    micState() {
      const track = closed ? undefined : localTrack();
      if (!track) return "none";
      return track.readyState === "ended" ? "ended" : track.muted ? "muted" : "live";
    },
    // Only an ended track is re-acquired, through the SDK's public input-device
    // switch on the same call. A live but silenced track is OS/browser policy and
    // is left alone. The mute argument is omitted so the SDK keeps its own mute.
    async recoverMicrophone() {
      if (closed || micRecovering || current !== "active" || !call.setAudioInDevice) return;
      bindMic();
      const track = micTrack;
      if (!track || track.readyState !== "ended") return;
      const deviceId = track.getSettings?.().deviceId || "default";
      const seq = muteSeq;
      micRecovering = true;
      try { await call.setAudioInDevice(deviceId); } catch { /* reported through micState */ }
      finally { micRecovering = false; }
      if (closed) {
        // This call ended while capture was pending: stop what the SDK just
        // attached to this call's own stream so the microphone is not left open.
        for (const fresh of (call.localStream ?? call.options?.localStream)?.getTracks?.() ?? []) {
          if (fresh !== track && fresh.readyState !== "ended") fresh.stop();
        }
        return;
      }
      if (muteSeq !== seq) {
        if (userMuted) call.muteAudio?.(); else call.unmuteAudio?.();
      }
      bindMic();
      emit("mic-track");
    },
    disconnect() {
      cleanupAudio();
      try {
        const pending = call.hangup?.();
        if (pending && typeof (pending as Promise<unknown>).then === "function") return pending as Promise<unknown>;
      } catch (error) {
        return Promise.reject(error);
      }
    },
    mute(muted) {
      userMuted = muted;
      muteSeq += 1;
      if (muted) call.muteAudio?.(); else call.unmuteAudio?.();
    },
    sendDigits(digits) {
      if (call.sendDigits) call.sendDigits(digits);
      else call.dtmf?.(digits);
    },
  };
  const bindPlayback = () => {
    if (!audio || playbackAttempted) return;
    const stream = call.remoteStream ?? call.options?.remoteStream;
    if (!audio.srcObject && stream) {
      if (!audio.getAttribute("autoplay")) audio.setAttribute("autoplay", "autoplay");
      if (!audio.getAttribute("playsinline")) audio.setAttribute("playsinline", "playsinline");
      audio.srcObject = stream;
    }
    if (!audio.srcObject) return;
    playbackAttempted = true;
    resuming = true;
    void playRemote(audio).then(playing => {
      resuming = false;
      if (!audio) return;
      playback = playing ? "playing" : "blocked";
      wrapped.remoteAudio = playback;
      emit("remote-audio");
    });
  };
  const onMediaReady = () => bindPlayback();
  const cleanupAudio = () => {
    closed = true;
    owned.delete(teardown);
    unbindMic();
    const element = audio;
    audio = undefined;
    element?.removeEventListener("loadedmetadata", onMediaReady);
    element?.removeEventListener("canplay", onMediaReady);
    element?.removeEventListener("pause", onPause);
    element?.removeEventListener("playing", onPlaying);
    releaseRemoteAudio(element, live);
  };
  const onNotification = (notification?: unknown) => {
    const body = notification as { type?: string; call?: TelnyxCallLike } | undefined;
    if (body?.type !== "callUpdate" || !body.call || !sameCall(call, body.call)) return;
    if (body.call.state === "hangup" || body.call.state === "destroy") cleanupAudio();
    const before = current;
    observe(body.call.state ?? "");
    bindPlayback();
    bindMic();
    // Media can pause while the call recovers; resume once it is active again.
    if ((before === "recovering" || before === "held") && current === "active") void resume(true);
  };
  const teardown = () => { cleanupAudio(); client.off?.("telnyx.notification", onNotification); };
  owned.add(teardown);
  audio?.addEventListener("loadedmetadata", onMediaReady);
  audio?.addEventListener("canplay", onMediaReady);
  audio?.addEventListener("pause", onPause);
  audio?.addEventListener("playing", onPlaying);
  client.on("telnyx.notification", onNotification);
  if (call.state === "hangup" || call.state === "destroy") cleanupAudio();
  if (call.state) observe(call.state);
  bindPlayback();
  bindMic();
  return wrapped;
}

// The browser never receives the lead number or the caller ID. Parked outbound
// calls are bridged by the signed webhook using the issued intent.
export function adaptTelnyxClient(client: TelnyxClientLike, parkDestination: string): VoiceDevice {
  if (!parkUri.test(parkDestination) || /[0-9]{8,}/.test(parkDestination)) throw new Error("Park destination unavailable");
  const listeners = new Map<string, Array<() => void>>();
  const emit = (event: string) => listeners.get(event)?.forEach(listener => listener());
  const live = new Set<HTMLAudioElement>();
  const owned = new Set<() => void>();
  client.on("telnyx.error", () => emit("error"));
  client.on("telnyx.notification", (notification) => {
    const body = notification as { type?: string; call?: TelnyxCallLike } | undefined;
    if (body?.type === "callUpdate" && body.call?.direction === "inbound" && body.call.state === "ringing") {
      void body.call.hangup?.();
      emit("error");
    }
  });
  return {
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    updateToken() { throw new Error("Telnyx login token cannot be rotated in place"); },
    destroy() {
      for (const teardown of [...owned]) teardown();
      for (const audio of [...live]) releaseRemoteAudio(audio, live);
      client.disconnect();
      client.removeAllListeners?.();
    },
    async connect(options) {
      if (!intentIdPattern.test(options.params.IntentId)) throw new Error("Invalid intent");
      const remoteElement = mountRemoteAudio(live);
      try {
        const call = client.newCall({
          destinationNumber: parkDestination,
          audio: true,
          ...(remoteElement ? { remoteElement } : {}),
          customHeaders: [{ name: "X-CRM-Intent-Id", value: options.params.IntentId }],
        });
        return trackCall(client, call, remoteElement, live, owned);
      } catch (error) {
        releaseRemoteAudio(remoteElement, live);
        throw error;
      }
    },
  };
}

export async function connectTelnyxDevice(token: string, session?: { parkDestination?: string }) {
  if (!session?.parkDestination) throw new Error("Park destination unavailable");
  const { TelnyxRTC } = await import("@telnyx/webrtc");
  const client = new TelnyxRTC({ login_token: token });
  let settled = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        try { client.disconnect(); } catch { /* registration failed closed */ }
        reject(new Error("Telnyx registration timed out. Keep this page open and retry Call."));
      }, READY_MS);
      const finish = (ok: boolean, error: Error) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        if (ok) resolve();
        else {
          try { client.disconnect(); } catch { /* registration failed closed */ }
          reject(error);
        }
      };
      // Listeners must be attached before connect so a fast ready is not missed.
      client.on("telnyx.ready", () => finish(true, new Error()));
      client.on("telnyx.error", () => finish(false, new Error("Telnyx registration failed. Retry Call after checking sign-in and microphone access.")));
      client.connect();
    });
  } catch (error) {
    if (!settled) {
      settled = true;
      try { client.disconnect(); } catch { /* already torn down */ }
    }
    throw error;
  }
  return adaptTelnyxClient(client, session.parkDestination);
}

export const telnyxBrowserDependencies: DialerDependencies = {
  ...browserDependencies,
  tokenPath: "/api/telnyx/token",
  createDevice: (token, session) => connectTelnyxDevice(token, session),
};

export const misconfiguredVoiceDependencies: DialerDependencies = {
  ...browserDependencies,
  tokenPath: "/api/telnyx/token",
  async createDevice() { throw new Error("Voice provider misconfigured"); },
};
