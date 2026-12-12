import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ profile: { id: "user-1", role: "sales_rep" } as { id: string; role: string } | null }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: async () => auth.profile }));

import { POST } from "@/app/api/voice-notes/route";

function makeAudio(size = 100, type = "audio/webm") {
  return new Blob([new Uint8Array(size)], { type });
}

function postForm(fields: Record<string, string | Blob>) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return new Request("https://crm.test/api/voice-notes", { method: "POST", body });
}

beforeEach(() => {
  auth.profile = { id: "user-1", role: "sales_rep" };
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/audio/transcriptions")) {
        return Response.json({ text: "Follow up next Tuesday about pricing" });
      }
      if (url.includes("/chat/completions")) {
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                notes: "Discussed pricing.",
                followUpNote: "Call about pricing",
                followUpAt: "2025-12-16T10:00",
                summary: "Filled from voice: notes + follow-up.",
              }),
            },
          }],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("returns 401 when unauthenticated", async () => {
  auth.profile = null;
  const res = await POST(postForm({ audio: makeAudio(), nowLocal: "2025-12-12T10:00", timezone: "UTC" }));
  expect(res.status).toBe(401);
});

it("rejects oversize and non-audio uploads", async () => {
  const big = makeAudio(16 * 1024 * 1024);
  expect((await POST(postForm({ audio: big, nowLocal: "2025-12-12T10:00", timezone: "UTC" }))).status).toBe(413);
  expect((await POST(postForm({ audio: makeAudio(10, "application/pdf"), nowLocal: "2025-12-12T10:00", timezone: "UTC" }))).status).toBe(415);
});

it("maps OpenAI transcription and extraction", async () => {
  const res = await POST(
    postForm({ audio: makeAudio(), nowLocal: "2025-12-12T09:00", timezone: "America/Los_Angeles", leadId: "lead-1" }),
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.transcript).toMatch(/pricing/);
  expect(body.notes).toBe("Discussed pricing.");
  expect(body.followUpAt).toBe("2025-12-16T10:00");
});

it("falls back to raw transcript when extraction fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/audio/transcriptions")) return Response.json({ text: "Raw only text" });
      return Response.json({}, { status: 500 });
    }),
  );
  const res = await POST(postForm({ audio: makeAudio(), nowLocal: "2025-12-12T10:00", timezone: "UTC" }));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.notes).toBe("Raw only text");
  expect(body.summary).toMatch(/raw transcript/i);
});