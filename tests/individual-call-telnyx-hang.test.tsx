// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";
import { BrowserDialer } from "@/components/dialer/browser-dialer";

const rtc = vi.hoisted(() => ({ mode: "late" as "never" | "late", disconnect: vi.fn(), newCall: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    private handlers = new Map<string, Array<() => void>>();
    on(event: string, listener: () => void) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), listener]); }
    connect() {
      if (rtc.mode === "late") setTimeout(() => this.handlers.get("telnyx.ready")?.forEach(listener => listener()), 40);
    }
    disconnect() { rtc.disconnect(); }
    newCall(options: unknown) { return rtc.newCall(options); }
  },
}));

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101" };
const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const intentId = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  rtc.mode = "late";
  rtc.disconnect.mockReset();
  rtc.newCall.mockReset();
  rtc.newCall.mockReturnValue({ on() {}, hangup() {} });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function fetchOk() {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

it("posts exactly once after a late telnyx.ready through the mounted one-off Call", async () => {
  const fetcher = fetchOk();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(rtc.newCall).toHaveBeenCalledOnce());
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("controller prepare surfaces Telnyx registration timeout with no intent POST", async () => {
  await import("@/components/dialer/telnyx-sdk-adapter");
  vi.useFakeTimers();
  rtc.mode = "never";
  const posts: string[] = [];
  const dialer = new BrowserDialer({
    fetch: async (input, init) => {
      const url = String(input);
      if (url.includes("/api/telnyx/token")) return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
      if (init?.method === "POST") { posts.push(url); return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 }); }
      return Response.json({ intent: null });
    },
    microphone: async () => undefined,
    createDevice: async (token, session) => {
      const { connectTelnyxDevice } = await import("@/components/dialer/telnyx-sdk-adapter");
      return connectTelnyxDevice(token, session);
    },
    schedule: (callback, delay) => setTimeout(callback, delay),
    cancel: timer => clearTimeout(timer),
    tokenPath: "/api/telnyx/token",
  });
  await dialer.recover();
  expect(dialer.snapshot.locked).toBe(false);
  const pending = dialer.prepare();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(12000);
  await pending;
  expect(dialer.snapshot.ready).toBe(false);
  expect(dialer.snapshot.error).toMatch(/Telnyx registration timed out/);
  expect(posts).toEqual([]);
  expect(rtc.disconnect).toHaveBeenCalled();
  dialer.dispose();
});
