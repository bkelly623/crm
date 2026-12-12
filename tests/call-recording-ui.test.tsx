// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";
import { LeadRecordings } from "@/components/leads/lead-recordings";

const sdk = vi.hoisted(() => ({ newCall: vi.fn(), hangup: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: () => void) { if (event === "telnyx.ready") queueMicrotask(listener); }
    connect() {}
    disconnect() {}
    newCall(options: unknown) { return sdk.newCall(options); }
  },
}));

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101", friendlyName: "PA office" };
const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const intentId = "11111111-1111-4111-8111-111111111111";
const recordingPath = `/api/dialer/intents/${intentId}/recording`;
const base = { id: intentId, leadId: "lead-owned", expiresAt: "2099-01-01T00:00:00.000Z", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };
const ringing = { ...base, state: "ringing", parentStatus: "in-progress", childStatus: "ringing" };
const connected = { ...base, state: "connected", parentStatus: "in-progress", childStatus: "in-progress" };

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
let intent: Record<string, unknown> = ringing;
let recordingState = "none";
let override: Handler = () => undefined;

function install() {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = await override(url, init);
    if (custom) return custom;
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "locality" } });
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    if (url === "/api/dialer/intents") return Response.json({ intent: null });
    if (url.startsWith(recordingPath) && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      recordingState = body.action === "start" ? "recording" : "stopped";
      return Response.json({ recording: { state: recordingState } });
    }
    if (url.startsWith(recordingPath)) return Response.json({ recording: { state: recordingState } });
    if (url === "/api/leads/lead-owned/recordings") return Response.json({ leadId: "lead-owned", recordings: [] });
    if (url === "/api/leads/lead-owned") return Response.json({ lead: { id: "lead-owned", callNotes: "Prior note" } });
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const recordingPosts = (fetcher: ReturnType<typeof install>) => fetcher.mock.calls.filter(([url, init]) => String(url).includes("/recording") && init?.method === "POST");

beforeEach(() => {
  intent = ringing; recordingState = "none"; override = () => undefined;
  sdk.newCall.mockReset(); sdk.hangup.mockReset();
  sdk.newCall.mockReturnValue({ on() {}, hangup: sdk.hangup, muteAudio() {}, unmuteAudio() {} });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

async function placeCall() {
  const fetcher = install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" recording="on" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await screen.findByRole("button", { name: "Hang up" });
  return fetcher;
}
const recordButton = () => within(screen.getByRole("region", { name: "Call recording" })).getByRole("button", { name: "Record call" }) as HTMLButtonElement;

it("single-lead call: Record is disabled until the recipient is connected and never starts on its own", async () => {
  const fetcher = await placeCall();
  expect(recordButton().disabled).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 1500));
  expect(recordButton().disabled).toBe(true);
  intent = connected;
  await waitFor(() => expect(recordButton().disabled).toBe(false), { timeout: 5000 });
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(recordingPosts(fetcher)).toHaveLength(0);
  expect(screen.queryByRole("checkbox")).toBeNull();
}, 15000);

