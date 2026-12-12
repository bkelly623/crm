// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { BrowserCallControls } from "@/components/dialer/browser-call-controls";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const intentId = "11111111-1111-4111-8111-111111111111";

// jsdom 26 does not implement MediaStream. This fixture is only the stream object
// the SDK assigns to srcObject; it does not produce audio.
class FixtureStream {
  getTracks() { return []; }
  getAudioTracks() { return []; }
}
beforeEach(() => { vi.stubGlobal("MediaStream", FixtureStream); });

// Installed @telnyx/webrtc 2.27.10 attachMediaStream: unresolved remoteElement is a no-op.
// It sets autoplay/playsinline and srcObject, and does not call play().
function sdkAttach(tag: unknown, stream: MediaStream) {
  const element = tag instanceof HTMLMediaElement ? tag : null;
  if (element === null) return;
  if (!element.getAttribute("autoplay")) element.setAttribute("autoplay", "autoplay");
  if (!element.getAttribute("playsinline")) element.setAttribute("playsinline", "playsinline");
  element.srcObject = stream;
}

function client() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = {
    id: "call-1",
    direction: "outbound",
    state: "new",
    remoteStream: undefined as MediaStream | undefined,
    options: undefined as { destinationNumber?: string; audio?: boolean; remoteElement?: HTMLAudioElement } | undefined,
    hangup: vi.fn(async () => undefined),
    muteAudio: vi.fn(),
    unmuteAudio: vi.fn(),
    dtmf: vi.fn(),
  };
  return {
    call,
    emitCall(state: string, stream?: MediaStream) {
      call.state = state;
      if (stream) {
        call.remoteStream = stream;
        sdkAttach(call.options?.remoteElement, stream);
      }
      handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
    },
    sdk: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(),
      on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
      newCall: vi.fn((options: { destinationNumber: string; audio: true; remoteElement?: HTMLAudioElement; customHeaders: { name: string; value: string }[] }) => { call.options = options; return call; }),
    },
  };
}

afterEach(() => {
  cleanup();
  document.querySelectorAll("audio").forEach(node => node.remove());
});

it("detects blocked media attached after the last callUpdate", async () => {
  vi.spyOn(HTMLAudioElement.prototype, "play").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  fixture.emitCall("active");
  const audio = fixture.call.options!.remoteElement!;
  sdkAttach(audio, new MediaStream());
  audio.dispatchEvent(new Event("loadedmetadata"));
  await waitFor(() => expect(wrapped.remoteAudio).toBe("blocked"));
  device.destroy();
});

it("removes remote audio when the other side hangs up", async () => {
  vi.spyOn(HTMLAudioElement.prototype, "pause").mockImplementation(() => undefined);
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  await device.connect({ params: { IntentId: intentId } });
  const audio = fixture.call.options!.remoteElement!;
  fixture.emitCall("hangup");
  expect(audio.isConnected).toBe(false);
  expect(audio.srcObject).toBeNull();
  device.destroy();
});

it("passes a mounted audio element so the SDK can attach remote media", async () => {
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  await device.connect({ params: { IntentId: intentId } });
  const options = fixture.sdk.newCall.mock.calls[0][0];
  expect(options.destinationNumber).toBe("sip:crm-park@sip.telnyx.com");
  expect(options.audio).toBe(true);
  const remote = options.remoteElement;
  expect(remote).toBeInstanceOf(HTMLAudioElement);
  if (!remote) throw new Error("missing remote element");
  expect(remote.isConnected).toBe(true);
  expect(remote.muted).toBe(false);
  const stream = new MediaStream();
  fixture.emitCall("active", stream);
  expect(remote.srcObject).toBe(stream);
});

