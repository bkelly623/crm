// Shared by every call-history rendering. "Answered" means the provider connected the
// recipient leg; it can be voicemail or a carrier greeting, so it never says a person
// spoke. Connected time is answered-to-ended on that leg, never ringing or total time.
export type CallAnswer = "answered" | "not-answered" | "unknown";
export const ANSWER_NOTE = "Answered means the call connected and can include voicemail. Connected time excludes ringing.";

export function readAnswer(value: unknown): CallAnswer {
  return value === "answered" || value === "not-answered" ? value : "unknown";
}
export function readTalkSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export function formatTalk(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h}h ${two(m)}m ${two(s)}s`;
  return m > 0 ? `${m}m ${two(s)}s` : `${s}s`;
}

export function describeConnection(attempt: { answer?: unknown; talkSeconds?: unknown }) {
  const answer = readAnswer(attempt.answer);
  if (answer === "not-answered") return "Not answered";
  if (answer === "unknown") return "Answer status unknown";
  const talk = readTalkSeconds(attempt.talkSeconds);
  return talk === null ? "Answered · Connected time unavailable" : `Answered · Connected ${formatTalk(talk)}`;
}
