import { expect, it, vi } from "vitest";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";

const intentId = "11111111-1111-4111-8111-111111111111";

function client() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const callHandlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = {
    direction: "outbound",
    state: "new",
    hangup: vi.fn(async () => undefined),
    muteAudio: vi.fn(),
    unmuteAudio: vi.fn(),
    dtmf: vi.fn(),
    on: (event: string, listener: (value?: unknown) => void) => {
      callHandlers.set(event, [...(callHandlers.get(event) ?? []), listener]);
    },
  };
  return {
    call,
    emit(event: string, value?: unknown) { handlers.get(event)?.forEach(listener => listener(value)); },
    emitCall(state: string) {
      call.state = state;
      const notice = { type: "callUpdate", call };
      handlers.get("telnyx.notification")?.forEach(listener => listener(notice));
      callHandlers.get("telnyx.notification")?.forEach(listener => listener(notice));
    },
    sdk: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(),
      on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
      newCall: vi.fn((_options: { destinationNumber: string; audio: boolean; customHeaders: { name: string; value: string }[] }) => call),
    },
  };
}

it("places the browser leg only to the park SIP URI and never sends a caller number", async () => {
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  expect(fixture.sdk.newCall).toHaveBeenCalledTimes(1);
  const options = fixture.sdk.newCall.mock.calls[0][0];
  expect(options).toEqual({
    destinationNumber: "sip:crm-park@sip.telnyx.com",
    audio: true,
    customHeaders: [{ name: "X-CRM-Intent-Id", value: intentId }],
  });
  expect(options).not.toHaveProperty("callerNumber");
  wrapped.mute(true);
  expect(fixture.call.muteAudio).toHaveBeenCalledOnce();
  wrapped.mute(false);
  expect(fixture.call.unmuteAudio).toHaveBeenCalledOnce();
  wrapped.sendDigits("1#");
  expect(fixture.call.dtmf).toHaveBeenCalledWith("1#");
  wrapped.disconnect();
  expect(fixture.call.hangup).toHaveBeenCalledOnce();
});

it("hangs up an inbound browser notification instead of answering it", () => {
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const errors = vi.fn();
  device.on("error", errors);
  const inbound = { direction: "inbound", state: "ringing", hangup: vi.fn(), answer: vi.fn() };
  fixture.emit("telnyx.notification", { type: "callUpdate", call: inbound });
  expect(inbound.hangup).toHaveBeenCalledOnce();
  expect(inbound.answer).not.toHaveBeenCalled();
  expect(errors).toHaveBeenCalled();
});

it("replays an already active leg once when the subscriber attaches", async () => {
  const fixture = client();
  fixture.call.state = "active";
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  const events: string[] = [];
  wrapped.on("accept", () => events.push("accept"));
  wrapped.on("error", () => events.push("error"));
  expect(events).toEqual(["accept"]);
  fixture.emitCall("active");
  expect(events).toEqual(["accept"]);
});

it("rejects a park destination that is a phone number", () => {
  expect(() => adaptTelnyxClient(client().sdk, "+12025550101")).toThrow();
});

it("maps a normal hangup to disconnect and keeps recovering and destroy distinct", async () => {
  const fixture = client();
  const device = adaptTelnyxClient(fixture.sdk, "sip:crm-park@sip.telnyx.com");
  const wrapped = await device.connect({ params: { IntentId: intentId } });
  const events: string[] = [];
  for (const event of ["disconnect", "reconnecting", "error", "cancel", "reject"]) wrapped.on(event, () => events.push(event));
  delete (fixture.call as { on?: unknown }).on;
  fixture.emitCall("hangup");
  expect(events).toEqual(["disconnect"]);
  fixture.emitCall("destroy");
  expect(events).toEqual(["disconnect"]);
  expect(fixture.call.hangup).not.toHaveBeenCalled();
  const failed = client();
  const again = adaptTelnyxClient(failed.sdk, "sip:crm-park@sip.telnyx.com");
  const broken = await again.connect({ params: { IntentId: intentId } });
  const failures: string[] = [];
  for (const event of ["disconnect", "error", "cancel", "reject"]) broken.on(event, () => failures.push(event));
  failed.emitCall("destroy");
  expect(failures).toEqual(["error", "cancel", "reject"]);
  const dropped = client();
  const third = adaptTelnyxClient(dropped.sdk, "sip:crm-park@sip.telnyx.com");
  const leg = await third.connect({ params: { IntentId: intentId } });
  const recovery: string[] = [];
  leg.on("reconnecting", () => recovery.push("reconnecting"));
  dropped.emitCall("recovering");
  expect(recovery).toEqual(["reconnecting"]);
});
