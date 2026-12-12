import { z } from "zod";

// Bounded enums, booleans and numbers only: no raw errors, tokens, numbers or notes.
export const diagnosticTriggers = ["tone-stop", "apply", "audio-state", "media-active", "call-event", "action", "hangup-result", "poll-stop", "read-failed", "read-recovered", "uncertain", "remote-audio", "visibility", "mic-track"] as const;
export const diagnosticPhases = ["recovering", "review", "ready", "dialing", "ringing", "connected", "reconciling", "wrapup"] as const;
export const diagnosticErrorCodes = ["none", "uncertain", "hangup-failed", "failed-or-canceled", "not-started", "sdk-canceled", "refresh-failed", "audio", "rejected", "other"] as const;
export const diagnosticCheckResults = ["none", "ok", "network", "timeout", "http-5xx", "http-4xx", "malformed", "mismatch", "regressed"] as const;
export const diagnosticCallEvents = ["", "accept", "media-active", "disconnect", "cancel", "reject", "error", "reconnecting"] as const;
export const diagnosticHangupStates = ["none", "pending", "succeeded", "failed"] as const;
export type DiagnosticTrigger = typeof diagnosticTriggers[number];
export type DiagnosticCheckResult = typeof diagnosticCheckResults[number];
export type DiagnosticErrorCode = typeof diagnosticErrorCodes[number];
export type DiagnosticCallEvent = typeof diagnosticCallEvents[number];

export const dialerDiagnosticSchema = z.object({
  intentId: z.string().uuid(),
  generation: z.number().int().nonnegative().max(100000),
  toneStop: z.enum(["", "answer", "terminal", "hangup", "failure", "dispose", "context-suspended"]),
  audioState: z.enum(["", "running", "suspended", "closed", "interrupted"]),
  sdkState: z.enum(["", "new", "trying", "requesting", "recovering", "ringing", "answering", "early", "active", "held", "hangup", "destroy", "purge", "connecting", "done"]),
  action: z.enum(["", "hangup", "skip"]),
  pollStop: z.enum(["", "failure-budget"]),
  // Optional so payloads from already-loaded older pages still validate.
  trigger: z.enum(diagnosticTriggers).optional(),
  seq: z.number().int().nonnegative().max(100000).optional(),
  elapsedMs: z.number().int().nonnegative().max(86_400_000).optional(),
  phase: z.enum(diagnosticPhases).optional(),
  locked: z.boolean().optional(),
  hasCall: z.boolean().optional(),
  browserLegActive: z.boolean().optional(),
  autoAdvanceSafe: z.boolean().optional(),
  terminalProof: z.boolean().optional(),
  readUncertain: z.boolean().optional(),
  errorCode: z.enum(diagnosticErrorCodes).optional(),
  hangup: z.enum(diagnosticHangupStates).optional(),
  callEvent: z.enum(diagnosticCallEvents).optional(),
  checkResult: z.enum(diagnosticCheckResults).optional(),
  readFailures: z.number().int().nonnegative().max(1000).optional(),
  // Browser playback state of the per-call remote audio element; not proof anyone heard audio.
  remoteAudio: z.enum(["idle", "playing", "blocked"]).optional(),
  // Page visibility and the call's local capture track as the browser reports it.
  // A live, unmuted track is not proof the OS delivers microphone audio.
  visibility: z.enum(["visible", "hidden"]).optional(),
  micTrack: z.enum(["none", "live", "muted", "ended"]).optional(),
}).strict();
