import type { CallAnswer } from "@/lib/leads/attempt-display";

type CallRow = {
  id: string;
  status: string;
  startedAt: Date | string;
  twilioCallSid?: string | null;
  providerCallId?: string | null;
  recordingUrl?: string | null;
  // calls.duration_seconds: Twilio CallDuration, or Telnyx call_duration (total leg time).
  durationSeconds?: number | null;
  // call_intents.telnyx_child_answered_at / _ended_at joined by child control id.
  providerAnsweredAt?: Date | string | null;
  providerEndedAt?: Date | string | null;
};
type IntentRow = {
  id: string;
  state: string;
  createdAt: Date | string;
  parentCallSid?: string | null;
  childCallSid?: string | null;
  telnyxParentCallControlId?: string | null;
  telnyxChildCallControlId?: string | null;
  finishedAt?: Date | string | null;
  childStatus?: string | null;
  telnyxChildAnsweredAt?: Date | string | null;
  telnyxChildEndedAt?: Date | string | null;
};

export type LeadAttempt = {
  id: string;
  at: string;
  outcome: string;
  recording: "none" | "not-authorized";
  // Provider-evidenced only. talkSeconds is null when unknown, 0 only when evidenced.
  answer: CallAnswer;
  talkSeconds: number | null;
};

type Connection = { answer: CallAnswer; talkSeconds: number | null };
const UNKNOWN: Connection = { answer: "unknown", talkSeconds: null };
const NOT_ANSWERED = new Set(["no_answer", "no-answer", "busy", "failed", "canceled"]);

const millis = (value: Date | string | null | undefined) => {
  if (value == null) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
};
const wholeSeconds = (value: number | null | undefined) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
// Recipient-leg window from signed provider timestamps; an inverted window is not evidence.
function legWindow(answeredAt: Date | string | null | undefined, endedAt: Date | string | null | undefined) {
  const start = millis(answeredAt);
  if (start === null) return { answered: false, talk: null };
  const end = millis(endedAt);
  return { answered: true, talk: end === null || end < start ? null : Math.round((end - start) / 1000) };
}

function callConnection(call: CallRow): Connection {
  const window = legWindow(call.providerAnsweredAt, call.providerEndedAt);
  if (window.answered) return { answer: "answered", talkSeconds: window.talk };
  const duration = wholeSeconds(call.durationSeconds);
  if (NOT_ANSWERED.has(call.status)) return { answer: "not-answered", talkSeconds: duration === 0 ? 0 : null };
  if (call.twilioCallSid) {
    // Twilio reports completed/in-progress only for an answered recipient leg; CallDuration is its length.
    if (call.status === "completed") return { answer: "answered", talkSeconds: duration };
    if (call.status === "in_progress" || call.status === "in-progress") return { answer: "answered", talkSeconds: null };
    return UNKNOWN;
  }
  // Telnyx: call.answered/bridged marks in_progress, but normal_clearing also maps to
  // completed, and call_duration includes ringing. Without answer timestamps, stay unknown.
  if (call.providerCallId && (call.status === "in_progress" || call.status === "in-progress")) return { answer: "answered", talkSeconds: null };
  return UNKNOWN;
}

function intentConnection(intent: IntentRow): Connection {
  const window = legWindow(intent.telnyxChildAnsweredAt, intent.telnyxChildEndedAt);
  if (window.answered) return { answer: "answered", talkSeconds: window.talk };
  if (!childId(intent)) return intentOutcome(intent) === "not-dialed" ? { answer: "not-answered", talkSeconds: null } : UNKNOWN;
  const status = intent.childStatus ?? "";
  if (NOT_ANSWERED.has(status)) return { answer: "not-answered", talkSeconds: null };
  if (intent.childCallSid && (status === "completed" || status === "in-progress")) return { answer: "answered", talkSeconds: null };
  return UNKNOWN;
}

function childId(intent: IntentRow) {
  return intent.childCallSid || intent.telnyxChildCallControlId || null;
}
function parentId(intent: IntentRow) {
  return intent.parentCallSid || intent.telnyxParentCallControlId || null;
}

function attemptedIntent(intent: IntentRow) {
  // Persistence stores the recipient leg on the call row. A parent-only intent is
  // still an attempt, but an issued reservation with no provider leg is not.
  if (childId(intent) || parentId(intent)) return true;
  if (intent.state === "issued") return false;
  if (intent.finishedAt) return true;
  return intent.state === "canceled" || intent.state === "expired" || intent.state === "terminal" || intent.state === "uncertain";
}

function intentOutcome(intent: IntentRow) {
  if (!childId(intent) && parentId(intent)) return "parent-only";
  if (!childId(intent) && !parentId(intent) && intent.state === "expired") return "not-dialed";
  return intent.state;
}

// Playback stays on the existing recording route, which does not authorize audio.
// A stored URL is acknowledged without being returned.
// Call rows persist the child leg: Twilio twilioCallSid and Telnyx provider_call_id.
export function leadAttempts(input: { calls?: CallRow[] | null; callIntents?: IntentRow[] | null }): LeadAttempt[] {
  const calls = input.calls ?? [];
  const matchedChildren = new Set<string>();
  for (const call of calls) {
    if (call.twilioCallSid) matchedChildren.add(call.twilioCallSid);
    if (call.providerCallId) matchedChildren.add(call.providerCallId);
  }
  const fromCalls = calls.map(call => ({
    id: `call:${call.id}`,
    at: new Date(call.startedAt).toISOString(),
    outcome: call.status,
    recording: call.recordingUrl ? "not-authorized" as const : "none" as const,
    ...callConnection(call),
  }));
  const fromIntents = (input.callIntents ?? [])
    .filter(attemptedIntent)
    .filter(intent => {
      const child = childId(intent);
      return !child || !matchedChildren.has(child);
    })
    .map(intent => ({
      id: `intent:${intent.id}`,
      at: new Date(intent.createdAt).toISOString(),
      outcome: intentOutcome(intent),
      recording: "none" as const,
      ...intentConnection(intent),
    }));
  return [...fromCalls, ...fromIntents].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}
