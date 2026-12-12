// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";

const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (fn: () => void, delay: number) => setTimeout(fn, delay), cancel: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer) } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const sid = "PN" + "1".repeat(32);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const base = { expiresAt: "2099", finishedAt: null, recording: "do-not-record" };

it("sequential panel: Record only on the connected lead, exact scoped start, and auto-next is unaffected", async () => {
  let intent: unknown = null;
  let leadIndex = 0;
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn(), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  m.microphone.mockResolvedValue(undefined); m.createDevice.mockResolvedValue(device);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${++leadIndex}`, businessName: `Business ${leadIndex}`, phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url.endsWith("/recordings")) return Response.json({ leadId: url.split("/")[3], recordings: [] });
    if (url.includes("/recording") && init?.method === "POST") return Response.json({ recording: { state: JSON.parse(String(init.body)).action === "start" ? "recording" : "stopped" } });
    if (url.includes("/recording")) return Response.json({ recording: { state: "none" } });
    if (init?.method === "PATCH") return Response.json({ success: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: `intent-${leadIndex}` }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<DialerPanel smartViews={[]} recording="on" />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  await act(async () => { click("Start session"); });
  await waitFor(() => expect(device.connect).toHaveBeenCalledTimes(1));
  const record = () => within(screen.getByRole("region", { name: "Call recording" })).getByRole("button", { name: "Record call" }) as HTMLButtonElement;
  await screen.findByText("Business 1");
  intent = { ...base, id: "intent-1", leadId: "lead-1", state: "ringing", parentStatus: "in-progress", childStatus: "ringing", locked: true, canStartNewIntent: false };
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(record().disabled).toBe(true);
  intent = { ...base, id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false };
  await waitFor(() => expect(record().disabled).toBe(false), { timeout: 6000 });
  expect(screen.getAllByRole("region", { name: "Call recording" })).toHaveLength(1);
  fireEvent.click(record());
  fireEvent.click(screen.getByRole("checkbox", { name: /recipient agreed to be recorded/ }));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  await screen.findByText("Recording both sides of this call.");
  const posts = () => fetcher.mock.calls.filter(([url, init]) => String(url).includes("/recording") && init?.method === "POST");
  expect(posts().map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([["/api/dialer/intents/intent-1/recording", { action: "start", leadId: "lead-1", consentAcknowledged: true }]]);
  intent = { ...base, id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true };
  await waitFor(() => expect(device.connect).toHaveBeenCalledTimes(2), { timeout: 20000 });
  await screen.findByText("Business 2");
  expect(record().disabled).toBe(true);
  expect(posts()).toHaveLength(1);
  expect(screen.queryByText(/Session paused/)).toBeNull();
}, 40000);
