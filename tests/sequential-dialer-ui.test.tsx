// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { adaptTelnyxClient } from "@/components/dialer/telnyx-sdk-adapter";
const m = vi.hoisted(() => ({ microphone: vi.fn(), createDevice: vi.fn(), schedule: vi.fn(), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: (...args: unknown[]) => m.schedule(...args), cancel: (...args: unknown[]) => m.cancel(...args) } }));
afterEach(() => { cleanup(); vi.useRealTimers(); });
const sid = "PN" + "1".repeat(32);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function setup(polling = false) {
  m.schedule.mockImplementation(polling ? (fn: () => void, delay: number) => setTimeout(fn, delay) : () => 1);
  m.cancel.mockImplementation(polling ? (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer) : () => undefined);
  m.microphone.mockClear();
  let intent: unknown = null;
  let leadIndex = 0;
  const events = new Map<string, () => void>();
  const call = { on: vi.fn((event: string, fn: () => void) => events.set(event, fn)), disconnect: vi.fn((): void | Promise<unknown> => events.get("disconnect")?.()), mute: vi.fn(), sendDigits: vi.fn() };
  const device = { on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() };
  m.microphone.mockResolvedValue(undefined); m.createDevice.mockResolvedValue(device);
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+1202" + "5550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: `lead-${++leadIndex}`, businessName: `Business ${leadIndex}`, phone: "+1202" + "5550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (init?.method === "PATCH") return Response.json({ success: true });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: `intent-${leadIndex}` }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent });
  });
  vi.stubGlobal("fetch", fetcher); render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  return { device, call, fetcher, emit: (event: string) => events.get(event)?.(), terminal: (overrides = {}) => { intent = { id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true, recording: "do-not-record", expiresAt: "2026", finishedAt: null, ...overrides }; } };
}
async function select() {
  click("Load lists"); await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  click("Load numbers"); await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
}
it("keeps a real-audio-capable sequential session active through three calls and End", async () => {
  class AudioContextFixture {
    destination = {};
    createOscillator() { return { frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { value: 0 }, connect() {} }; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  vi.stubGlobal("AudioContext", AudioContextFixture);
  try {
    const f = await setup(true); await select(); vi.useFakeTimers();
    await act(async () => { click("Start session"); });
    expect(f.device.connect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Session paused/)).toBeNull();
    expect((screen.getByRole("button", { name: "Pause" }) as HTMLButtonElement).disabled).toBe(false);
    click("Hang up");
    f.terminal({ parentStatus: "canceled" });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(f.device.connect).toHaveBeenCalledTimes(2);
    click("Hang up");
    f.terminal({ id: "intent-2", leadId: "lead-2", parentStatus: "canceled" });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });

    expect(f.device.connect).toHaveBeenCalledTimes(3);
    click("End session");
    f.terminal({ id: "intent-3", leadId: "lead-3", parentStatus: "canceled" });
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(f.device.connect).toHaveBeenCalledTimes(3);
  } finally { cleanup(); vi.unstubAllGlobals(); }
});

