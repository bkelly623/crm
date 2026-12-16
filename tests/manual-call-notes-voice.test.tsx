// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";

const rtc = vi.hoisted(() => ({ newCall: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: () => void) { if (event === "telnyx.ready") queueMicrotask(listener); }
    connect() {}
    disconnect() {}
    newCall() { return { on() {}, hangup() {}, muteAudio() {}, unmuteAudio() {} }; }
  },
}));

class MockMediaRecorder {
  static isTypeSupported = () => true;
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  private stopListener: (() => void) | null = null;
  constructor(_stream: MediaStream, _opts?: { mimeType?: string }) {}
  start() {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["x"], { type: "audio/webm" }) });
  }
  stop() {
    this.state = "inactive";
    this.stopListener?.();
  }
  addEventListener(type: string, fn: () => void) {
    if (type === "stop") this.stopListener = fn;
  }
}

const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: "Ada", phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101", friendlyName: "PA office" };

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("MediaRecorder", MockMediaRecorder as unknown as typeof MediaRecorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    if (url === "/api/voice-notes" && init?.method === "POST") return Response.json({ notes: "Spoken note", summary: "Filled from voice." });
    if (url === "/api/leads/lead-owned") return Response.json({ lead: { id: "lead-owned", callNotes: "Saved line" } });
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("compact ManualCallNotes editor exposes notes-only Speak and does not save until Save notes", async () => {
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  await waitFor(() => expect(within(panel).getByLabelText("Saved notes")).toBeTruthy());
  expect(within(panel).queryByRole("button", { name: /Speak voice note/i })).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Edit notes" }));
  const speak = within(panel).getByRole("button", { name: /Speak voice note/i });
  await act(async () => { fireEvent.click(speak); });
  await waitFor(() => within(panel).getByRole("button", { name: /Stop voice note/i }));
  await act(async () => { fireEvent.click(within(panel).getByRole("button", { name: /Stop voice note/i })); });
  await waitFor(() => expect((within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement).value).toMatch(/Spoken note/));
  const fetchMock = vi.mocked(globalThis.fetch);
  expect(fetchMock.mock.calls.some(([u, init]) => String(u) === "/api/leads/lead-owned" && init?.method === "PATCH")).toBe(false);
});

it("disables Speak while notes failed to load", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    if (url === "/api/leads/lead-owned") return Response.json({ error: "nope" }, { status: 500 });
    return Response.json({});
  }));
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  expect(await within(panel).findByText(/Could not load notes/)).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: /Speak/i })).toBeNull();
});