it("retries blocked playback from a visible control without treating local active as connected", async () => {
  const play = vi.spyOn(HTMLAudioElement.prototype, "play").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
  const fixture = client();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  const controller = createRef<BrowserDialer>();
  controller.current = dialer;
  const view = render(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />);
  dialer.subscribe(() => view.rerender(<BrowserCallControls voice={dialer.snapshot} controller={controller} disabled={false} />));
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "PN" + "1".repeat(32));
  fixture.emitCall("active", new MediaStream());
  await waitFor(() => expect(dialer.snapshot.remoteAudio).toBe("blocked"));
  expect(screen.queryByText("Recipient connected")).toBeNull();
  expect(dialer.snapshot.error).toBe("");
  const button = screen.getByRole("button", { name: "Enable call audio" });
  expect(button.className).toContain("min-h-[48px]");
  play.mockResolvedValue(undefined);
  fireEvent.click(button);
  await waitFor(() => expect(dialer.snapshot.remoteAudio).toBe("playing"));
  expect(screen.queryByRole("button", { name: "Enable call audio" })).toBeNull();
  expect(fixture.call.muteAudio).not.toHaveBeenCalled();
});

it("removes the remote element on hangup and uses a new one for the next call", async () => {
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const first = await device.connect({ params: { IntentId: intentId } });
  const firstElement = fixture.sdk.newCall.mock.calls[0][0].remoteElement as HTMLAudioElement;
  const track = { stop: vi.fn(), enabled: true };
  const stream = new MediaStream();
  Object.defineProperty(stream, "getTracks", { value: () => [track] });
  fixture.emitCall("active", stream);
  await first.disconnect();
  expect(firstElement.isConnected).toBe(false);
  expect(firstElement.srcObject).toBeNull();
  expect(track.stop).not.toHaveBeenCalled();
  expect(track.enabled).toBe(true);
  await device.connect({ params: { IntentId: intentId } });
  const secondElement = fixture.sdk.newCall.mock.calls[1][0].remoteElement as HTMLAudioElement;
  expect(secondElement).not.toBe(firstElement);
  expect(secondElement.isConnected).toBe(true);
  expect(document.querySelectorAll("audio[data-crm-remote-audio]")).toHaveLength(1);
  device.destroy();
  expect(document.querySelectorAll("audio[data-crm-remote-audio]")).toHaveLength(0);
});

it("plays media that is already attached when the call update listener subscribes", async () => {
  const play = vi.spyOn(HTMLAudioElement.prototype, "play").mockResolvedValue(undefined);
  const fixture = client();
  const stream = new MediaStream();
  fixture.sdk.newCall.mockImplementation((options: { remoteElement?: HTMLAudioElement }) => {
    fixture.call.options = options;
    fixture.call.state = "active";
    fixture.call.remoteStream = stream;
    sdkAttach(options.remoteElement, stream);
    return fixture.call;
  });
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  await waitFor(() => expect(wrapped.remoteAudio).toBe("playing"));
  expect((fixture.call.options?.remoteElement as HTMLAudioElement).srcObject).toBe(stream);
  expect(play).toHaveBeenCalled();
  device.destroy();
});

it("drops remote audio when hangup cancels a connect that has not been stored yet", async () => {
  const fixture = client();
  const real = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const device = {
    on: real.on.bind(real),
    updateToken() { throw new Error("unused"); },
    destroy() { real.destroy(); },
    connect(options: { params: { IntentId: string } }) {
      const pending = real.connect(options);
      return new Promise<Awaited<ReturnType<typeof real.connect>>>(resolve => { pending.then(resolve); });
    },
  };
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm-park@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  const dialer = new BrowserDialer({
    fetch: fetcher,
    microphone: async () => undefined,
    createDevice: async () => device,
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  } as DialerDependencies);
  await dialer.recover();
  await dialer.prepare();
  const started = dialer.start("lead-1", "PN" + "1".repeat(32));
  await waitFor(() => expect(fixture.sdk.newCall).toHaveBeenCalledOnce());
  expect(document.querySelectorAll("audio[data-crm-remote-audio]")).toHaveLength(1);
  dialer.hangUp();
  await started;
  expect(document.querySelectorAll("audio[data-crm-remote-audio]")).toHaveLength(0);
  expect(fixture.sdk.newCall).toHaveBeenCalledOnce();
});
