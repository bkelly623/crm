// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PATCH as saveLead } from "@/app/api/leads/[id]/route";
import { POST as addTask } from "@/app/api/tasks/route";
import { LeadWorkspace } from "@/components/leads/lead-workspace";
import { LeadFollowUps } from "@/components/leads/lead-follow-ups";
import { useState } from "react";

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
    this.ondataavailable?.({ data: new Blob(["y"], { type: "audio/webm" }) });
    this.stopListener?.();
  }
  addEventListener(type: string, fn: () => void) {
    if (type === "stop") this.stopListener = fn;
  }
}

const m = vi.hoisted(() => ({ profile: vi.fn(), find: vi.fn(), update: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.find, update: m.update }, task: { create: m.create } } }));

const lead = {
  id: "lead-1",
  businessName: "Fixture business",
  contactName: "Pat",
  phone: null,
  email: null,
  website: null,
  revenue: null,
  location: null,
  industry: null,
  sicCode: null,
  market: null,
  type: null,
  sdrStatus: "no_contact",
  segment: "active" as const,
  notes: "Outscraper",
  callNotes: "Existing notes",
};

beforeEach(() => {
  vi.resetAllMocks();
  m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" });
  m.find.mockResolvedValue(lead);
  m.update.mockResolvedValue(lead);
  vi.stubGlobal("MediaRecorder", MockMediaRecorder as unknown as typeof MediaRecorder);
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const request = new Request(`http://localhost${url}`, init);
    if (url === "/api/voice-notes" && init.method === "POST") {
      return Response.json({
        notes: "Voice paragraph",
        followUpNote: "Call back",
        followUpAt: "2026-12-28T10:00",
        summary: "Filled from voice.",
      });
    }
    if (url === "/api/leads/lead-1") return saveLead(request, { params: Promise.resolve({ id: lead.id }) });
    if (url === "/api/tasks" && init.method === "POST") return addTask(request);
    throw new Error(`Unexpected fetch ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("LeadWorkspace voice parity", () => {
  it("uses one Speak control and fills call notes and follow-up drafts without saving", async () => {
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    expect(screen.getAllByRole("button", { name: /Speak voice note/i })).toHaveLength(1);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak voice note/i })); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Stop voice note/i })).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });

    await waitFor(() => expect(screen.getByLabelText("Call notes")).toHaveProperty("value", expect.stringMatching(/Existing notes/)));
    expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).value).toMatch(/Voice paragraph/);
    expect(screen.getByLabelText("Follow-up note")).toHaveProperty("value", "Call back");
    expect(screen.getByLabelText("Due date and time")).toHaveProperty("value", "2026-12-28T10:00");
    expect(m.update).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("undo restores call notes and follow-up drafts together", async () => {
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Manual task" } });
    fireEvent.change(screen.getByLabelText("Due date and time"), { target: { value: "2026-11-01T09:00" } });

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Undo voice fill/i }));

    fireEvent.click(screen.getByRole("button", { name: /Undo voice fill/i }));
    expect(screen.getByLabelText("Call notes")).toHaveProperty("value", "Existing notes");
    expect(screen.getByLabelText("Follow-up note")).toHaveProperty("value", "Manual task");
    expect(screen.getByLabelText("Due date and time")).toHaveProperty("value", "2026-11-01T09:00");
  });

  it("manual datetime overrides voice fill until next voice apply", async () => {
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });
    await waitFor(() => expect(screen.getByLabelText("Due date and time")).toHaveProperty("value", "2026-12-28T10:00"));
    fireEvent.change(screen.getByLabelText("Due date and time"), { target: { value: "2026-12-30T15:30" } });
    expect(screen.getByLabelText("Due date and time")).toHaveProperty("value", "2026-12-30T15:30");
  });

  it("omits follow-up due when API does not return followUpAt", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const request = new Request(`http://localhost${url}`, init);
      if (url === "/api/voice-notes" && init.method === "POST") return Response.json({ notes: "Only notes", summary: "Notes only." });
      if (url === "/api/leads/lead-1") return saveLead(request, { params: Promise.resolve({ id: lead.id }) });
      throw new Error(`Unexpected fetch ${url}`);
    });
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });
    await waitFor(() => expect((screen.getByLabelText("Call notes") as HTMLTextAreaElement).value).toMatch(/Only notes/));
    expect(screen.getByLabelText("Due date and time")).toHaveProperty("value", "");
  });

  it("does not apply a pending voice response from lead A after switching to lead B", async () => {
    const lead2 = { ...lead, id: "lead-2", callNotes: "Other lead notes" };
    let releaseA!: (value: Response) => void;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const request = new Request(`http://localhost${url}`, init);
      if (url === "/api/voice-notes" && init.method === "POST") {
        const body = init.body as FormData;
        if (body.get("leadId") === "lead-1") return new Promise<Response>(resolve => { releaseA = resolve; });
        return Response.json({ notes: "Wrong", followUpNote: "Nope", followUpAt: "2099-01-01T09:00" });
      }
      if (url === "/api/leads/lead-1" || url === "/api/leads/lead-2") {
        const id = url.endsWith("lead-2") ? "lead-2" : "lead-1";
        return saveLead(request, { params: Promise.resolve({ id }) });
      }
      if (url === "/api/tasks" && init.method === "POST") return addTask(request);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { rerender } = render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });

    rerender(<LeadWorkspace lead={lead2} initialTasks={[]} currentUserId="rep" />);
    expect(screen.getByLabelText("Call notes")).toHaveProperty("value", "Other lead notes");
    expect(screen.getByLabelText("Follow-up note")).toHaveProperty("value", "");

    await act(async () => {
      releaseA(Response.json({ notes: "Stale A", followUpNote: "Stale task", followUpAt: "2099-06-01T10:00", summary: "stale" }));
    });
    expect(screen.getByLabelText("Call notes")).toHaveProperty("value", "Other lead notes");
    expect(screen.getByLabelText("Follow-up note")).toHaveProperty("value", "");
  });

  it("disables workspace Speak while follow-up POST is pending", async () => {
    let releasePost!: () => void;
    m.create.mockImplementationOnce(() => new Promise(resolve => {
      releasePost = () => resolve({ id: "clxnewtask0000abcd123456789", userId: "rep", note: "Queued", dueAt: new Date("2026-10-10T13:00:00.000Z"), status: "open" });
    }));
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Queued" } });
    fireEvent.change(screen.getByLabelText("Due date and time"), { target: { value: "2026-10-10T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Add follow-up" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Adding…" })).toBeTruthy());
    expect(screen.getByRole("button", { name: /Speak voice note/i })).toHaveProperty("disabled", true);
    await act(async () => { releasePost(); });
    await waitFor(() => expect(screen.getByText("Follow-up created.")).toBeTruthy());
  });

  it("keeps a changed shared follow-up draft when a delayed POST completes", async () => {
    let releasePost!: () => void;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "/api/tasks" && init?.method === "POST") {
        await new Promise<void>(resolve => { releasePost = resolve; });
        return Response.json({ task: { id: "clxnewtask0000abcd123456789", userId: "rep", note: "Original", dueAt: "2026-10-10T13:00:00.000Z", status: "open" } });
      }
      throw new Error(url);
    });
    function Harness() {
      const [draft, setDraft] = useState({ note: "", due: "" });
      return (
        <>
          <button type="button" onClick={() => setDraft(d => ({ ...d, note: "Edited while pending" }))}>Simulate parent voice</button>
          <LeadFollowUps
            leadId="lead-1"
            initialTasks={[]}
            currentUserId="rep"
            sharedFollowUpDraft={draft}
            onSharedFollowUpChange={patch => setDraft(d => ({ ...d, ...patch }))}
            onSharedFollowUpClear={() => setDraft({ note: "", due: "" })}
          />
        </>
      );
    }
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Original" } });
    fireEvent.change(screen.getByLabelText("Due date and time"), { target: { value: "2026-10-10T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Add follow-up" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Adding…" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Simulate parent voice" }));
    await act(async () => { releasePost(); });
    await waitFor(() => expect(screen.getByText("Follow-up created.")).toBeTruthy());
    expect(screen.getByLabelText("Follow-up note")).toHaveProperty("value", "Edited while pending");
  });

  it("warns before unload when only the follow-up draft is dirty", () => {
    render(<LeadWorkspace lead={lead} initialTasks={[]} currentUserId="rep" />);
    fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Draft only" } });
    const exit = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(exit);
    expect(exit.defaultPrevented).toBe(true);
  });

  it("replaces open follow-ups when navigating to another lead", () => {
    const task = { id: "clx1234560000abcd123456789", userId: "rep", note: "Lead one task", dueAt: "2026-10-10T13:00:00.000Z", status: "open" as const };
    const { rerender } = render(<LeadWorkspace lead={lead} initialTasks={[task]} currentUserId="rep" />);
    expect(screen.getByText("Lead one task")).toBeTruthy();
    const lead2 = { ...lead, id: "lead-2", callNotes: "Other" };
    rerender(<LeadWorkspace lead={lead2} initialTasks={[]} currentUserId="rep" />);
    expect(screen.queryByText("Lead one task")).toBeNull();
    expect(screen.getByText(/No open follow-ups/)).toBeTruthy();
  });
});