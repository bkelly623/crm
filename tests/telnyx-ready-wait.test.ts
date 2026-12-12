import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  vi.doUnmock("@telnyx/webrtc");
});

function installClient(behavior: "ready-late" | "never" | "error" | "ready-sync", order: string[] = []) {
  const disconnect = vi.fn();
  const handlers = new Map<string, Array<() => void>>();
  vi.doMock("@telnyx/webrtc", () => ({
    TelnyxRTC: class {
      on(event: string, listener: () => void) {
        order.push(event);
        handlers.set(event, [...(handlers.get(event) ?? []), listener]);
      }
      connect() {
        order.push("connect");
        if (behavior === "ready-late") setTimeout(() => handlers.get("telnyx.ready")?.forEach(listener => listener()), 50);
        if (behavior === "ready-sync") handlers.get("telnyx.ready")?.forEach(listener => listener());
        if (behavior === "error") queueMicrotask(() => handlers.get("telnyx.error")?.forEach(listener => listener()));
      }
      disconnect = disconnect;
    },
  }));
  return { disconnect, handlers };
}

it("resolves when telnyx.ready fires synchronously during connect", async () => {
  installClient("ready-sync");
  const { connectTelnyxDevice } = await import("@/components/dialer/telnyx-sdk-adapter");
  await expect(connectTelnyxDevice("token", { parkDestination: "sip:crm@sip.telnyx.com" })).resolves.toBeTruthy();
});

it("resolves after a delayed telnyx.ready", async () => {
  installClient("ready-late");
  const { connectTelnyxDevice } = await import("@/components/dialer/telnyx-sdk-adapter");
  await expect(connectTelnyxDevice("token", { parkDestination: "sip:crm@sip.telnyx.com" })).resolves.toBeTruthy();
});

it("times out when telnyx.ready never arrives, disconnects, and ignores a late ready", async () => {
  vi.resetModules();
  const order: string[] = [];
  const { disconnect, handlers } = installClient("never", order);
  const { connectTelnyxDevice } = await import("@/components/dialer/telnyx-sdk-adapter");
  vi.useFakeTimers();
  const pending = connectTelnyxDevice("token", { parkDestination: "sip:crm@sip.telnyx.com" });
  const expectation = expect(pending).rejects.toThrow(/Telnyx registration timed out/);
  // Dynamic import completes asynchronously: advance the readiness deadline only
  // after the real adapter has installed its timer and invoked SDK connect.
  await vi.waitFor(() => expect(order).toContain("connect"));
  await vi.advanceTimersByTimeAsync(12000);
  await expectation;
  expect(order).toEqual(["telnyx.ready", "telnyx.error", "connect"]);
  expect(disconnect).toHaveBeenCalledTimes(1);
  handlers.get("telnyx.ready")?.forEach(listener => listener());
  expect(disconnect).toHaveBeenCalledTimes(1);
});

it("rejects a telnyx.error before the timeout", async () => {
  installClient("error");
  const { connectTelnyxDevice } = await import("@/components/dialer/telnyx-sdk-adapter");
  await expect(connectTelnyxDevice("token", { parkDestination: "sip:crm@sip.telnyx.com" })).rejects.toThrow(/Telnyx registration failed/);
});
