"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { appendVoiceCallNotes } from "@/lib/voice/follow-up-datetime";

export type VoiceNoteResult = {
  notes?: string;
  followUpNote?: string;
  followUpAt?: string;
};

export type VoiceFieldSnapshot = {
  callNotes?: string;
  followUpNote?: string;
  followUpDue?: string;
};

export type VoiceNoteCapabilities = {
  callNotes?: boolean;
  followUp?: boolean;
};

const MAX_MS = 3 * 60 * 1000;

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  return candidates.find(t => MediaRecorder.isTypeSupported(t));
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function localNowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const baseBtn =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-white px-4 py-2 text-base font-medium focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";

export function VoiceNoteButton({
  onApply,
  getSnapshot,
  capabilities = { callNotes: true, followUp: true },
  leadId,
  businessName,
  disabled,
  className = "",
  controlClassName = baseBtn,
}: {
  onApply: (patch: VoiceNoteResult) => void;
  getSnapshot: () => VoiceFieldSnapshot;
  capabilities?: VoiceNoteCapabilities;
  leadId?: string;
  businessName?: string;
  disabled?: boolean;
  className?: string;
  controlClassName?: string;
}) {
  const [phase, setPhase] = useState<"idle" | "recording" | "working">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [undoSnapshot, setUndoSnapshot] = useState<VoiceFieldSnapshot | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);
  const generationRef = useRef(0);
  const voiceFetchRef = useRef<AbortController | null>(null);
  const leadIdRef = useRef(leadId);
  const onApplyRef = useRef(onApply);
  const getSnapshotRef = useRef(getSnapshot);
  const capabilitiesRef = useRef(capabilities);
  onApplyRef.current = onApply;
  getSnapshotRef.current = getSnapshot;
  capabilitiesRef.current = capabilities;
  leadIdRef.current = leadId;

  const cleanupStream = useCallback(() => {
    recorderRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      generationRef.current += 1;
      voiceFetchRef.current?.abort();
      voiceFetchRef.current = null;
      cleanupStream();
    };
  }, [cleanupStream]);

  useEffect(() => {
    generationRef.current += 1;
    voiceFetchRef.current?.abort();
    voiceFetchRef.current = null;
  }, [leadId]);

  const finishRecording = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    setPhase("working");
    setError("");
    await new Promise<void>(resolve => {
      recorder.addEventListener("stop", () => resolve(), { once: true });
      recorder.stop();
    });
    cleanupStream();
    const mime = recorder.mimeType || pickRecorderMime() || "audio/webm";
    const blob = new Blob(chunksRef.current, { type: mime });
    chunksRef.current = [];

    const body = new FormData();
    body.append("audio", blob, mime.includes("mp4") ? "note.m4a" : "note.webm");
    body.append("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
    body.append("nowLocal", localNowIso());
    const sessionLeadId = leadId;
    const requestGeneration = generationRef.current;
  const boundBusinessName = businessName;
    if (sessionLeadId) body.append("leadId", sessionLeadId);
    if (boundBusinessName) body.append("businessName", boundBusinessName);

    const abort = new AbortController();
    voiceFetchRef.current?.abort();
    voiceFetchRef.current = abort;

    try {
      const response = await fetch("/api/voice-notes", { method: "POST", body, signal: abort.signal });
      const data = (await response.json()) as VoiceNoteResult & { summary?: string; warning?: string; error?: string };
      if (!response.ok) throw new Error(data.error || "Voice request failed");

      if (
        !aliveRef.current ||
        abort.signal.aborted ||
        requestGeneration !== generationRef.current ||
        sessionLeadId !== leadIdRef.current
      ) {
        return;
      }

      const caps = capabilitiesRef.current;
      const snap = getSnapshotRef.current();
      setUndoSnapshot(snap);

      const patch: VoiceNoteResult = {};
      if (caps.callNotes && data.notes) {
        patch.notes = appendVoiceCallNotes(snap.callNotes ?? "", data.notes);
      }
      if (caps.followUp) {
        if (data.followUpNote) patch.followUpNote = data.followUpNote;
        if (data.followUpAt) patch.followUpAt = data.followUpAt;
      } else if (caps.callNotes === false && data.notes) {
        patch.followUpNote = data.notes;
      }

      onApplyRef.current(patch);
      const line = [data.summary, data.warning].filter(Boolean).join(" ");
      setSummary(line || "Filled from voice. Review, then save.");
    } catch (e) {
      if (abort.signal.aborted || requestGeneration !== generationRef.current) return;
      setError(e instanceof Error ? e.message : "Could not process voice note.");
    } finally {
      if (voiceFetchRef.current === abort) voiceFetchRef.current = null;
      if (aliveRef.current && requestGeneration === generationRef.current) {
        setPhase("idle");
        setElapsed(0);
      }
    }
  }, [businessName, cleanupStream, leadId]);

  const startRecording = useCallback(async () => {
    setError("");
    setSummary("");
    setUndoSnapshot(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Microphone is not available in this browser. You can still type your notes.");
      return;
    }
    const mime = pickRecorderMime();
    if (!mime) {
      setError("Voice recording is not supported here. You can still type your notes.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      recorder.ondataavailable = e => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorderRef.current = recorder;
      recorder.start(250);
      startedAtRef.current = Date.now();
      setPhase("recording");
      setElapsed(0);
      tickRef.current = setInterval(() => setElapsed(Date.now() - startedAtRef.current), 200);
      stopTimerRef.current = setTimeout(() => void finishRecording(), MAX_MS);
    } catch {
      cleanupStream();
      setError("Microphone permission denied. Allow the mic in browser settings, or type your notes.");
    }
  }, [cleanupStream, finishRecording]);

  const toggle = () => {
    if (disabled || phase === "working") return;
    if (phase === "recording") void finishRecording();
    else void startRecording();
  };

  const undo = () => {
    if (!undoSnapshot) return;
    const caps = capabilitiesRef.current;
    const patch: VoiceNoteResult = {};
    if (caps.callNotes) patch.notes = undoSnapshot.callNotes ?? "";
    if (caps.followUp) {
      patch.followUpNote = undoSnapshot.followUpNote ?? "";
      patch.followUpAt = undoSnapshot.followUpDue ?? "";
    }
    onApplyRef.current(patch);
    setUndoSnapshot(null);
    setSummary("");
  };

  const recording = phase === "recording";
  const label = phase === "working" ? "Working…" : recording ? "Stop" : "Speak";

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`${controlClassName} ${recording ? "animate-pulse border-red-600 bg-red-50 text-red-800" : ""}`}
          aria-pressed={recording}
          aria-label={recording ? "Stop voice note" : "Speak voice note"}
          disabled={disabled || phase === "working"}
          onClick={toggle}
        >
          {label}
          {recording ? ` · ${formatElapsed(elapsed)}` : ""}
        </button>
        {undoSnapshot && (
          <button type="button" className={controlClassName} onClick={undo}>
            Undo voice fill
          </button>
        )}
      </div>
      {summary && <p className="text-sm text-muted" role="status">{summary}</p>}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}