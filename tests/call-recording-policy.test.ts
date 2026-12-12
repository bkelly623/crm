import { afterEach, expect, it, vi } from "vitest";
import { recordingMode, retentionDecision, retryDelayMs } from "@/lib/voice/recording-policy";

const answered = new Date("2026-10-27T15:00:00.000Z");
const after = (ms: number) => new Date(answered.getTime() + ms);
afterEach(() => vi.unstubAllEnvs());

it("retains only strictly above 60 seconds of recipient-connected time", () => {
  expect(retentionDecision(answered, after(60_001))).toEqual({ kind: "retain", connectedMs: 60_001 });
  expect(retentionDecision(answered, after(60_000))).toEqual({ kind: "delete", connectedMs: 60_000 });
  expect(retentionDecision(answered, after(59_999))).toEqual({ kind: "delete", connectedMs: 59_999 });
  expect(retentionDecision(answered, after(0))).toEqual({ kind: "delete", connectedMs: 0 });
});

it("holds missing or inconsistent timing instead of guessing", () => {
  expect(retentionDecision(null, after(120_000))).toEqual({ kind: "pending" });
  expect(retentionDecision(answered, null)).toEqual({ kind: "pending" });
  expect(retentionDecision(answered, after(-1))).toEqual({ kind: "pending" });
  expect(retentionDecision(answered, after(14_400_001))).toEqual({ kind: "pending" });
  expect(retentionDecision(new Date("invalid"), after(1))).toEqual({ kind: "pending" });
});

it("backs off deletion retries up to six hours", () => {
  expect(retryDelayMs(1)).toBe(2 * 60_000);
  expect(retryDelayMs(5)).toBe(32 * 60_000);
  expect(retryDelayMs(40)).toBe(360 * 60_000);
});

it("needs Telnyx, the schema flag and the enable flag for the button; playback needs only the schema", () => {
  expect(recordingMode()).toBe("off");
  vi.stubEnv("TELNYX_RECORDING_SCHEMA_READY", "true");
  expect(recordingMode()).toBe("playback");
  vi.stubEnv("TELNYX_RECORDING_ENABLED", "true");
  expect(recordingMode()).toBe("playback");
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  expect(recordingMode()).toBe("on");
  vi.stubEnv("TELNYX_RECORDING_SCHEMA_READY", "false");
  expect(recordingMode()).toBe("off");
});
