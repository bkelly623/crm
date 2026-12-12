import { expect, it } from "vitest";
import { canonicalPhone, classifyQueue, restartDecision } from "@/lib/dialer/list-pass-rules";

it("canonicalizes a dialable phone and rejects junk", () => {
  expect(canonicalPhone("+1 (202) 555-0101")).toBe("+12025550101");
  expect(canonicalPhone("555")).toBeNull();
  expect(canonicalPhone(null)).toBeNull();
});

it("does not call a cooldown gap the end of the list", () => {
  expect(classifyQueue({ id: "a" }, 3, 1)).toEqual({ exhausted: false, heldBack: false });
  expect(classifyQueue(null, 2, 0)).toEqual({ exhausted: false, heldBack: true });
  expect(classifyQueue(null, 0, 0)).toEqual({ exhausted: true, heldBack: false });
});

it("restart confirms, blocks a live lease, and is idempotent for the successor pass", () => {
  const base = { confirm: true, lease: false, exhausted: true, expectedPassId: "p1", expectedVersion: 1, openPassId: "p1", openVersion: 1, closed: false, successorVersion: null };
  expect(restartDecision({ ...base, confirm: false })).toBe("confirm");
  expect(restartDecision({ ...base, lease: true })).toBe("lease");
  expect(restartDecision({ ...base, exhausted: false })).toBe("not-exhausted");
  expect(restartDecision({ ...base, openPassId: "other" })).toBe("conflict");
  expect(restartDecision({ ...base, closed: true, openPassId: "p2", openVersion: 2, successorVersion: 2 })).toBe("already");
  expect(restartDecision(base)).toBe("ok");
});
