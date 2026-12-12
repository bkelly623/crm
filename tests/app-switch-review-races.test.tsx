// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const intentId = "11111111-1111-4111-8111-111111111111";

// jsdom has no MediaStreamTrack/MediaStream or media pipeline. These fixtures model
// only the element/track contract and the installed @telnyx/webrtc 2.27.10
// setAudioInDevice sequence; they do not show Android microphone behavior.
class FixtureTrack extends EventTarget {
  kind = "audio"; readyState: "live" | "ended" = "live"; muted = false; enabled = true;
  stop = vi.fn(() => { this.readyState = "ended"; });
  getSettings() { return { deviceId: "mic-device-1" }; }
  end() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
}
class FixtureStream {
  constructor(public tracks: FixtureTrack[] = []) {}
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
  getVideoTracks() { return []; }
}
const media = { paused: new WeakMap<HTMLMediaElement, boolean>() };
beforeEach(() => {
  vi.stubGlobal("MediaStream", FixtureStream);
  media.paused = new WeakMap();
  Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, get(this: HTMLMediaElement) { return media.paused.get(this) ?? true; } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { media.paused.set(this, false); this.dispatchEvent(new Event("playing")); return Promise.resolve(); });
  // A real element fires "pause" when pause() stops playback, including the adapter's own release.
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (media.paused.get(this) === false) { media.paused.set(this, true); this.dispatchEvent(new Event("pause")); }
  });
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (HTMLMediaElement.prototype as { paused?: boolean }).paused;
  document.querySelectorAll("audio").forEach(node => node.remove());
});
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

function sdkFixture(options: { activeAtCreate?: boolean } = {}) {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const original = new FixtureTrack();
  let gum: (() => void) | undefined;
  let acquired: FixtureTrack | undefined;
  const call = {
    id: "call-1", direction: "outbound", state: "new",
    remoteStream: undefined as MediaStream | undefined,
    options: undefined as { remoteElement?: HTMLAudioElement; localStream?: MediaStream; remoteStream?: MediaStream } | undefined,
    desiredMuted: false,
    hangup: vi.fn(async () => undefined),
    muteAudio: vi.fn(() => { call.desiredMuted = true; (call.options?.localStream as unknown as FixtureStream | undefined)?.tracks.forEach(t => { t.enabled = false; }); }),
    unmuteAudio: vi.fn(() => { call.desiredMuted = false; (call.options?.localStream as unknown as FixtureStream | undefined)?.tracks.forEach(t => { t.enabled = true; }); }),
    dtmf: vi.fn(),
    // Installed SDK order: capture muted, await getUserMedia, enable=!muted,
    // replaceTrack, overwrite desired mute, stop old tracks, swap localStream.
    setAudioInDevice: vi.fn((_deviceId: string, muted: boolean = call.desiredMuted) => new Promise<void>(resolve => {
      const captured = Boolean(muted);
      gum = () => {
        const next = new FixtureTrack();
        next.enabled = !captured;
        acquired = next;
        call.desiredMuted = captured;
        const old = call.options!.localStream as unknown as FixtureStream;
        old.tracks.forEach(t => t.stop());
        call.options!.localStream = new FixtureStream([next]) as unknown as MediaStream;
        resolve();
      };
    })),
  };
  const sdk = {
    connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(() => handlers.clear()),
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off(event: string, listener: (value?: unknown) => void) { handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener)); },
    newCall: vi.fn((opts: { remoteElement?: HTMLAudioElement }) => {
      call.options = { ...opts, localStream: new FixtureStream([original]) as unknown as MediaStream };
      if (options.activeAtCreate) {
        call.state = "active";
        const stream = new MediaStream();
        call.remoteStream = stream;
        opts.remoteElement!.srcObject = stream;
      }
      return call;
    }),
  };
  const emitCall = (state: string, stream?: MediaStream) => {
    call.state = state;
    if (stream) { call.remoteStream = stream; call.options!.remoteElement!.srcObject = stream; }
    handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
  };
  return { call, sdk, original, emitCall, resolveGum: () => gum?.(), acquired: () => acquired };
}
const playCalls = () => vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;

