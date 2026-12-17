import { describe, expect, it } from "vitest";
import { formatKeypad, keypadE164, keypadInput, keypadLeadName } from "@/lib/dialer/keypad";

describe("keypad numbers", () => {
  it("normalizes US input to E.164", () => {
    expect(keypadE164("6103003001")).toBe("+16103003001");
    expect(keypadE164("1 (610) 300-3001")).toBe("+16103003001");
    expect(keypadE164("+1 610-300-3001")).toBe("+16103003001");
  });
  it("rejects invalid numbers", () => {
    expect(keypadE164("610300300")).toBeNull();
    expect(keypadE164("1103003001")).toBeNull();
    expect(keypadE164("")).toBeNull();
  });
  it("formats while typing", () => {
    expect(formatKeypad("610")).toBe("610");
    expect(formatKeypad("61030")).toBe("(610) 30");
    expect(formatKeypad("16103003001")).toBe("(610) 300-3001");
  });
  it("validates API input", () => {
    expect(keypadInput.parse({ phone: "610 300 3001", contactName: " Joe " })).toEqual({ phone: "+16103003001", contactName: "Joe", businessName: undefined });
    expect(keypadInput.safeParse({ phone: "123" }).success).toBe(false);
    expect(keypadInput.safeParse({ phone: "6103003001", extra: 1 }).success).toBe(false);
  });
  it("names new leads", () => {
    expect(keypadLeadName({ businessName: "Acme" }, "+16103003001")).toBe("Acme");
    expect(keypadLeadName({}, "+16103003001")).toBe("Keypad call (610) 300-3001");
  });
});
