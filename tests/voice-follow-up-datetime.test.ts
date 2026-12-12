import { describe, expect, it } from "vitest";
import {
  appendVoiceCallNotes,
  ensureDefaultFollowUpTime,
  resolveRelativeFollowUpAt,
  validateFollowUpAt,
} from "@/lib/voice/follow-up-datetime";

const TZ = "America/Los_Angeles";
const NOW = "2025-12-12T09:30";

describe("follow-up datetime helpers", () => {
  it("defaults midnight local to 10:00", () => {
    expect(ensureDefaultFollowUpTime("2025-12-20T00:00")).toBe("2025-12-20T10:00");
  });

  it("keeps an explicit time", () => {
    expect(ensureDefaultFollowUpTime("2025-12-20T15:45")).toBe("2025-12-20T15:45");
  });

  it("resolves tomorrow and in two weeks at 10:00", () => {
    expect(resolveRelativeFollowUpAt("call back tomorrow", NOW, TZ)).toBe("2025-12-13T10:00");
    expect(resolveRelativeFollowUpAt("follow up in two weeks", NOW, TZ)).toBe("2025-12-26T10:00");
  });

  it("resolves next Tuesday at 3pm phrasing", () => {
    const value = resolveRelativeFollowUpAt("next Tuesday at 3pm", NOW, TZ);
    expect(value).toBe("2025-12-16T15:00");
  });

  it("uses afternoon default on tomorrow afternoon", () => {
    expect(resolveRelativeFollowUpAt("tomorrow afternoon", NOW, TZ)).toBe("2025-12-13T14:00");
  });

  it("rejects follow-up dates before today", () => {
    const result = validateFollowUpAt("2025-12-11T10:00", NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.warning).toMatch(/past/);
  });

  it("accepts today and future follow-ups", () => {
    expect(validateFollowUpAt("2025-12-12T11:00", NOW)).toEqual({ ok: true, value: "2025-12-12T11:00" });
    expect(validateFollowUpAt("2026-01-05T10:00", NOW)).toEqual({ ok: true, value: "2026-01-05T10:00" });
  });

  it("appends voice notes with a date stamp without overwriting", () => {
    const merged = appendVoiceCallNotes("Line one", "Spoke with Pat", new Date("2025-12-12T12:00:00"));
    expect(merged).toBe("Line one\n\nDec 12: Spoke with Pat");
  });
});