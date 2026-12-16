// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { VoiceNoteButton } from "@/components/voice/voice-note-button";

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.stubGlobal("MediaRecorder", MockMediaRecorder as unknown as typeof MediaRecorder);
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
  });
});

describe("VoiceNoteButton", () => {
  it("toggles recording and fills drafts without auto-save", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        notes: "Hot lead",
        followUpNote: "Check in",
        followUpAt: "2025-12-28T10:00",
        summary: "Filled from voice: notes + follow-up Dec 28, 10:00 AM. Review, then save.",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onApply = vi.fn();
    const getSnapshot = vi.fn(() => ({ callNotes: "Existing", followUpNote: "", followUpDue: "" }));

    render(<VoiceNoteButton getSnapshot={getSnapshot} onApply={onApply} />);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak voice note/i })); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Stop voice note/i }).className).toMatch(/animate-pulse/));

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });

    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    const patch = onApply.mock.calls[0][0];
    expect(patch.notes).toMatch(/Existing/);
    expect(patch.notes).toMatch(/Hot lead/);
    expect(patch.followUpNote).toBe("Check in");
    expect(patch.followUpAt).toBe("2025-12-28T10:00");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/voice-notes");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(screen.getByText(/Filled from voice/i)).toBeTruthy();
  });

  it("undo restores snapshot", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ notes: "New bit", summary: "Filled from voice: notes." })));
    const onApply = vi.fn();
    render(<VoiceNoteButton getSnapshot={() => ({ callNotes: "Before" })} onApply={onApply} capabilities={{ callNotes: true, followUp: false }} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Stop voice note/i })).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });
    await waitFor(() => expect(screen.getByRole("button", { name: /Undo voice fill/i })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Undo voice fill/i }));
    expect(onApply).toHaveBeenLastCalledWith({ notes: "Before" });
  });

  it("shows permission denied message", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => { throw new Error("denied"); }) },
    });
    render(<VoiceNoteButton getSnapshot={() => ({})} onApply={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Speak/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/permission denied/i));
  });

  it("drops a stale voice response after leadId changes before fetch completes", async () => {
    let releaseLeadA!: (value: Response) => void;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === "/api/voice-notes" && init?.method === "POST") {
        const body = init.body as FormData;
        const postedLead = body.get("leadId");
        return new Promise<Response>(resolve => {
          if (postedLead === "lead-a") releaseLeadA = resolve;
          else resolve(Response.json({ notes: "Wrong lead", summary: "nope" }));
        });
      }
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);

    function Harness({ leadId }: { leadId: string }) {
      const [notes, setNotes] = useState("Notes A");
      useEffect(() => { setNotes(leadId === "lead-a" ? "Notes A" : "Notes B"); }, [leadId]);
      return (
        <>
          <p data-testid="notes">{notes}</p>
          <VoiceNoteButton
            leadId={leadId}
            getSnapshot={() => ({ callNotes: notes })}
            onApply={patch => { if (patch.notes !== undefined) setNotes(patch.notes); }}
          />
        </>
      );
    }

    const view = render(<Harness leadId="lead-a" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });

    view.rerender(<Harness leadId="lead-b" />);
    await waitFor(() => expect(screen.getByTestId("notes").textContent).toBe("Notes B"));

    await act(async () => {
      releaseLeadA(Response.json({ notes: "Stale for A", summary: "Should not apply" }));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByTestId("notes").textContent).toBe("Notes B");
    expect(screen.queryByText(/Should not apply/)).toBeNull();
  });

  it("appends using notes typed while the voice request is in flight", async () => {
    let release!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === "/api/voice-notes" && init?.method === "POST") {
        return new Promise<Response>(resolve => { release = resolve; });
      }
      return Response.json({});
    }));

    function Harness() {
      const [notes, setNotes] = useState("Before stop");
      return (
        <>
          <textarea aria-label="Call notes" value={notes} onChange={e => setNotes(e.target.value)} />
          <VoiceNoteButton getSnapshot={() => ({ callNotes: notes })} onApply={patch => { if (patch.notes !== undefined) setNotes(patch.notes); }} capabilities={{ callNotes: true, followUp: false }} />
        </>
      );
    }

    render(<Harness />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Speak/i })); });
    await waitFor(() => screen.getByRole("button", { name: /Stop voice note/i }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Stop voice note/i })); });
    fireEvent.change(screen.getByLabelText("Call notes"), { target: { value: "Before stop typed while pending" } });

    await act(async () => {
      release!(Response.json({ notes: "Voice bit", summary: "ok" }));
    });

    await waitFor(() => {
      const value = (screen.getByLabelText("Call notes") as HTMLTextAreaElement).value;
      expect(value).toMatch(/Before stop typed while pending/);
      expect(value).toMatch(/Voice bit/);
    });
  });
});