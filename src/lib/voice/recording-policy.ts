import { voiceProvider } from "./provider";

// Strictly more than this much recipient-connected time keeps a recording.
export const RETAIN_AFTER_CONNECTED_MS = 60_000;
const MAX_CALL_MS = 14_400_000;

export const recordingCommandStates = ["starting", "recording", "start_uncertain", "start_rejected", "stopping", "stop_uncertain", "stopped"] as const;
export type RecordingCommandState = typeof recordingCommandStates[number];
export type RecordingView = { state: RecordingCommandState | "none" };

// Retention, deletion and playback keep working after Record is switched off,
// so already-started recordings still reach retain-or-delete.
export function recordingSchemaReady() {
  return process.env.TELNYX_RECORDING_SCHEMA_READY === "true";
}
export function recordingCommandsEnabled() {
  return recordingSchemaReady() && process.env.TELNYX_RECORDING_ENABLED === "true";
}
export function callRecordingEnabled() {
  return voiceProvider() === "telnyx" && recordingCommandsEnabled();
}
// "on": Record button and playback; "playback": existing recordings only.
export type RecordingMode = "off" | "playback" | "on";
export function recordingMode(): RecordingMode {
  return callRecordingEnabled() ? "on" : recordingSchemaReady() ? "playback" : "off";
}

export type RetentionDecision = { kind: "pending" } | { kind: "retain" | "delete"; connectedMs: number };

// Inputs are the provider occurred_at of the recipient leg's answer and hangup.
// Missing or inconsistent timing is held, never guessed.
export function retentionDecision(answeredAt: Date | null, endedAt: Date | null): RetentionDecision {
  if (!answeredAt || !endedAt) return { kind: "pending" };
  const ms = endedAt.getTime() - answeredAt.getTime();
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_CALL_MS) return { kind: "pending" };
  return ms > RETAIN_AFTER_CONNECTED_MS
    ? { kind: "retain", connectedMs: Math.ceil(ms) }
    : { kind: "delete", connectedMs: Math.floor(ms) };
}

export function retryDelayMs(attempts: number) {
  return Math.min(2 ** Math.max(0, Math.min(attempts, 16)), 360) * 60_000;
}
