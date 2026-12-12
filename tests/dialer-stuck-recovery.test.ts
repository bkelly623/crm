import { afterEach, expect, it, vi } from "vitest";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
import { BrowserDialer } from "@/components/dialer/browser-dialer";
import { SequentialSession } from "@/components/dialer/sequential-session";

const intentId = "11111111-1111-4111-8111-111111111111";
const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); });

function parkedClient() {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const call = { id: "call-1", direction: "outbound", state: "active", hangup: vi.fn(async () => undefined) };
  const sdk = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    removeAllListeners: vi.fn(),
    on: (event: string, listener: (value?: unknown) => void) => { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    off: (event: string, listener: (value?: unknown) => void) => { handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== listener)); },
    newCall: vi.fn(() => call),
  };
  return {
    sdk,
    emit(state: string) {
      call.state = state;
      handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call }));
    },
  };
}

async function startedSession() {
  const parked = parkedClient();
  const dialer = new BrowserDialer({
    fetch: async (url, init) => {
      if (String(url).includes("token")) return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
      if (init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
      return Response.json({ intent: null });
    },
    microphone: async () => undefined,
    createDevice: async () => adaptTelnyxClient(parked.sdk, "sip:crm@sip.telnyx.com"),
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
    tokenPath: "/api/telnyx/token",
  });
  await dialer.recover();
  const session = new SequentialSession(dialer, {
    selection: () => ({ listId: "list-1", callerIdSid: "6100000000000000001", passId: "11111111-1111-4111-8111-111111111111", passVersion: 1 }),
    next: async () => "lead-1",
  });
  cleanups.push(() => { session.dispose(); dialer.dispose(); });
  await session.start();
  return { parked, dialer, session };
}

it("treats Telnyx recovering as transport loss and does not redial", async () => {
  const { parked, dialer, session } = await startedSession();
  const connects = parked.sdk.newCall.mock.calls.length;
  parked.emit("recovering");
  expect(dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(dialer.snapshot.phase).toBe("reconciling");
  expect(dialer.snapshot.locked).toBe(true);
  expect(dialer.snapshot.autoAdvanceSafe).toBe(false);
  expect(session.snapshot.active).toBe(false);
  expect(session.snapshot.error).toMatch(/restarting requires your action/);
  expect(parked.sdk.newCall).toHaveBeenCalledTimes(connects);
});

it("treats a Telnyx hangup as local disconnect and still allows authoritative auto-next", async () => {
  const { parked, dialer, session } = await startedSession();
  parked.emit("hangup");
  expect(dialer.snapshot.error).toBe("");
  expect(dialer.snapshot.autoAdvanceSafe).toBe(true);
  expect(dialer.snapshot.phase).toBe("reconciling");
  expect(session.snapshot.active).toBe(true);
  expect(session.snapshot.error).not.toMatch(/audio error/);
  parked.emit("destroy");
  expect(dialer.snapshot.error).toBe("");
  expect(dialer.snapshot.autoAdvanceSafe).toBe(true);
  expect(session.snapshot.active).toBe(true);
});
