// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";

class FakeAudioContext {
  state = "running";
  destination = {};
  resume() { return Promise.resolve(); }
  createOscillator() { return { frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; }
  createGain() { return { gain: { value: 0 }, connect() { return this; } }; }
  close() { return Promise.resolve(); }
}
const m = vi.hoisted(() => ({ microphone: vi.fn(async () => undefined), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("saves a contact name during a live call without disconnecting, and shows a leave choice", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const sid = "PN" + "1".repeat(32);
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn(), mute: vi.fn(), sendDigits: vi.fn() };
  m.createDevice.mockResolvedValue({ on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: "lead-1", businessName: "Business 1", contactName: null, phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/leads/lead-1" && init?.method === "PATCH") return Response.json({ lead: { id: "lead-1", contactName: "Ada" } });
    if (url === "/api/leads/lead-1") return Response.json({ lead: { id: "lead-1", contactName: "Ada", notes: null } });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Load lists" }));
  await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Load numbers" }));
  await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(screen.getByText("Business 1")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Add name" }));
  fireEvent.change(screen.getByLabelText("Contact name input"), { target: { value: "Ada" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await screen.findByText("Name saved.");
  expect(call.disconnect).not.toHaveBeenCalled();
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ contactName: "Ada" });
  expect(fetcher.mock.calls.some(([url, init]) => url === "/api/leads/lead-1" && !init?.method)).toBe(true);
  expect(screen.getByText("Name: Ada")).toBeTruthy();
  const posted = fetcher.mock.calls.find(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(JSON.parse(String(posted?.[1]?.body)).passId).toBe("11111111-1111-4111-8111-111111111111");
  fireEvent.click(screen.getByRole("button", { name: "Notes & follow-up" }));
  await screen.findByText(/Automatic next lead is paused/i);
  fireEvent.change(screen.getByLabelText("Call notes"), { target: { value: "Draft" } });
  const link = document.createElement("a");
  link.href = "/dashboard/leads";
  document.body.append(link);
  fireEvent.click(link);
  expect(await screen.findByRole("dialog", { name: "Leave this page" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stay on call" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stay on call" }));
  expect(screen.queryByRole("dialog", { name: "Leave this page" })).toBeNull();
  expect(call.disconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Skip & next" }));
  expect(call.disconnect).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls.some(([url]) => String(url) === "/api/dialer/list-passes")).toBe(false);
});

it("skips an idle pass lead without dialing and disarms the leave guard before redirect", async () => {
  const sid = "PN" + "1".repeat(32);
  m.createDevice.mockRejectedValue(new Error("synthetic device"));
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }, { id: "list-2", name: "Second list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead") && !url.includes("pass=server")) return Response.json({ lead: { id: "review-lead", businessName: "Review Lead", contactName: null, phone: "+12025550109", sdrStatus: "no_contact" } });
    if (url.includes("next-lead")) return Response.json({ lead: { id: url.includes("list-2") ? "lead-2" : "lead-1", businessName: url.includes("list-2") ? "Business 2" : "Business 1", contactName: null, phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: url.includes("list-2") ? "22222222-2222-4222-8222-222222222222" : "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (init?.method === "POST" && url === "/api/dialer/list-passes") return Response.json({ skipped: true });
    if (url.startsWith("/api/leads/")) return Response.json({ lead: { id: url.split("/").pop(), contactName: null, notes: "" } });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  const assign = vi.fn();
  const location = window.location;
  Object.defineProperty(window, "location", { configurable: true, value: { ...location, assign } });
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Load lists" }));
  await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Load numbers" }));
  await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  fireEvent.click(screen.getByRole("button", { name: "Load Lead" }));
  await screen.findByText("Review Lead");
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(await screen.findByText("List progress is not loaded for this list.")).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => url === "/api/dialer/list-passes")).toBe(false);
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await screen.findByText("Business 2");
  const intent = fetcher.mock.calls.find(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(intent).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  await waitFor(() => expect(fetcher.mock.calls.some(([url, init]) => url === "/api/dialer/list-passes" && init?.method === "POST")).toBe(true));
  const posted = fetcher.mock.calls.find(([url]) => url === "/api/dialer/list-passes");
  expect(JSON.parse(String(posted?.[1]?.body)).action).toBe("skip");
  expect(fetcher.mock.calls.some(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Notes & follow-up" }));
  fireEvent.change(await screen.findByLabelText("Call notes"), { target: { value: "Draft" } });
  const link = document.createElement("a");
  link.href = "/dashboard/leads";
  document.body.append(link);
  fireEvent.click(link);
  expect(await screen.findByRole("button", { name: "Stay on this page" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
  expect(screen.queryByRole("dialog", { name: "Leave this page" })).toBeNull();
  fireEvent.click(link);
  fireEvent.click(await screen.findByRole("button", { name: "Discard drafts and leave" }));
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);
  expect(assign).toHaveBeenCalledWith("/dashboard/leads");
});

it("keeps a name draft when readback differs and restarts only after confirm", async () => {
  const sid = "PN" + "1".repeat(32);
  m.createDevice.mockResolvedValue({ on: vi.fn(), connect: vi.fn(async () => ({ on: vi.fn(), disconnect: vi.fn(), mute: vi.fn(), sendDigits: vi.fn() })), destroy: vi.fn(), updateToken: vi.fn() });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  let pass = 1;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/leads/lead-1" && init?.method === "PATCH") return Response.json({ lead: { id: "lead-1", contactName: "Ada" } });
    if (url === "/api/leads/lead-1") return Response.json({ lead: { id: "lead-1", contactName: "Someone else", notes: "" } });
    if (url.includes("next-lead")) return Response.json(pass === 1 ? { lead: null, exhausted: true, heldBack: false, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } } : { lead: { id: "lead-1", businessName: "Alpha", contactName: null, phone: "+12025550102", sdrStatus: "no_contact" }, exhausted: false, pass: { id: "22222222-2222-4222-8222-222222222222", version: 2 } });
    if (url === "/api/dialer/list-passes" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      if (body.confirm !== true) return Response.json({ error: "Restart list requires confirmation." }, { status: 409 });
      pass = 2;
      return Response.json({ pass: { id: "22222222-2222-4222-8222-222222222222", version: 2 }, restarted: true });
    }
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Load lists" }));
  await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Load numbers" }));
  await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await screen.findByRole("button", { name: "Restart list" });
  fireEvent.click(screen.getByRole("button", { name: "Restart list" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel restart" }));
  expect(fetcher.mock.calls.some(([url]) => url === "/api/dialer/list-passes")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Restart list" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm restart" }));
  await screen.findByText("Alpha");
  const restart = fetcher.mock.calls.find(([url]) => url === "/api/dialer/list-passes");
  expect(JSON.parse(String(restart?.[1]?.body)).confirm).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(fetcher.mock.calls.some(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toBe(true));
  const posted = fetcher.mock.calls.find(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(JSON.parse(String(posted?.[1]?.body))).toMatchObject({ leadId: "lead-1", passId: "22222222-2222-4222-8222-222222222222", passVersion: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Add name" }));
  fireEvent.change(screen.getByLabelText("Contact name input"), { target: { value: "Ada" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByText("The saved name did not match. Your draft is kept.")).toBeTruthy();
  expect(screen.getByDisplayValue("Ada")).toBeTruthy();
});
