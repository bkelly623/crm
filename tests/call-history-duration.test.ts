import { expect, it } from "vitest";
import { leadAttempts } from "@/lib/leads/attempt-history";
import { describeConnection, formatTalk } from "@/lib/leads/attempt-display";
import { leadHistoryPage, type HistorySource } from "@/lib/leads/history-page";

const at = "2026-10-01T15:00:00.000Z";
const one = (call: Record<string, unknown>) => leadAttempts({ calls: [{ id: "c1", status: "completed", startedAt: at, ...call } as never] })[0];
const T = (s: string) => new Date(`2026-10-01T15:${s}.000Z`);

it("Twilio: terminal provider statuses decide answered; duration 0 stays 0 and missing stays null", () => {
  expect(one({ twilioCallSid: "CA1", status: "completed", durationSeconds: 125 })).toMatchObject({ answer: "answered", talkSeconds: 125 });
  expect(one({ twilioCallSid: "CA1", status: "completed", durationSeconds: 0 })).toMatchObject({ answer: "answered", talkSeconds: 0 });
  expect(one({ twilioCallSid: "CA1", status: "completed", durationSeconds: null })).toMatchObject({ answer: "answered", talkSeconds: null });
  for (const status of ["no_answer", "busy", "failed", "canceled"]) {
    expect(one({ twilioCallSid: "CA1", status, durationSeconds: null })).toMatchObject({ answer: "not-answered", talkSeconds: null });
  }
  expect(one({ twilioCallSid: "CA1", status: "no_answer", durationSeconds: 0 })).toMatchObject({ answer: "not-answered", talkSeconds: 0 });
  // a duration on an unanswered status is not talk time
  expect(one({ twilioCallSid: "CA1", status: "busy", durationSeconds: 9 })).toMatchObject({ answer: "not-answered", talkSeconds: null });
});

it("Telnyx: talk time is the recipient-leg answer-to-end window, never the total call duration", () => {
  const base = { providerCallId: "v3:child", status: "completed", durationSeconds: 95 };
  expect(one({ ...base, providerAnsweredAt: T("00:30"), providerEndedAt: T("01:12") })).toMatchObject({ answer: "answered", talkSeconds: 42 });
  expect(one({ ...base, providerAnsweredAt: T("00:30"), providerEndedAt: T("00:30") })).toMatchObject({ answer: "answered", talkSeconds: 0 });
  expect(one({ ...base, providerAnsweredAt: T("00:30"), providerEndedAt: null })).toMatchObject({ answer: "answered", talkSeconds: null });
  expect(one({ ...base, providerAnsweredAt: T("01:00"), providerEndedAt: T("00:30") })).toMatchObject({ talkSeconds: null });
  // completed without recorded answer evidence (history before the evidence columns) is unknown, not guessed
  expect(one(base)).toMatchObject({ answer: "unknown", talkSeconds: null });
  expect(one({ ...base, status: "no_answer" })).toMatchObject({ answer: "not-answered", talkSeconds: null });
  expect(one({ ...base, status: "in_progress" })).toMatchObject({ answer: "answered", talkSeconds: null });
  expect(one({ ...base, status: "ringing" })).toMatchObject({ answer: "unknown", talkSeconds: null });
});

it("old rows with no provider identity are unknown unless the status is a plain not-answered outcome", () => {
  expect(one({ status: "completed", durationSeconds: 30 })).toMatchObject({ answer: "unknown", talkSeconds: null });
  expect(one({ status: "no_answer" })).toMatchObject({ answer: "not-answered", talkSeconds: null });
});

it("intent-only attempts use leg evidence and never claim an answer for undialed attempts", () => {
  const [a, b, c] = leadAttempts({ callIntents: [
    { id: "11111111-1111-4111-8111-111111111111", state: "bound", createdAt: "2026-10-03T00:00:00.000Z", telnyxParentCallControlId: "v3:p", telnyxChildCallControlId: "v3:c", childStatus: "completed", telnyxChildAnsweredAt: T("00:10"), telnyxChildEndedAt: T("00:40"), finishedAt: T("00:41") },
    { id: "22222222-2222-4222-8222-222222222222", state: "terminal", createdAt: "2026-10-02T00:00:00.000Z", parentCallSid: "CAp", childCallSid: "CAc", childStatus: "no-answer", finishedAt: T("00:41") },
    { id: "33333333-3333-4333-8333-333333333333", state: "expired", createdAt: "2026-10-01T00:00:00.000Z" },
  ] });
  expect(a).toMatchObject({ answer: "answered", talkSeconds: 30 });
  expect(b).toMatchObject({ answer: "not-answered", talkSeconds: null });
  expect(c).toMatchObject({ outcome: "not-dialed", answer: "not-answered", talkSeconds: null });
});

it("display text separates answered, connected time, zero and unknown, and never claims a human conversation", () => {
  expect(formatTalk(0)).toBe("0s");
  expect(formatTalk(42)).toBe("42s");
  expect(formatTalk(125)).toBe("2m 05s");
  expect(formatTalk(3725)).toBe("1h 02m 05s");
  expect(describeConnection({ answer: "answered", talkSeconds: 125 })).toBe("Answered · Connected 2m 05s");
  expect(describeConnection({ answer: "answered", talkSeconds: 0 })).toBe("Answered · Connected 0s");
  expect(describeConnection({ answer: "answered", talkSeconds: null })).toBe("Answered · Connected time unavailable");
  expect(describeConnection({ answer: "not-answered", talkSeconds: null })).toBe("Not answered");
  expect(describeConnection({ answer: "unknown", talkSeconds: null })).toBe("Answer status unknown");
  expect(describeConnection({})).toBe("Answer status unknown");
  expect(describeConnection({ answer: "answered", talkSeconds: -3 })).toBe("Answered · Connected time unavailable");
  expect(describeConnection({ answer: "answered", talkSeconds: 1.5 })).toBe("Answered · Connected time unavailable");
});

it("paged history carries the evidence through the keyset source", async () => {
  const source: HistorySource = {
    async calls() { return [{ id: "t1", status: "completed", startedAt: new Date(at), twilioCallSid: null, providerCallId: "v3:c", recordingUrl: null, durationSeconds: 99, providerAnsweredAt: T("00:05"), providerEndedAt: T("00:25") }]; },
    async intents() { return []; },
    async storedChildren() { return new Set(); },
  };
  const page = await leadHistoryPage("lead-1", null, 25, source);
  expect(page.attempts).toEqual([{ id: "call:t1", at, outcome: "completed", recording: "none", answer: "answered", talkSeconds: 20 }]);
  expect(JSON.stringify(page)).not.toContain("v3:c");
});
