// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101" };
const lead = { id: "lead-owned", businessName: "JB Towing fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const staleId = "22222222-2222-4222-8222-222222222222";
const newId = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
const base = { leadId: "lead-owned", expiresAt: "2026-01-01T00:00:00.000Z", finishedAt: null, recording: "do-not-record" };
// Browser leg ended, recipient leg never reported terminal: server read alone cannot settle it.
const stale = { ...base, id: staleId, state: "uncertain", parentStatus: "completed", childStatus: "ringing", locked: true, canStartNewIntent: false };
const settled = { ...base, id: staleId, state: "terminal", parentStatus: "completed", childStatus: "failed", finishedAt: "2026-01-01T00:01:00.000Z", locked: false, canStartNewIntent: true };
const connected = { ...base, id: staleId, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false };

type Server = {
  intent: Record<string, unknown> | null;
  leaseOnLead: "self" | "other" | null;
  reconcile: () => Promise<Response> | Response;
};

beforeEach(() => {
  calls.newCall.mockReset();
  calls.newCall.mockReturnValue({ on() {}, hangup() {}, muteAudio() {}, unmuteAudio() {} });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

// Mirrors the route contracts: the lead route reports `reserved` while a lease
// exists; plain reads never settle; only POST reconcile can prove the end.
function serve(server: Server) {
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/dialer/leads/lead-owned") {
      return server.leaseOnLead
        ? Response.json({ lead, reason: "reserved", message: "A call is already in progress for you or this lead. Finish it before starting another.", numbers: [], caller: null })
        : Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    }
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && method === "POST") {
      server.intent = { ...base, id: newId, state: "issued", parentStatus: null, childStatus: null, locked: true, canStartNewIntent: false };
      server.leaseOnLead = "self";
      return Response.json({ intent: { id: newId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    }
    if (url === "/api/dialer/intents") return Response.json({ intent: server.intent });
    if (url === `/api/dialer/intents/${staleId}/reconcile`) return server.reconcile();
    if (url === `/api/dialer/intents/${staleId}/hangup`) return Response.json({ requested: true });
    if (url.startsWith("/api/dialer/intents/")) {
      const id = url.split("/")[4];
      return server.intent && server.intent.id === id ? Response.json({ intent: server.intent }) : Response.json({ error: "Not found" }, { status: 404 });
    }
    if (url === "/api/dialer/diagnostics") return Response.json({ ok: true });
    if (url.startsWith("/api/leads/")) return Response.json({ lead: { id: "lead-owned", callNotes: "" } });
    return Response.json({ error: "unexpected" }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const posts = (fetcher: ReturnType<typeof serve>, path: string) => fetcher.mock.calls.filter(([url, init]) => String(url) === path && init?.method === "POST");
const callButton = () => screen.getByRole("button", { name: "Call JB Towing fixture" }) as HTMLButtonElement;

it("auto-reconciles a stale owned call proven ended and restores Call without Check server status", async () => {
  const server: Server = { intent: stale, leaseOnLead: "self", reconcile: () => { server.intent = settled; server.leaseOnLead = null; return Response.json({ intent: settled }); } };
  const fetcher = serve(server);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByText("JB Towing fixture");
  await waitFor(() => expect(callButton().disabled).toBe(false));
  expect(screen.queryByText(/A call is already in progress/)).toBeNull();
  expect(screen.queryByText(/previous call is still open/i)).toBeNull();
  expect(screen.getByText("Calling from +16105550101")).toBeTruthy();
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(1);
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/hangup`)).toHaveLength(0);
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
  expect(calls.newCall).not.toHaveBeenCalled();
  fireEvent.click(callButton());
  await waitFor(() => expect(calls.newCall).toHaveBeenCalledOnce());
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(1);
});

it("keeps the exact lease held when the provider state stays uncertain and offers an explicit end path", async () => {
  const server: Server = { intent: stale, leaseOnLead: "self", reconcile: () => Response.json({ intent: stale }) };
  const fetcher = serve(server);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByText("JB Towing fixture");
  const end = await screen.findByRole("button", { name: "End previous call" });
  expect(callButton().disabled).toBe(true);
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/hangup`)).toHaveLength(0);
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
  // The explicit action ends only the stored legs of this owned intent, then settles from proof.
  server.reconcile = () => { server.intent = settled; server.leaseOnLead = null; return Response.json({ intent: settled }); };
  fireEvent.click(end);
  await waitFor(() => expect(posts(fetcher, `/api/dialer/intents/${staleId}/hangup`)).toHaveLength(1));
  await waitFor(() => expect(callButton().disabled).toBe(false));
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
  expect(calls.newCall).not.toHaveBeenCalled();
});

it("does not reconcile, hang up or drop a recovered recipient-connected call", async () => {
  const server: Server = { intent: connected, leaseOnLead: "self", reconcile: () => Response.json({ intent: settled }) };
  const fetcher = serve(server);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByText("JB Towing fixture");
  await screen.findByText("Recipient connected");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(0);
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/hangup`)).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "End previous call" })).toBeNull();
  expect(callButton().disabled).toBe(true);
});

it("never reconciles or hangs up another owner's lease on this lead and refetches the lead at most once", async () => {
  const server: Server = { intent: null, leaseOnLead: "other", reconcile: () => Response.json({ intent: settled }) };
  const fetcher = serve(server);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/already in progress/);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(callButton().disabled).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => String(url) === "/api/dialer/leads/lead-owned").length).toBeLessThanOrEqual(2);
  expect(fetcher.mock.calls.some(([url, init]) => init?.method === "POST" && String(url).includes(otherId))).toBe(false);
  expect(fetcher.mock.calls.some(([url, init]) => init?.method === "POST" && /reconcile|hangup/.test(String(url)))).toBe(false);
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
});

it("treats a reconcile answer for an unrelated intent as uncertain and keeps the hold", async () => {
  const server: Server = { intent: stale, leaseOnLead: "self", reconcile: () => Response.json({ intent: { ...settled, id: otherId } }) };
  const fetcher = serve(server);
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByText("JB Towing fixture");
  await waitFor(() => expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(1));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(callButton().disabled).toBe(true);
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
  expect(calls.newCall).not.toHaveBeenCalled();
});

it("survives repeated refresh and a delayed reconcile without duplicate recovery or dialing", async () => {
  let release: () => void = () => {};
  const server: Server = {
    intent: stale, leaseOnLead: "self",
    reconcile: () => new Promise<Response>(resolve => { release = () => { server.intent = settled; server.leaseOnLead = null; resolve(Response.json({ intent: settled })); }; }),
  };
  const fetcher = serve(server);
  const first = render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await waitFor(() => expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(1));
  first.unmount();
  const second = render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await waitFor(() => expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(2));
  second.unmount();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await waitFor(() => expect(posts(fetcher, `/api/dialer/intents/${staleId}/reconcile`)).toHaveLength(3));
  await act(async () => { release(); });
  await waitFor(() => expect(callButton().disabled).toBe(false));
  expect(posts(fetcher, "/api/dialer/intents")).toHaveLength(0);
  expect(posts(fetcher, `/api/dialer/intents/${staleId}/hangup`)).toHaveLength(0);
  expect(calls.newCall).not.toHaveBeenCalled();
});