it("advances not_found, a deliberate hangup, and a remote completion without a manual wrap-up", async () => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.terminal({ childStatus: "failed", parentStatus: "completed" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  click("Hang up");
  f.terminal({ id: "intent-2", leadId: "lead-2", parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(f.device.connect).toHaveBeenCalledTimes(3);
  f.terminal({ id: "intent-3", leadId: "lead-3", parentStatus: "completed", childStatus: "completed" });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(f.device.connect).toHaveBeenCalledTimes(4);
  expect(screen.queryByText(/Session paused/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
});

it("a stale ringing read after a released no-answer cannot rewind the call or stall the next", async () => {
  vi.stubGlobal("AudioContext", class {
    state = "running";
    destination = {};
    addEventListener() {}
    removeEventListener() {}
    createOscillator() { return { frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; }
    createGain() { return { gain: { value: 0 }, connect() { return this; } }; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  });
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  const original = f.fetcher.getMockImplementation()!;
  const pendingGets: Array<(response: Response) => void> = [];
  let holdNext: ((response: Response) => void) | undefined;
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.includes("/api/dialer/intents/") && !init?.method) return new Promise(resolve => pendingGets.push(resolve));
    if (path.includes("next-lead")) return new Promise<Response>(resolve => { holdNext = resolve; });
    return original(url, init);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(pendingGets.length).toBeGreaterThanOrEqual(2);
  const terminal = () => Response.json({ intent: { id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "no-answer", finishedAt: "2026-10-15T16:34:38Z", locked: false, canStartNewIntent: true, recording: "do-not-record", expiresAt: "2026" } });
  const ringing = () => Response.json({ intent: { id: "intent-1", leadId: "lead-1", state: "ringing", parentStatus: "initiated", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" } });
  await act(async () => { pendingGets[0](terminal()); await Promise.resolve(); });
  await act(async () => { pendingGets[1](ringing()); await Promise.resolve(); });
  expect(screen.queryByText("Recipient ringing")).toBeNull();
  expect(screen.queryByText(/Session paused/)).toBeNull();
  const release = holdNext;
  await act(async () => { release?.(Response.json({ lead: { id: "lead-2", businessName: "After stale", phone: "+12025550109", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } })); await Promise.resolve(); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});

it.each(["Hang up", "Skip & next"])("%s after an answered call settles both legs and dials the next lead once", async control => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.emit("media-active");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  const original = f.fetcher.getMockImplementation()!;
  let holdNext: ((response: Response) => void) | undefined;
  let settledRead = false;
  const completed = { id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T16:32:01Z", locked: false, canStartNewIntent: true, recording: "do-not-record", expiresAt: "2026" };
  const stale = { id: "intent-1", leadId: "lead-1", state: "ringing", parentStatus: "in-progress", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2026" };
  f.fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.includes("next-lead")) return new Promise<Response>(resolve => { holdNext = resolve; });
    if (path.includes("/api/dialer/intents/") && !init?.method) {
      if (!settledRead) { settledRead = true; return Response.json({ intent: completed }); }
      return Response.json({ intent: { ...stale, state: "connected", childStatus: "in-progress" } });
    }
    if (path.includes("/reconcile")) return Response.json({ intent: stale });
    return original(url, init);
  });
  click(control);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(holdNext).toEqual(expect.any(Function));
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await act(async () => { click("Check server status"); });
  expect(screen.queryByText("Recipient ringing")).toBeNull();
  expect(screen.queryByText(/Session paused/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await act(async () => { holdNext?.(Response.json({ lead: { id: "lead-2", businessName: "Business 2", phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } })); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const posts = f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(posts.map(([, init]) => JSON.parse(String(init?.body)).leadId)).toEqual(["lead-1", "lead-2"]);
  expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(true);
});

it.each(["Save name", "Cancel name"])("a dirty name holds the answered Hang up, then %s dials the next lead once", async settleName => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.emit("media-active");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Recipient connected")).toBeTruthy();
  click("Add name");
  fireEvent.change(screen.getByLabelText("Contact name input"), { target: { value: "Ada" } });
  expect((screen.getByRole("button", { name: "Skip & next" }) as HTMLButtonElement).disabled).toBe(true);
  click("Hang up");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T16:33:54Z", locked: false, canStartNewIntent: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toBe("Save or cancel the name before the next lead.");
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.startsWith("/api/leads/") && !init?.method) return Response.json({ lead: { id: "lead-1", contactName: "Ada", notes: "" } });
    return original(url, init);
  });
  await act(async () => { click(settleName); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const posts = f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(posts.map(([, init]) => JSON.parse(String(init?.body)).leadId)).toEqual(["lead-1", "lead-2"]);
});

it("a dirty email holds the answered Hang up, then Save email dials the next lead once", async () => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.emit("media-active");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  click("Add email");
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "ada@example.com" } });
  expect((screen.getByRole("button", { name: "Skip & next" }) as HTMLButtonElement).disabled).toBe(true);
  click("Hang up");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T16:33:54Z", locked: false, canStartNewIntent: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toBe("Save or cancel the email before the next lead.");
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.startsWith("/api/leads/") && !init?.method) return Response.json({ lead: { id: "lead-1", email: "ada@example.com", contactName: null } });
    return original(url, init);
  });
  await act(async () => { click("Save email"); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const emailPatch = f.fetcher.mock.calls.find(([url, init]) => String(url).startsWith("/api/leads/") && init?.method === "PATCH");
  expect(JSON.parse(String(emailPatch?.[1]?.body))).toEqual({ email: "ada@example.com" });
});

it.each(["Pause", "End session"])("%s after a dirty email hold does not dial when the email is saved", async control => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.emit("media-active");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  click("Add email");
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "ada@example.com" } });
  click("Hang up");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T16:33:54Z", locked: false, canStartNewIntent: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByRole("alert").textContent).toBe("Save or cancel the email before the next lead.");
  click(control);
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.startsWith("/api/leads/") && !init?.method) return Response.json({ lead: { id: "lead-1", email: "ada@example.com" } });
    return original(url, init);
  });
  await act(async () => { click("Save email"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

it("an unchanged open name editor still lets an answered Hang up dial the next lead", async () => {
  const f = await setup(true);
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.emit("media-active");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  click("Add name");
  expect((screen.getByRole("button", { name: "Skip & next" }) as HTMLButtonElement).disabled).toBe(false);
  click("Hang up");
  f.terminal({ id: "intent-1", leadId: "lead-1", state: "terminal", parentStatus: "completed", childStatus: "completed", finishedAt: "2026-10-15T16:33:54Z", locked: false, canStartNewIntent: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
});

it("explains immediate progression without a countdown or promised wrap-up pause", async () => {
  await setup();
  expect(screen.getByText(/no added inter-call delay/i)).toBeTruthy();
  expect(screen.queryByText(/countdown|5-second pause|This delay provides/)).toBeNull();
});
it("requires explicit list and number; Pause before settlement prevents progression without hanging up", async () => {
  const f = await setup();
  expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(true);
  await select(); click("Start session");
  await waitFor(() => expect(f.device.connect).toHaveBeenCalledTimes(1));
  for (const name of ["Pause", "End session", "Hang up"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Disposition"), { target: { value: "follow_up_needed" } });
  click("Pause");
  vi.useFakeTimers(); f.terminal();
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.call.disconnect).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Complete wrap-up" })).toBeTruthy();
});

it("import notes stay out of the editor, and closing saved call notes continues the settled list", async () => {
  const f = await setup(); await select(); click("Start session");
  await waitFor(() => expect(f.device.connect).toHaveBeenCalledTimes(1));
  const original = f.fetcher.getMockImplementation()!;
  let userNotes: string | null = null;
  f.fetcher.mockImplementation((url, init) => {
    if (url === "/api/leads/lead-1" && init?.method === "PATCH") { userNotes = JSON.parse(String(init.body)).callNotes; return Promise.resolve(Response.json({ ok: true })); }
    if (url === "/api/leads/lead-1") return Promise.resolve(Response.json({ lead: { id: "lead-1", notes: "Outscraper provenance", callNotes: userNotes } }));
    return original(url, init);
  });
  click("Notes & follow-up");
  await waitFor(() => expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).disabled).toBe(false));
  expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryByText("Outscraper provenance")).toBeNull();
  expect((screen.getByRole("button", { name: "Hang up current call" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Call notes"), { target: { value: "Spoke today" } });
  expect(f.call.disconnect).not.toHaveBeenCalled();
  vi.useFakeTimers(); f.terminal();
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await act(async () => { click("Save notes"); });
  const write = f.fetcher.mock.calls.find(([url, init]) => url === "/api/leads/lead-1" && init?.method === "PATCH");
  expect(JSON.parse(String(write?.[1]?.body))).toEqual({ callNotes: "Spoke today" });
  click("Close notes & follow-up");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
});

it.each(["Pause", "End session"])("open call notes hold the next lead, and %s prevents close from dialing", async control => {
  const f = await setup(); await select(); click("Start session");
  await waitFor(() => expect(f.device.connect).toHaveBeenCalledTimes(1));
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((url, init) => url === "/api/leads/lead-1" ? Promise.resolve(Response.json({ lead: { id: "lead-1", notes: "Outscraper provenance", callNotes: null } })) : original(url, init));
  click("Notes & follow-up");
  expect(f.call.disconnect).not.toHaveBeenCalled();
  f.terminal(); await act(async () => { click("Check server status"); });
  await waitFor(() => expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).disabled).toBe(false));
  expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Task draft during call" } });
  for (const label of ["Named list", "Call from", "SmartView"]) expect((screen.getByLabelText(label) as HTMLSelectElement).disabled).toBe(true);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  click(control);
  click("Discard follow-up draft"); click("Close notes & follow-up");
  vi.useFakeTimers(); await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});

async function started() {
  const f = await setup(); await select(); click("Start session");
  await waitFor(() => expect(f.device.connect).toHaveBeenCalledTimes(1));
  vi.useFakeTimers();
  return f;
}
function holdNextQueue(f: Awaited<ReturnType<typeof setup>>) {
  let release!: () => void;
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((url, init) => String(url).includes("next-lead") ? new Promise(r => {
    release = () => r(Response.json({ lead: { id: "late", businessName: "Late business", phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } }));
  }) : original(url, init));
  return () => release();
}
async function settled(f: Awaited<ReturnType<typeof setup>>) {
  f.terminal(); await act(async () => { click("Check server status"); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
}
it("Hang up within a session waits for authoritative settlement then calls next without manual steps", async () => {
  const f = await started();
  click("Hang up");
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await settled(f);

  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(m.microphone).toHaveBeenCalled();
});
it("active session hides manual steps and End session tears down audio without releasing the hold or continuing", async () => {
  const f = await started();
  for (const name of ["Prepare browser calling", "Call", "Save & Next"]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
  click("End session");
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(true);
  f.terminal(); await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
  expect(screen.getByRole("button", { name: "Complete wrap-up" })).toBeTruthy();
});
it.each(["prepare", "queue", "connect"])("End session during pending %s ignores late completion", async stage => {
  const f = await setup(); await select();
  let release!: () => void;
  if (stage === "prepare") m.microphone.mockImplementationOnce(() => new Promise<void>(r => { release = r; }));
  if (stage === "connect") f.device.connect.mockImplementationOnce(() => new Promise(r => { release = () => r(f.call); }));
  if (stage === "queue") {
    const original = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementation((url, init) => String(url).includes("next-lead") ? new Promise(r => { release = () => r(Response.json({ lead: { id: "late", businessName: "Late", phone: "+12025550102", sdrStatus: "no_contact" } })); }) : original(url, init));
  }
  await act(async () => { click("Start session"); });
  expect(release).toBeTypeOf("function");
  click("End session");
  vi.useFakeTimers();
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(stage === "connect" ? 1 : 0);
  expect(f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toHaveLength(stage === "connect" ? 1 : 0);
  if (stage === "connect") { expect(f.call.disconnect).toHaveBeenCalledOnce(); expect(f.device.destroy).toHaveBeenCalledOnce(); }
});
it("End session during queue work cancels progression immediately", async () => {
  const f = await started();
  const release = holdNextQueue(f);
  await settled(f);
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
  click("End session");
  expect(f.call.disconnect).toHaveBeenCalledOnce();
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it.each(["cancel", "reject", "error"])("Hang up does not excuse SDK %s or rearm after recovery", async event => {
  const f = await started();
  f.call.disconnect.mockImplementationOnce(() => f.emit(event));
  click("Hang up");
  f.terminal(); await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it("Hang up on an unanswered call advances when the parent is canceled and the child is settled", async () => {
  const f = await started();
  click("Hang up");
  expect(f.call.disconnect).toHaveBeenCalledTimes(1);
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
  expect(screen.queryByText(/Call failed or was canceled/)).toBeNull();
  expect(screen.getByText("Business 2")).toBeTruthy();
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});
it("automatic polling advances after Hang up when the parent is canceled and the child is settled", async () => {
  const f = await setup(true); await select(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  click("Hang up");
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
  expect(screen.queryByText(/Call failed or was canceled/)).toBeNull();
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});
it("a canceled parent without Hang up does not advance", async () => {
  const f = await started();
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Call failed or was canceled/)).toBeTruthy();
});
it("a canceled parent before release does not poison Hang up, then advances once the child is settled and released", async () => {
  const f = await started();
  click("Hang up");
  f.terminal({ parentStatus: "canceled", childStatus: "in-progress", state: "ringing", locked: true, canStartNewIntent: false });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Call failed or was canceled/)).toBeNull();
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(0); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
  expect(f.device.connect).toHaveBeenCalledTimes(2);
});
it("does not dial next when Hang up rejects after the server already shows a canceled parent", async () => {
  const f = await started();
  let reject!: (reason?: unknown) => void;
  f.call.disconnect.mockImplementationOnce(() => new Promise((_resolve, rejectHangup) => { reject = rejectHangup; }));
  click("Hang up");
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(0); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await act(async () => { reject(new Error("bye failed")); await Promise.resolve(); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Hang up did not finish/)).toBeTruthy();
});
it("does not advance or stay pending when Hang up never finishes", async () => {
  const f = await setup(true); await select(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.call.disconnect.mockImplementationOnce(() => new Promise(() => {}));
  click("Hang up");
  f.terminal({ parentStatus: "canceled", childStatus: "completed" });
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Hang up did not finish/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Hang up did not finish/)).toBeTruthy();
});
it.each([{ childStatus: "canceled" }, { parentStatus: "failed" }, { state: "canceled" }, { childStatus: null }, { parentStatus: null }, { childStatus: "in-progress" }, { locked: true, canStartNewIntent: false }])("Hang up cannot advance on unsafe/incomplete server evidence %j", async overrides => {
  const f = await started(); click("Hang up");
  f.terminal(overrides); await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(10000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it.each(["failed", "busy", "no-answer"])("recipient %s waits for both legs and release then automatically calls a distinct lead", async childStatus => {
  const f = await setup(true); await select(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  f.terminal({ childStatus, parentStatus: "in-progress", locked: true, canStartNewIntent: false, state: "dialing" });
  await act(async () => { f.emit("disconnect"); await vi.advanceTimersByTimeAsync(1000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.terminal({ childStatus });
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const posts = f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(posts.map(([, init]) => JSON.parse(String(init?.body)).leadId)).toEqual(["lead-1", "lead-2"]);
  expect(screen.queryByRole("button", { name: "Complete wrap-up" })).toBeNull();
});
it.each([{ parentStatus: null }, { parentStatus: "in-progress" }, { locked: true }, { canStartNewIntent: false }, { id: "wrong-intent" }])("failed recipient remains held on incomplete/ambiguous evidence %j", async overrides => {
  const f = await started(); f.terminal({ childStatus: "failed", ...overrides });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it.each(["error", "cancel", "reject"])("recipient failure cannot rearm after SDK %s", async event => {
  const f = await started();
  await act(async () => { f.emit(event); });
  f.terminal({ childStatus: "failed" });
  await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it.each(["provider", "device"])("explicit Start after %s failure and manual settlement selects next, never retries failed lead", async failure => {
  const f = await started();
  if (failure === "device") await act(async () => { f.emit("error"); });
  f.terminal(failure === "provider" ? { parentStatus: "failed", childStatus: "failed" } : { childStatus: "failed" });
  await act(async () => { click("Check server status"); });
  click("Complete wrap-up");
  expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const posts = f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST");
  expect(posts.map(([, init]) => JSON.parse(String(init?.body)).leadId)).toEqual(["lead-1", "lead-2"]);
});
it("throwing local disconnect stops continuation even after successful reconciliation", async () => {
  const f = await started(); f.call.disconnect.mockImplementationOnce(() => { throw new Error("SDK teardown failed"); });
  click("Hang up");
  f.terminal(); await act(async () => { click("Check server status"); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});
it("automatic polling completes Start → Hang up → next → End with one microphone preparation", async () => {
  const f = await setup(true); await select(); vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  f.terminal({ state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false });
  click("Hang up");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByText(/Next call in/)).toBeNull();
  f.terminal();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.queryByText(/Next call in/)).toBeNull();

  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(m.microphone).toHaveBeenCalledTimes(1);
  expect(f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toHaveLength(2);
  click("End session");
  f.terminal({ id: "intent-2", leadId: "lead-2" });
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Next call in/)).toBeNull();
});
it("saves edited disposition before requesting and dialing the next excluded lead", async () => {
  const f = await started();
  fireEvent.change(screen.getByLabelText("Disposition"), { target: { value: "follow_up_needed" } });
  await settled(f);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const writes = f.fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH");
  expect(writes).toHaveLength(1); expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ sdrStatus: "follow_up_needed" });
  const paths = f.fetcher.mock.calls.map(([url]) => String(url));
  const nextIndexes = paths.map((url, index) => url.includes("next-lead") ? index : -1).filter(index => index >= 0);
  const nextIndex = nextIndexes[1];
  expect(nextIndex).toBeGreaterThan(paths.indexOf("/api/leads/lead-1"));
  expect(paths[nextIndex]).toContain("listId=list-1");
  expect(paths[nextIndex]).toContain("pass=server");
  expect(paths[nextIndex]).not.toContain("exclude=");
});
it.each(["Hang up", "Skip & next"])("%s after Voicemail stores the prior lead and continues the session", async control => {
  const f = await started();
  const disposition = screen.getByLabelText("Disposition") as HTMLSelectElement;
  expect([...disposition.options].map(option => option.value)).toContain("voicemail");
  fireEvent.change(disposition, { target: { value: "voicemail" } });
  expect(f.call.disconnect).not.toHaveBeenCalled();
  click(control);
  await settled(f);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  const writes = f.fetcher.mock.calls.filter(([url, init]) => init?.method === "PATCH" && String(url).includes("/api/leads/lead-1"));
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ sdrStatus: "voicemail" });
  expect(screen.getByText("Business 2")).toBeTruthy();
  expect((screen.getByLabelText("Disposition") as HTMLSelectElement).value).toBe("no_contact");
});
it("waits for edited disposition save and queue readiness, then dials immediately without duplicate advancement", async () => {
  const f = await started();
  fireEvent.change(screen.getByLabelText("Disposition"), { target: { value: "follow_up_needed" } });
  let save!: (r: Response) => void;
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((url, init) => init?.method === "PATCH" ? new Promise(r => { save = r; }) : original(url, init));
  const releaseQueue = holdNextQueue(f);
  const now = Date.now();
  await settled(f);
  expect(screen.getByText(/Call settled — saving any edits and loading the next lead/)).toBeTruthy();
  await act(async () => { click("Check server status"); });
  expect(f.fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes("next-lead"))).toHaveLength(1);
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  await act(async () => { save(Response.json({ success: true })); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes("next-lead"))).toHaveLength(2);
  await act(async () => { click("Check server status"); releaseQueue(); });
  expect(Date.now()).toBe(now);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(f.fetcher.mock.calls.filter(([url, init]) => url === "/api/dialer/intents" && init?.method === "POST")).toHaveLength(2);
  expect(f.fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes("next-lead"))).toHaveLength(2);
});
it("unchanged disposition does not invent or save a call outcome", async () => {
  const f = await started(); await settled(f);
  expect(f.device.connect).toHaveBeenCalledTimes(2);
  expect(f.fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(0);
});
it.each(["save", "queue"])("%s error stops auto-next and retains the draft without retry", async stage => {
  const f = await started();
  fireEvent.change(screen.getByLabelText("Disposition"), { target: { value: "follow_up_needed" } });
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, init) => (stage === "save" ? init?.method === "PATCH" : String(url).includes("next-lead")) ? Response.json({}, { status: 500 }) : original(url, init));
  await settled(f);
  await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
  expect((screen.getByLabelText("Disposition") as HTMLSelectElement).value).toBe("follow_up_needed");
  expect(f.fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
});
it.each(["offline", "pagehide", "hidden", "unmount"])("%s cancels queue work and never resumes when visible/online", async event => {
  const f = await started(); const release = holdNextQueue(f); await settled(f);
  if (event === "unmount") cleanup();
  else if (event === "hidden") { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); fireEvent(document, new Event("visibilitychange")); }
  else fireEvent(window, new Event(event));
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  fireEvent(document, new Event("visibilitychange")); fireEvent(window, new Event("online"));
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(60000); });
  expect(f.device.connect).toHaveBeenCalledTimes(1);
});
it("Pause during disposition save allows the write to settle but never fetches or calls another lead", async () => {
  const f = await started();
  fireEvent.change(screen.getByLabelText("Disposition"), { target: { value: "follow_up_needed" } });
  let resolve!: (r: Response) => void;
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation((url, init) => init?.method === "PATCH" ? new Promise(r => { resolve = r; }) : original(url, init));
  await settled(f);
  click("Pause");
  await act(async () => { resolve(Response.json({ success: true })); await vi.advanceTimersByTimeAsync(20000); });
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).includes("next-lead"))).toHaveLength(1);
  expect(f.device.connect).toHaveBeenCalledTimes(1); expect(f.call.disconnect).not.toHaveBeenCalled();
});
it("Start session refuses a hidden or offline page even before an interruption event", async () => {
  const f = await setup(); await select();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(async () => { click("Start session"); });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  expect(f.device.connect).not.toHaveBeenCalled();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  await act(async () => { click("Start session"); });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  expect(f.device.connect).not.toHaveBeenCalled();
});
const ownedIntent = "11111111-1111-4111-8111-111111111111";
const nextIntent = "22222222-2222-4222-8222-222222222222";
function useSdkIntentIds(fetcher: { getMockImplementation: () => ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined; mockImplementation: (fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => void }) {
  const original = fetcher.getMockImplementation();
  let issued = 0;
  fetcher.mockImplementation(async (input, init) => {
    if (init?.method === "POST" && String(input) === "/api/dialer/intents") {
      const id = issued++ === 0 ? ownedIntent : nextIntent;
      return Response.json({ intent: { id }, callingAvailable: true, recording: "do-not-record" });
    }
    return original ? original(input, init) : Response.json({ intent: null });
  });
}
it.each(["Hang up", "Skip & next"])("%s after a voicemail longer than two minutes settles once and dials the next lead", async control => {
  class AudioContextFixture {
    state = "running";
    destination = {};
    currentTime = 0;
    createOscillator() { return { frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { value: 0 }, connect() {} }; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  const hangup = vi.fn(async () => undefined);
  const sdkCall = { direction: "outbound", state: "new", hangup, muteAudio() {}, unmuteAudio() {}, dtmf() {} };
  const sdk = {
    connect() {}, disconnect() {}, removeAllListeners() {},
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    newCall: vi.fn(() => sdkCall),
  };
  vi.stubGlobal("AudioContext", AudioContextFixture);
  try {
    const f = await setup(true);
    useSdkIntentIds(f.fetcher);
    m.createDevice.mockResolvedValue(adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com"));
    await select();
    vi.useFakeTimers();
    await act(async () => { click("Start session"); });
    sdkCall.state = "active";
    handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call: sdkCall }));
    f.terminal({ id: ownedIntent, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
    for (let second = 0; second < 130; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByText(/Automatic status checks paused/)).toBeNull();
    expect(screen.queryByText(/Session paused/)).toBeNull();
    expect(sdk.newCall).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Start session" }) as HTMLButtonElement).disabled).toBe(true);
    click(control);
    expect(hangup).toHaveBeenCalled();
    expect(f.fetcher.mock.calls.some(([url, init]) => String(url).endsWith("/hangup") && init?.method === "POST" && init.body == null)).toBe(true);
    expect(sdk.newCall).toHaveBeenCalledTimes(1);
    f.terminal({ id: ownedIntent, state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true, finishedAt: "2026-10-15T17:13:00.000Z" });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(sdk.newCall).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(sdk.newCall).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Complete wrap-up/)).toBeNull();
  } finally { cleanup(); vi.unstubAllGlobals(); }
});
it("a hung SDK hangup after a long voicemail still requests the server end and does not dial next before proof", async () => {
  const handlers = new Map<string, Array<(value?: unknown) => void>>();
  let releaseHangup: (() => void) | undefined;
  const hangup = vi.fn(() => new Promise<void>(resolve => { releaseHangup = resolve; }));
  const sdkCall = { direction: "outbound", state: "active", hangup, muteAudio() {}, unmuteAudio() {}, dtmf() {} };
  const sdk = {
    connect() {}, disconnect() {}, removeAllListeners() {},
    on(event: string, listener: (value?: unknown) => void) { handlers.set(event, [...(handlers.get(event) ?? []), listener]); },
    newCall: vi.fn(() => sdkCall),
  };
  const f = await setup(true);
  useSdkIntentIds(f.fetcher);
  m.createDevice.mockResolvedValue(adaptTelnyxClient(sdk, "sip:crm-park@sip.telnyx.com"));
  await select();
  vi.useFakeTimers();
  await act(async () => { click("Start session"); });
  handlers.get("telnyx.notification")?.forEach(listener => listener({ type: "callUpdate", call: sdkCall }));
  f.terminal({ id: ownedIntent, state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, finishedAt: null });
  for (let second = 0; second < 130; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByText(/Session paused/)).toBeNull();
  click("Hang up");
  expect(f.fetcher.mock.calls.some(([url, init]) => String(url).endsWith("/hangup") && init?.method === "POST")).toBe(true);
  f.terminal({ id: ownedIntent, state: "terminal", parentStatus: "completed", childStatus: "completed", locked: false, canStartNewIntent: true, finishedAt: "2026-10-15T17:13:00.000Z" });
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  expect(sdk.newCall).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByText(/Hang up did not finish in this browser/)).toBeTruthy();
  expect(sdk.newCall).toHaveBeenCalledTimes(1);
  releaseHangup?.();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(sdk.newCall).toHaveBeenCalledTimes(1);
});
it("a hung queue times out, stops, and ignores a late lead", async () => {
  const f = await started();
  const resolve = holdNextQueue(f);
  await settled(f);
  await act(async () => { await vi.advanceTimersByTimeAsync(18000); });
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
  await act(async () => { resolve(); });
  expect(f.device.connect).toHaveBeenCalledTimes(1); expect(screen.queryByText("Late business")).toBeNull();
});
