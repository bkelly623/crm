// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { ContactEmailEditor } from "@/components/dialer/contact-email-editor";
import { leadUpdateSchema } from "@/lib/leads/validation";

const m = vi.hoisted(() => ({ microphone: vi.fn(async () => undefined), createDevice: vi.fn(), schedule: vi.fn(() => 1), cancel: vi.fn() }));
vi.mock("@/components/dialer/voice-sdk-adapter", () => ({ browserDependencies: { ...m, fetch: (...args: Parameters<typeof fetch>) => fetch(...args), schedule: () => 1, cancel: () => undefined } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("accepts an email-only lead update and a blank clear", () => {
  expect(leadUpdateSchema.parse({ email: "ada@example.com" })).toEqual({ email: "ada@example.com" });
  expect(leadUpdateSchema.parse({ email: "" })).toEqual({ email: null });
  expect(leadUpdateSchema.parse({ email: null })).toEqual({ email: null });
  expect(leadUpdateSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
  const only = leadUpdateSchema.parse({ email: "ada@example.com" });
  expect(only).not.toHaveProperty("contactName");
  expect(only).not.toHaveProperty("notes");
});

it("shows a known email, saves only that field, and reads it back", async () => {
  const onDirty = vi.fn();
  const onSaved = vi.fn();
  const onSettled = vi.fn();
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ lead: { id: "lead-1", email: "ada@example.com", contactName: "Kept", notes: "Imported source" } }));
  vi.stubGlobal("fetch", fetcher);
  render(<ContactEmailEditor leadId="lead-1" email="known@example.com" onDirty={onDirty} onSaved={onSaved} onSettled={onSettled} />);
  expect(screen.getByText("Email: known@example.com")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit email" }));
  const input = screen.getByLabelText("Contact email input");
  expect(input.className).toContain("min-h-11");
  fireEvent.change(input, { target: { value: "ada@example.com" } });
  expect(onDirty).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  await screen.findByText("Email saved.");
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(patch?.[0]).toBe("/api/leads/lead-1");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ email: "ada@example.com" });
  expect(onSaved).toHaveBeenCalledWith("lead-1", "ada@example.com");
  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Email: ada@example.com")).toBeTruthy();
});

it("keeps the draft when the email is invalid, the save fails, or the readback is a different lead", async () => {
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") return Response.json({ error: "no" }, { status: 500 });
    return Response.json({ lead: { id: "other", email: "ada@example.com" } });
  });
  vi.stubGlobal("fetch", fetcher);
  const view = render(<ContactEmailEditor leadId="lead-1" email={null} onDirty={() => undefined} onSaved={() => undefined} onSettled={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Add email" }));
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "not-an-email" } });
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/valid email/);
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Contact email input")).toHaveProperty("value", "not-an-email");
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "ada@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/draft is kept/);
  expect(screen.getByLabelText("Contact email input")).toHaveProperty("value", "ada@example.com");
  fetcher.mockImplementation(async () => Response.json({ lead: { id: "other-lead", email: "ada@example.com" } }));
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  expect(await screen.findByText(/different lead/)).toBeTruthy();
  expect(screen.getByLabelText("Contact email input")).toHaveProperty("value", "ada@example.com");
  view.rerender(<ContactEmailEditor leadId="lead-2" email={null} onDirty={() => undefined} onSaved={() => undefined} onSettled={() => undefined} />);
  expect(screen.getByText("Email: No email yet")).toBeTruthy();
  expect(screen.queryByLabelText("Contact email input")).toBeNull();
});

it("clears a saved email without writing any other field", async () => {
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") return Response.json({ ok: true });
    return Response.json({ lead: { id: "lead-1", email: null, contactName: "Ada", notes: "source" } });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<ContactEmailEditor leadId="lead-1" email="ada@example.com" onDirty={() => undefined} onSaved={() => undefined} onSettled={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit email" }));
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "  " } });
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  await screen.findByText("Email cleared.");
  expect(JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toEqual({ email: null });
});

it("shows the queue email on the dialer and does not disconnect the live call", async () => {
  const sid = "PN" + "1".repeat(32);
  const call = { on: vi.fn(), disconnect: vi.fn(), mute: vi.fn(), sendDigits: vi.fn() };
  m.createDevice.mockResolvedValue({ on: vi.fn(), connect: vi.fn(async () => call), destroy: vi.fn(), updateToken: vi.fn() });
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
    if (url.includes("numbers")) return Response.json({ numbers: [{ sid, phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
    if (url.includes("next-lead")) return Response.json({ lead: { id: "lead-1", businessName: "Business 1", contactName: "Ada", email: "known@example.com", phone: "+12025550102", sdrStatus: "no_contact" }, pass: { id: "11111111-1111-4111-8111-111111111111", version: 1 } });
    if (url.includes("token")) return Response.json({ token: "fixture" });
    if (url === "/api/leads/lead-1" && !init?.method) return Response.json({ lead: { id: "lead-1", email: "next@example.com", contactName: "Ada" } });
    if (init?.method === "POST" && url === "/api/dialer/intents") return Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("AudioContext", class { destination = {}; resume() { return Promise.resolve(); } createOscillator() { return { frequency: { value: 0 }, connect() { return this; }, start() {}, stop() {} }; } createGain() { return { gain: { value: 0 }, connect() { return this; } }; } close() { return Promise.resolve(); } });
  render(<DialerPanel smartViews={[]} />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Load lists" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Load lists" }));
  await screen.findByRole("option", { name: "Selected list" });
  fireEvent.change(screen.getByLabelText("Named list"), { target: { value: "list-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Load numbers" }));
  await screen.findByRole("option", { name: /Office/ });
  fireEvent.change(screen.getByLabelText("Call from"), { target: { value: sid } });
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await screen.findByText("Email: known@example.com");
  fireEvent.click(screen.getByRole("button", { name: "Edit email" }));
  fireEvent.change(screen.getByLabelText("Contact email input"), { target: { value: "next@example.com" } });
  expect((screen.getByRole("button", { name: "Skip & next" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Save or cancel the email before skipping or leaving this lead.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save email" }));
  await screen.findByText("Email saved.");
  expect(call.disconnect).not.toHaveBeenCalled();
  expect(JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toEqual({ email: "next@example.com" });
});
