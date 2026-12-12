// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    const fetchMock = vi.fn(async () =>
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
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ notes: "New bit", summary: "Filled from voice: notes." })));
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
});