import { expect, it } from "vitest";
import { leadAttempts } from "@/lib/leads/attempt-history";

it("dedupes a Twilio call by its child sid and keeps a parent-only intent labeled as not dialed", () => {
  const attempts = leadAttempts({
    calls: [{ id: "call-1", status: "no_answer", startedAt: "2026-10-01T15:00:00.000Z", twilioCallSid: "CAchild111111111111111111111111", recordingUrl: "https://provider.example/private-audio" }],
    callIntents: [
      { id: "11111111-1111-4111-8111-111111111111", state: "canceled", createdAt: "2026-10-02T15:00:00.000Z", parentCallSid: null, childCallSid: null },
      { id: "22222222-2222-4222-8222-222222222222", state: "terminal", createdAt: "2026-10-01T15:00:00.000Z", parentCallSid: "CAparent11111111111111111111111", childCallSid: "CAchild111111111111111111111111" },
      { id: "66666666-6666-4666-8666-666666666666", state: "terminal", createdAt: "2026-10-03T15:00:00.000Z", parentCallSid: "CAparent66666666666666666666666", childCallSid: null },
      { id: "77777777-7777-4777-8777-777777777777", state: "expired", createdAt: "2026-10-04T15:00:00.000Z", parentCallSid: null, childCallSid: null },
    ],
  });
  expect(attempts.map(attempt => attempt.id)).toEqual([
    "intent:77777777-7777-4777-8777-777777777777",
    "intent:66666666-6666-4666-8666-666666666666",
    "intent:11111111-1111-4111-8111-111111111111",
    "call:call-1",
  ]);
  expect(attempts.find(attempt => attempt.id.endsWith("666666666666"))?.outcome).toBe("parent-only");
  expect(attempts.find(attempt => attempt.id.endsWith("777777777777"))?.outcome).toBe("not-dialed");
  expect(attempts.find(attempt => attempt.id === "call:call-1")?.recording).toBe("not-authorized");
  expect(JSON.stringify(attempts)).not.toContain("private-audio");
  expect(JSON.stringify(attempts)).not.toContain("provider.example");
  expect(JSON.stringify(attempts)).not.toContain("CAparent");
});

it("dedupes Telnyx by the child control id stored on the call and skips issued reservations", () => {
  const attempts = leadAttempts({
    calls: [{ id: "call-t", status: "completed", startedAt: "2026-10-01T12:00:00.000Z", providerCallId: "v3:child-control" }],
    callIntents: [
      { id: "33333333-3333-4333-8333-333333333333", state: "issued", createdAt: "2026-10-03T12:00:00.000Z" },
      { id: "44444444-4444-4444-8444-444444444444", state: "terminal", createdAt: "2026-10-01T12:00:00.000Z", telnyxParentCallControlId: "v3:parent-control", telnyxChildCallControlId: "v3:child-control" },
      { id: "55555555-5555-4555-8555-555555555555", state: "canceled", createdAt: "2026-10-02T12:00:00.000Z", telnyxParentCallControlId: "v3:other-parent", telnyxChildCallControlId: null },
    ],
  });
  expect(attempts.map(attempt => attempt.id)).toEqual(["intent:55555555-5555-4555-8555-555555555555", "call:call-t"]);
  expect(attempts[0].outcome).toBe("parent-only");
  expect(attempts.some(attempt => attempt.outcome === "issued")).toBe(false);
  expect(attempts.some(attempt => attempt.id.includes("44444444"))).toBe(false);
});

it("reports an empty history instead of inventing attempts", () => {
  expect(leadAttempts({ calls: [], callIntents: [] })).toEqual([]);
});
