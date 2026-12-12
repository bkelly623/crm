// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const sid = "PN" + "1".repeat(32);
const passId = "11111111-1111-4111-8111-111111111111";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

async function setup() {
  m.schedule.mockImplementation((fn: () => void, delay: number) => setTimeout(fn, delay));
  m.cancel.mockImplementation((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  m.microphone.mockReset(); m.microphone.mockResolvedValue(undefined);
  let intent: unknown = null;
  let leadIndex = 0;
  const callNotes = new Map<string, string | null>();
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn((): void => events.get("disconnect")?.()), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  m.createDevice.mockReset(); m.createDevice.mockResolvedValue(device);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${++leadIndex}`, businessName: `Business ${leadIndex}`, phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: passId, version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    const lead = url.match(/^\/api\/leads\/([^/?]+)$/)?.[1];
    if (lead && init?.method === "PATCH") { const body = JSON.parse(String(init.body)); if ("callNotes" in body) callNotes.set(lead, body.callNotes); return Response.json({ success: true }); }
    if (lead) return Response.json({ lead: { id: lead, callNotes: callNotes.get(lead) ?? null } });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: `intent-${leadIndex}` }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect(button("Load lists").disabled).toBe(false));
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  const intents = () => fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)).leadId);
  const base = { leadId: "lead-1", recording: "do-not-record", expiresAt: "2026" };
  return {
    device, call, fetcher, callNotes, intents, emit: (event: string) => events.get(event)?.(),
    connected: () => { intent = { ...base, id: "intent-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null }; },
    terminal: () => { intent = { ...base, id: "intent-1", state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true, finishedAt: "2026-10-29T16:00:00Z" }; },
  };
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function startAndConnect(f: Fixture) {
  vi.useFakeTimers();
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.emit("media-active"); f.connected();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
}
async function openNotes(text: string) {
  click("Notes & follow-up");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Call notes"), { target: { value: text } });
}
async function settle(f: Fixture) {
  f.terminal();
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
}
async function saveNotes(f: Fixture, text: string) {
  await act(async () => { click("Save notes"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.callNotes.get("lead-1")).toBe(text);
  expect(screen.getByText(/Notes saved/)).toBeTruthy();
}
async function expectNoDialFor(f: Fixture, ms = 20000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.intents()).toEqual(["lead-1"]);
}
async function restartDialsNextOnce(f: Fixture) {
  expect(button("Start session").disabled).toBe(false);
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.queryByLabelText("Call notes")).toBeNull();
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(f.intents()).toEqual(["lead-1", "lead-2"]);
  expect(screen.getByText("Business 2")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(f.intents()).toEqual(["lead-1", "lead-2"]);
  expect(f.callNotes.get("lead-1")).toBe("Interested, call Tuesday");
}

it("End session during wrap-up with notes open: save never dials, Start dials the next lead once", async () => {
  const f = await setup();
  await startAndConnect(f);
  await openNotes("Interested, call Tuesday");
  await settle(f);
  await expectNoDialFor(f, 0);
  click("End session");
  await saveNotes(f, "Interested, call Tuesday");
  await expectNoDialFor(f);
  await restartDialsNextOnce(f);
});

it("End session during the active call with notes open: save never dials, Start dials the next lead once", async () => {
  const f = await setup();
  await startAndConnect(f);
  await openNotes("Interested, call Tuesday");
  click("End session");
  expect(f.call.disconnect).toHaveBeenCalledOnce();
  await settle(f);
  await saveNotes(f, "Interested, call Tuesday");
  await expectNoDialFor(f);
  await restartDialsNextOnce(f);
});

it("End session, save, then close notes: Start dials the next lead once", async () => {
  const f = await setup();
  await startAndConnect(f);
  await openNotes("Interested, call Tuesday");
  click("End session");
  await settle(f);
  await saveNotes(f, "Interested, call Tuesday");
  click("Close notes & follow-up");
  await expectNoDialFor(f);
  await restartDialsNextOnce(f);
});

it("an unsaved note draft after End session keeps Start held and never dispatches", async () => {
  const f = await setup();
  await startAndConnect(f);
  await openNotes("Interested, call Tuesday");
  click("End session");
  await settle(f);
  expect(button("Start session").disabled).toBe(true);
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).value).toBe("Interested, call Tuesday");
  await saveNotes(f, "Interested, call Tuesday");
  await restartDialsNextOnce(f);
});

it("Start stays unavailable while the ended call is unresolved and never dispatches", async () => {
  const f = await setup();
  await startAndConnect(f);
  await openNotes("Interested, call Tuesday");
  click("End session");
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  await saveNotes(f, "Interested, call Tuesday");
  expect(button("Start session").disabled).toBe(true);
  await act(async () => { click("Start session"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.intents()).toEqual(["lead-1"]);
});