it("device destroy runs each call's cleanup: no resume from the release pause, one provider teardown", async () => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  await settle();
  const audio = f.call.options!.remoteElement!;
  expect(audio.paused).toBe(false);
  const before = playCalls();
  device.destroy();
  await settle();
  expect(playCalls()).toBe(before);
  expect(audio.isConnected).toBe(false);
  expect(audio.srcObject).toBeNull();
  expect(f.sdk.disconnect).toHaveBeenCalledOnce();
  expect(f.call.hangup).not.toHaveBeenCalled();
  expect(wrapped.micState?.()).toBe("none");
  await wrapped.resumeRemoteAudio?.();
  await wrapped.recoverMicrophone?.();
  expect(playCalls()).toBe(before);
  expect(f.call.setAudioInDevice).not.toHaveBeenCalled();
});

it("a mute pressed while microphone recovery is pending survives the SDK's late completion", async () => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  f.original.end();
  const pending = wrapped.recoverMicrophone!();
  await settle();
  expect(f.call.setAudioInDevice).toHaveBeenCalledOnce();
  wrapped.mute(true);
  f.resolveGum();
  await pending;
  const fresh = f.acquired()!;
  expect(fresh.enabled).toBe(false);
  expect(f.call.desiredMuted).toBe(true);
  expect(f.call.unmuteAudio).not.toHaveBeenCalled();
  device.destroy();
});

it("an unmute pressed while recovery is pending is not overwritten by the captured mute", async () => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  wrapped.mute(true);
  f.original.end();
  const pending = wrapped.recoverMicrophone!();
  await settle();
  wrapped.mute(false);
  f.resolveGum();
  await pending;
  expect(f.acquired()!.enabled).toBe(true);
  expect(f.call.desiredMuted).toBe(false);
  device.destroy();
});

it("without a mute change during recovery the SDK's result is left as is", async () => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  f.original.end();
  const pending = wrapped.recoverMicrophone!();
  await settle();
  f.resolveGum();
  await pending;
  expect(f.acquired()!.enabled).toBe(true);
  expect(f.call.muteAudio).not.toHaveBeenCalled();
  expect(f.call.unmuteAudio).not.toHaveBeenCalled();
  device.destroy();
});

it.each(["hangup", "device destroy"])("recovery completing after %s stops the newly captured track", async (end) => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  f.original.end();
  const pending = wrapped.recoverMicrophone!();
  await settle();
  const mic = vi.fn();
  wrapped.on("mic-track", mic);
  if (end === "hangup") f.emitCall("hangup"); else device.destroy();
  f.resolveGum();
  await pending;
  const fresh = f.acquired()!;
  expect(fresh.stop).toHaveBeenCalledOnce();
  expect(fresh.readyState).toBe("ended");
  expect(mic).not.toHaveBeenCalled();
  expect(wrapped.micState?.()).toBe("none");
  if (end === "hangup") device.destroy();
});

it("a late recovery on a closed call never touches a replacement call's microphone", async () => {
  const f = sdkFixture();
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const first = await device.connect({ params: { IntentId: intentId } });
  f.emitCall("active", new MediaStream());
  f.original.end();
  const pending = first.recoverMicrophone!();
  await settle();
  await first.disconnect();
  const g = sdkFixture();
  const otherDevice = adaptTelnyxClient(g.sdk, "sip:crm-park@sip.telnyx.com");
  await otherDevice.connect({ params: { IntentId: intentId } });
  g.emitCall("active", new MediaStream());
  f.resolveGum();
  await pending;
  expect(f.acquired()!.stop).toHaveBeenCalledOnce();
  expect(g.original.stop).not.toHaveBeenCalled();
  expect(g.original.readyState).toBe("live");
  device.destroy(); otherDevice.destroy();
});

it("monitors the local track of a call that is already active when wrapped, with no later notification", async () => {
  const f = sdkFixture({ activeAtCreate: true });
  const device = adaptTelnyxClient(f.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  const mic = vi.fn();
  wrapped.on("mic-track", mic);
  expect(wrapped.micState?.()).toBe("live");
  f.original.end();
  expect(mic).toHaveBeenCalledOnce();
  expect(wrapped.micState?.()).toBe("ended");
  // Recovery stays pending on the fixture's getUserMedia; only its start is asserted.
  void wrapped.recoverMicrophone!();
  await settle();
  expect(f.call.setAudioInDevice).toHaveBeenCalledWith("mic-device-1");
  device.destroy();
});
