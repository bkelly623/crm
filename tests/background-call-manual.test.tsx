// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";
// Real single-lead page, hook, controller and Telnyx adapter. Only the SDK
// class and HTTP are synthetic; no provider socket or call is ever opened.
const sdk = vi.hoisted(() => ({ newCall: vi.fn(), disconnect: vi.fn(), listeners: new Set<(value?: unknown) => void>() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: (value?: unknown) => void) {
      if (event === "telnyx.ready") queueMicrotask(() => listener());
      if (event === "telnyx.notification") sdk.listeners.add(listener);
    }
    off(_event: string, listener: (value?: unknown) => void) { sdk.listeners.delete(listener); }
    connect() {}
    disconnect() { sdk.disconnect(); }
    removeAllListeners() { sdk.listeners.clear(); }
    newCall(options: unknown) { return sdk.newCall(options); }
  },
}));
const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101", friendlyName: "PA office" };
const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: null, website: null };
const intentId = "11111111-1111-4111-8111-111111111111";
const base = { id: intentId, leadId: "lead-owned", expiresAt: "2099-01-01T00:00:00.000Z", finishedAt: null, recording: "do-not-record" };
const connectedIntent = { ...base, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false };
const terminalIntent = { ...base, state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true };
let telnyxCall: { id: string; direction: string; state: string; hangup: ReturnType<typeof vi.fn>; muteAudio: () => void; unmuteAudio: () => void };
let intent: unknown = null;
let getUserMedia: ReturnType<typeof vi.fn>;
beforeEach(() => {
  intent = null; sdk.listeners.clear(); sdk.disconnect.mockReset(); sdk.newCall.mockReset();
  telnyxCall = { id: "call-1", direction: "outbound", state: "new", hangup: vi.fn(), muteAudio() {}, unmuteAudio() {} };
  sdk.newCall.mockImplementation(() => telnyxCall);
  getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop() {} }] }));
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  fireEvent(document, new Event("visibilitychange"));
}
function install(override?: (url: string, init?: RequestInit) => Promise<Response> | undefined) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = override?.(url, init);
    if (custom) return custom;
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "locality" } });
    if (url === "/api/leads/lead-owned") return Response.json({ lead: { id: "lead-owned", callNotes: "" } });
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    if (init?.method === "POST") return Response.json({ requested: true });
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    fetcher,
    posts: () => fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/dialer/intents" && init?.method === "POST").length,
    reads: () => fetcher.mock.calls.filter(([url, init]) => String(url) === `/api/dialer/intents/${intentId}` && !init?.method).length,
  };
}
function sdkState(state: string) {
  telnyxCall.state = state;
  sdk.listeners.forEach(listener => listener({ type: "callUpdate", call: telnyxCall }));
}

it("manual: connected -> hidden -> visible keeps call, audio element and notes; foreground read reconciles without redial", async () => {
  const http = install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(sdk.newCall).toHaveBeenCalledOnce());
  intent = connectedIntent; sdkState("active");
  await screen.findByText("Recipient connected", undefined, { timeout: 4000 });
  const audio = document.querySelector("audio[data-crm-remote-audio]");
  expect(audio?.isConnected).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Edit notes" }));
  fireEvent.change(screen.getByLabelText("Notes draft"), { target: { value: "Asked about pricing" } });

  setVisibility("hidden");
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  const before = http.reads();
  setVisibility("visible");
  expect(http.reads()).toBe(before + 1);
  await waitFor(() => expect(screen.getByText("Recipient connected")).toBeTruthy());
  expect(screen.queryByText(/Call state uncertain/)).toBeNull();
  expect(audio?.isConnected).toBe(true);
  expect((screen.getByLabelText("Notes draft") as HTMLTextAreaElement).value).toBe("Asked about pricing");
  expect(telnyxCall.hangup).not.toHaveBeenCalled();
  expect(sdk.disconnect).not.toHaveBeenCalled();
  expect(sdk.newCall).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(http.posts()).toBe(1);

  intent = terminalIntent;
  setVisibility("hidden"); setVisibility("visible");
  await screen.findByText("Call settled by server — complete your wrap-up");
  expect(sdk.newCall).toHaveBeenCalledOnce();
  expect(http.posts()).toBe(1);
});

it("manual: Hang up after returning still ends this call once", async () => {
  install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(sdk.newCall).toHaveBeenCalledOnce());
  intent = connectedIntent; sdkState("active");
  await screen.findByText("Recipient connected", undefined, { timeout: 4000 });
  setVisibility("hidden"); setVisibility("visible");
  fireEvent.click(screen.getAllByRole("button", { name: "Hang up" })[0]);
  expect(telnyxCall.hangup).toHaveBeenCalledOnce();
  expect(sdk.newCall).toHaveBeenCalledOnce();
});

it("manual: hiding during the pending intent request attaches exactly that call and issues nothing more", async () => {
  let release!: () => void;
  const http = install((url, init) => url === "/api/dialer/intents" && init?.method === "POST"
    ? new Promise<Response>(resolve => { release = () => resolve(Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 })); })
    : undefined);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(http.posts()).toBe(1));
  setVisibility("hidden");
  release();
  await waitFor(() => expect(sdk.newCall).toHaveBeenCalledOnce());
  expect(sdk.newCall.mock.calls[0][0]).toMatchObject({ customHeaders: [{ name: "X-CRM-Intent-Id", value: intentId }] });
  setVisibility("visible");
  await screen.findByRole("button", { name: "Hang up" });
  expect(http.posts()).toBe(1);
  expect(sdk.newCall).toHaveBeenCalledOnce();
});

it("manual: a call cannot begin while the page is hidden", async () => {
  let release!: () => void;
  const http = install((url, init) => url === "/api/dialer/intents" && !init?.method
    ? new Promise<Response>(resolve => { release = () => resolve(Response.json({ intent: null })); })
    : undefined);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  setVisibility("hidden");
  release();
  expect((await screen.findAllByRole("alert")).some(node => /visible/i.test(node.textContent ?? ""))).toBe(true);
  expect(http.posts()).toBe(0);
  expect(sdk.newCall).not.toHaveBeenCalled();
});