it("single-lead call: a stale server claim is re-read until it becomes Retry start, with no automatic start", async () => {
  recordingState = "starting";
  const fetcher = await placeCall();
  intent = connected;
  await screen.findByText("Starting recording…", undefined, { timeout: 5000 });
  recordingState = "start_uncertain";
  await screen.findByRole("button", { name: "Retry start" }, { timeout: 10000 });
  expect(recordingPosts(fetcher)).toHaveLength(0);
  expect(screen.getAllByRole("region", { name: "Lead notes" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
}, 25000);

it("single-lead call: consent acknowledgment gates Start, then exact scoped start and stop", async () => {
  const fetcher = await placeCall();
  intent = connected;
  await waitFor(() => expect(recordButton().disabled).toBe(false), { timeout: 5000 });
  fireEvent.click(recordButton());
  const start = screen.getByRole("button", { name: "Start recording" }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  fireEvent.click(start);
  expect(recordingPosts(fetcher)).toHaveLength(0);
  fireEvent.click(screen.getByRole("checkbox", { name: /recipient agreed to be recorded/ }));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await screen.findByText("Recording both sides of this call.");
  const [[startUrl, startInit]] = recordingPosts(fetcher);
  expect(startUrl).toBe(recordingPath);
  expect(JSON.parse(String(startInit?.body))).toEqual({ action: "start", leadId: "lead-owned", consentAcknowledged: true });
  expect(startInit?.credentials).toBe("same-origin");
  // Hang up and manual notes stay available while recording.
  expect((screen.getByRole("button", { name: "Hang up" }) as HTMLButtonElement).disabled).toBe(false);
  expect(await screen.findByRole("button", { name: "Edit notes" })).toBeTruthy();
  expect(screen.getAllByRole("region", { name: "Lead notes" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
  await screen.findByText("Recording stopped.");
  expect(JSON.parse(String(recordingPosts(fetcher)[1][1]?.body))).toEqual({ action: "stop", leadId: "lead-owned" });
  expect(recordingPosts(fetcher)).toHaveLength(2);
  expect(sdk.hangup).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("/hangup"))).toBe(false);
}, 15000);

it("single-lead call: an unconfirmed start shows Retry start, which resends the same scoped command", async () => {
  override = (url, init) => {
    if (url === recordingPath && init?.method === "POST" && JSON.parse(String(init.body)).action === "start") {
      recordingState = recordingState === "none" ? "start_uncertain" : "recording";
      return Response.json({ recording: { state: recordingState } });
    }
  };
  const fetcher = await placeCall();
  intent = connected;
  await waitFor(() => expect(recordButton().disabled).toBe(false), { timeout: 5000 });
  fireEvent.click(recordButton());
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await screen.findByText("Recording start was not confirmed. It may be recording.");
  expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry start" }));
  await screen.findByText("Recording both sides of this call.");
  const bodies = recordingPosts(fetcher).map(([, init]) => JSON.parse(String(init?.body)));
  expect(bodies).toEqual([
    { action: "start", leadId: "lead-owned", consentAcknowledged: true },
    { action: "start", leadId: "lead-owned", consentAcknowledged: true },
  ]);
}, 15000);

it("single-lead call: a timed-out start keeps the call and offers a retry without dialing again", async () => {
  override = (url, init) => {
    if (url === recordingPath && init?.method === "POST") return Response.json({ error: "Recording state unavailable" }, { status: 503 });
  };
  const fetcher = await placeCall();
  intent = connected;
  await waitFor(() => expect(recordButton().disabled).toBe(false), { timeout: 5000 });
  fireEvent.click(recordButton());
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await screen.findByText(/Retry does not create a second recording/);
  expect((screen.getByRole("button", { name: "Start recording" }) as HTMLButtonElement).disabled).toBe(false);
  expect(fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toHaveLength(1);
  expect(sdk.newCall).toHaveBeenCalledOnce();
}, 15000);

it("single-lead call: recording off keeps the existing page with no Record control", async () => {
  install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByRole("button", { name: "Call Owned fixture" });
  expect(screen.queryByRole("region", { name: "Call recording" })).toBeNull();
  expect(screen.getByText(/Recording off\./)).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Edit notes" })).toBeTruthy();
});

it("recordings panel renders only the matching lead and only same-origin audio", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("lead-a")
    ? Response.json({ leadId: "lead-a", recordings: [{ id: "33333333-3333-4333-8333-333333333333", at: "2026-10-27T15:00:00.000Z", connectedSeconds: 75, url: "https://media.example.test/leak" }] })
    : Response.json({ leadId: "lead-a", recordings: [{ id: "44444444-4444-4444-8444-444444444444", at: "2026-10-27T15:00:00.000Z", connectedSeconds: 90 }] })));
  const view = render(<LeadRecordings leadId="lead-a" />);
  const audio = await screen.findByLabelText("Call recording from 2026-10-27T15:00:00.000Z");
  expect(audio.getAttribute("src")).toBe("/api/recordings/33333333-3333-4333-8333-333333333333/audio");
  expect(screen.getByText(/1:15 connected/)).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("media.example.test");
  view.rerender(<LeadRecordings key="lead-b" leadId="lead-b" />);
  await waitFor(() => expect(screen.getByText("Call recordings are unavailable.")).toBeTruthy());
  expect(document.querySelector("audio")).toBeNull();
});

it("recordings panel stays hidden when the lead has no retained recordings", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ leadId: "lead-a", recordings: [] })));
  await act(async () => { render(<LeadRecordings leadId="lead-a" />); });
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call recordings" })).toBeNull());
  expect(screen.queryByText("Call recordings are unavailable.")).toBeNull();
});
