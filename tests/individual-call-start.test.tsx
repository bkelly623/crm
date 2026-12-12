// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";

const calls = vi.hoisted(() => ({ newCall: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: () => void) { if (event === "telnyx.ready") queueMicrotask(listener); }
    connect() {}
    disconnect() {}
    newCall(options: unknown) { return calls.newCall(options); }
  },
}));

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101", friendlyName: "PA office" };
const wa = { sid: "2060000000000000002", phoneNumber: "+12065550102", friendlyName: "WA office" };
const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const intentId = "11111111-1111-4111-8111-111111111111";
const issued = { id: intentId, leadId: "lead-owned", state: "issued", expiresAt: "2099-01-01T00:00:00.000Z", parentStatus: null, childStatus: null, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };

function payload(patch: Record<string, unknown> = {}) {
  return { lead, reason: null, message: null, numbers: [wa, pa], caller: { ...pa, source: "locality" }, ...patch };
}

beforeEach(() => {
  calls.newCall.mockReset();
  calls.newCall.mockReturnValue({ on() {}, hangup() {}, muteAudio() {}, unmuteAudio() {} });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

function install(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => handler(String(url), init));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function okFetch(body: Record<string, unknown> = payload(), intent: Response | null = null) {
  return install(async (url, init) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json(body);
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return intent ?? Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent: issued });
    return Response.json({ intent: null });
  });
}

async function open(body?: Record<string, unknown>, intent: Response | null = null) {
  const fetcher = okFetch(body ?? payload(), intent);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  return fetcher;
}

it("one Call press prepares audio, uses the recommended caller, and connects once", async () => {
  const fetcher = await open();
  const button = await screen.findByRole("button", { name: "Call Owned fixture" });
  expect((button as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText("Calling from +16105550101")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load numbers" })).toBeNull();
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByRole("button", { name: "Hang up" })).toBeTruthy();
  await waitFor(() => expect(calls.newCall).toHaveBeenCalledOnce());
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
  const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({ leadId: "lead-owned", callerIdSid: pa.sid });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(calls.newCall.mock.calls[0][0]).toMatchObject({ destinationNumber: "sip:crm@sip.telnyx.com", audio: true, customHeaders: [{ name: "X-CRM-Intent-Id", value: intentId }] });
});

it("clears a leftover auto-start flag without dialing, then one Call press does not repeat on refresh", async () => {
  sessionStorage.setItem("crm.placeLead", "lead-owned");
  const fetcher = await open();
  await screen.findByRole("button", { name: "Call Owned fixture" });
  expect(sessionStorage.getItem("crm.placeLead")).toBeNull();
  expect(calls.newCall).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("next-lead"))).toBe(false);
  expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(calls.newCall).toHaveBeenCalledOnce());
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findAllByText("Owned fixture");
  expect(calls.newCall).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("uses an explicit caller change instead of the recommendation", async () => {
  const fetcher = await open();
  await screen.findByRole("button", { name: "Call Owned fixture" });
  fireEvent.change(screen.getByLabelText("Change caller number"), { target: { value: wa.sid } });
  fireEvent.click(screen.getByRole("button", { name: "Call Owned fixture" }));
  await waitFor(() => expect(calls.newCall).toHaveBeenCalledOnce());
  expect(JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body))).toMatchObject({ callerIdSid: wa.sid });
  expect(sessionStorage.getItem("crm.callerOverride.lead-owned")).toBe(wa.sid);
});

it("shows a microphone rejection and does not issue an intent", async () => {
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new Error("denied"));
  const fetcher = await open();
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/microphone|Calling unavailable/i);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  expect(calls.newCall).not.toHaveBeenCalled();
});

it("shows the missing inventory reason and does not connect", async () => {
  const fetcher = await open(payload({ numbers: [], caller: null, message: "No owned caller number is available." }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/No owned caller number/);
  expect((screen.getByRole("button", { name: "Call Owned fixture" }) as HTMLButtonElement).disabled).toBe(true);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("shows an authorization failure for the selected lead", async () => {
  install(async (url) => url.includes("/api/dialer/leads/") ? Response.json({ error: "This lead is not available to you." }, { status: 401 }) : Response.json({ intent: null }));
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/not available/);
  expect(screen.queryByRole("button", { name: /Call / })).toBeNull();
});

it("shows a provider failure after the microphone is ready", async () => {
  const fetcher = await open(undefined, Response.json({ error: "Calling unavailable" }, { status: 503 }));
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/uncertain|unavailable|retry|status/i);
  expect(calls.newCall).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("does not connect a different lead or a blocked lead", async () => {
  install(async (url) => {
    if (url.endsWith("/lead-owned")) return Response.json({ lead: { ...lead, id: "lead-other" }, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    return Response.json({ intent: null });
  });
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/different lead/);
  expect(calls.newCall).not.toHaveBeenCalled();
});

it("waits for the previous-call check instead of dropping the lead click", async () => {
  let release: (value: Response) => void = () => {};
  install(async (url, init) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json(payload());
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && !init?.method) return new Promise<Response>(resolve => { release = resolve; });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: issued });
  });
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  expect(await screen.findByText("Calling from +16105550101")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Call Owned fixture" }));
  expect(calls.newCall).not.toHaveBeenCalled();
  release(Response.json({ intent: null }));
  await waitFor(() => expect(calls.newCall).toHaveBeenCalledOnce());
});

it("shows why a previous call blocks Prepare and does not dial", async () => {
  const blocking = { ...issued, locked: true, canStartNewIntent: false, state: "issued" };
  install(async (url, init) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json(payload());
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    return Response.json({ intent: blocking });
  });
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/previous call|Check server status/i);
  expect(calls.newCall).not.toHaveBeenCalled();
});

it("keeps DNC and an existing lease from starting", async () => {
  const fetcher = await open(payload({ reason: "reserved", message: "This lead already has a call in progress.", numbers: [], caller: null }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/in progress/);
  expect((screen.getByRole("button", { name: "Call Owned fixture" }) as HTMLButtonElement).disabled).toBe(true);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});
