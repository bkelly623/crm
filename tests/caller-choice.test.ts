import { expect, it } from "vitest";
import { chooseOwnedCaller } from "@/lib/dialer/caller-choice";

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101" };
const wa = { sid: "2060000000000000002", phoneNumber: "+12065550102" };

it("uses the prior owned caller when it is still eligible", () => {
  expect(chooseOwnedCaller([pa, wa], { priorSid: wa.sid, location: "Pennsylvania" })).toMatchObject({ sid: wa.sid, source: "prior" });
});

it("matches a known lead location to an owned number region", () => {
  expect(chooseOwnedCaller([wa, pa], { location: "Lancaster, Pennsylvania" })).toMatchObject({ sid: pa.sid, source: "locality" });
  expect(chooseOwnedCaller([wa, pa], { market: "WA" })).toMatchObject({ sid: wa.sid, source: "locality" });
});

it("does not treat the lead phone area code as the business location", () => {
  expect(chooseOwnedCaller([wa, pa], { location: null })).toMatchObject({ sid: wa.sid, source: "default" });
});

it("keeps a stable default and ignores a caller that is not owned", () => {
  expect(chooseOwnedCaller([wa, pa], { priorSid: "not-owned" })).toMatchObject({ phoneNumber: wa.phoneNumber, source: "default" });
  expect(chooseOwnedCaller([], { location: "Washington" })).toBeNull();
});

it("does not read Washington, D.C. as Washington state", () => {
  expect(chooseOwnedCaller([wa, pa], { location: "Washington, D.C." })).toMatchObject({ source: "default" });
});
