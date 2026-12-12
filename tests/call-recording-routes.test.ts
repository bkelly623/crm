import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({
  profile: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: "sales_rep" } as { id: string; role: string } | null,
  start: vi.fn(), stop: vi.fn(), read: vi.fn(), list: vi.fn(), playable: vi.fn(), mediaUrl: vi.fn(), sweep: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: async () => m.profile }));
vi.mock("@/lib/telnyx/recordings", () => ({
  startOwnedRecording: m.start, stopOwnedRecording: m.stop, readOwnedRecording: m.read,
  listLeadRecordings: m.list, playableRecording: m.playable, sweepRecordings: m.sweep,
  telnyxRecordingProvider: { mediaUrl: m.mediaUrl },
}));

import { GET as readRoute, POST as commandRoute } from "@/app/api/dialer/intents/[id]/recording/route";
import { GET as leadRecordingsRoute } from "@/app/api/leads/[id]/recordings/route";
import { GET as audioRoute } from "@/app/api/recordings/[id]/audio/route";
import { GET as sweepRoute } from "@/app/api/cron/call-recordings/route";

const intentId = "11111111-1111-4111-8111-111111111111";
const recordingId = "33333333-3333-4333-8333-333333333333";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, headers: Record<string, string> = { origin: "https://crm.example.test", host: "crm.example.test" }) =>
  new Request(`https://crm.example.test/api/dialer/intents/${intentId}/recording`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  m.profile = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: "sales_rep" };
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  vi.stubEnv("TELNYX_RECORDING_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_RECORDING_ENABLED", "true");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("starts only with the consent acknowledgment, for the signed-in actor, exact intent and lead", async () => {
  m.start.mockResolvedValue({ ok: true, view: { state: "recording" } });
  const response = await commandRoute(post({ action: "start", leadId: "lead-owned", consentAcknowledged: true }), ctx(intentId));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ recording: { state: "recording" } });
  expect(m.start).toHaveBeenCalledExactlyOnceWith(m.profile, intentId, "lead-owned");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("rejects missing consent, provider ids from the browser and unknown actions without calling the provider layer", async () => {
  for (const body of [
    { action: "start", leadId: "lead-owned" },
    { action: "start", leadId: "lead-owned", consentAcknowledged: false },
    { action: "start", leadId: "lead-owned", consentAcknowledged: true, callControlId: "v3:attacker-supplied-control-id" },
    { action: "stop", leadId: "lead-owned", recordingId },
    { action: "toggle", leadId: "lead-owned" },
  ]) expect((await commandRoute(post(body), ctx(intentId))).status).toBe(400);
  expect((await commandRoute(post({ action: "start", leadId: "lead-owned", consentAcknowledged: true }), ctx("not-a-uuid"))).status).toBe(400);
  expect(m.start).not.toHaveBeenCalled();
  expect(m.stop).not.toHaveBeenCalled();
});

it("rejects cross-origin, unauthenticated, non-sales actors and disabled configuration", async () => {
  const body = { action: "start", leadId: "lead-owned", consentAcknowledged: true };
  expect((await commandRoute(post(body, { origin: "https://evil.example", host: "crm.example.test" }), ctx(intentId))).status).toBe(403);
  expect((await commandRoute(post(body, {}), ctx(intentId))).status).toBe(403);
  m.profile = null;
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(401);
  m.profile = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", role: "client" };
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(403);
  m.profile = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: "sales_rep" };
  vi.stubEnv("TELNYX_RECORDING_ENABLED", "false");
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(409);
  vi.stubEnv("TELNYX_RECORDING_ENABLED", "true");
  vi.stubEnv("VOICE_PROVIDER", "twilio");
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(409);
  expect(m.start).not.toHaveBeenCalled();
});

it("maps another actor's or lead's intent to 404 and a not-yet-connected call to 409", async () => {
  m.start.mockResolvedValueOnce({ ok: false, reason: "absent" }).mockResolvedValueOnce({ ok: false, reason: "ineligible" });
  const body = { action: "start", leadId: "lead-owned", consentAcknowledged: true };
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(404);
  expect((await commandRoute(post(body), ctx(intentId))).status).toBe(409);
});

it("stops through the scoped server row and reads state with the lead binding", async () => {
  m.stop.mockResolvedValue({ state: "stopped" });
  const stopped = await commandRoute(post({ action: "stop", leadId: "lead-owned" }), ctx(intentId));
  expect(await stopped.json()).toEqual({ recording: { state: "stopped" } });
  expect(m.stop).toHaveBeenCalledExactlyOnceWith(m.profile, intentId, "lead-owned");
  m.read.mockResolvedValue(null);
  const read = await readRoute(new Request(`https://crm.example.test/api/dialer/intents/${intentId}/recording?leadId=lead-other`), ctx(intentId));
  expect(read.status).toBe(404);
  expect(m.read).toHaveBeenCalledWith(m.profile, intentId, "lead-other");
});

it("lists only the requested lead's retained recordings through the scoped helper", async () => {
  m.list.mockResolvedValueOnce([{ id: recordingId, at: "2026-10-27T15:00:00.000Z", connectedSeconds: 75 }]).mockResolvedValueOnce(null);
  const ok = await leadRecordingsRoute(new Request("https://crm.example.test/api/leads/lead-owned/recordings"), ctx("lead-owned"));
  expect(await ok.json()).toEqual({ leadId: "lead-owned", recordings: [{ id: recordingId, at: "2026-10-27T15:00:00.000Z", connectedSeconds: 75 }] });
  expect(m.list).toHaveBeenCalledWith(m.profile, "lead-owned");
  expect((await leadRecordingsRoute(new Request("https://crm.example.test/api/leads/lead-other/recordings"), ctx("lead-other"))).status).toBe(404);
});

it("playback rechecks access per request and never exposes the provider media URL", async () => {
  const upstream = vi.fn(async () => new Response("mp3-bytes", { status: 206, headers: { "content-range": "bytes 0-8/9", "content-length": "9", "x-amz-request-id": "leak" } }));
  vi.stubGlobal("fetch", upstream);
  m.playable.mockResolvedValueOnce(null);
  const denied = await audioRoute(new Request(`https://crm.example.test/api/recordings/${recordingId}/audio`), ctx(recordingId));
  expect(denied.status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
  m.playable.mockResolvedValueOnce({ providerId: "44444444-4444-4444-8444-444444444444" });
  m.mediaUrl.mockResolvedValueOnce("https://media.example.test/signed?token=secret-presigned");
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const ok = await audioRoute(new Request(`https://crm.example.test/api/recordings/${recordingId}/audio`, { headers: { range: "bytes=0-" } }), ctx(recordingId));
  expect(ok.status).toBe(206);
  expect(await ok.text()).toBe("mp3-bytes");
  expect(upstream).toHaveBeenCalledWith("https://media.example.test/signed?token=secret-presigned", expect.objectContaining({ headers: { Range: "bytes=0-3999999" } }));
  expect(ok.headers.get("cache-control")).toBe("private, no-store");
  expect(ok.headers.get("content-type")).toBe("audio/mpeg");
  expect(ok.headers.get("x-amz-request-id")).toBeNull();
  expect([...ok.headers.values()].join(" ")).not.toContain("presigned");
  expect(info.mock.calls.flat().join(" ")).not.toContain("presigned");
  expect(m.playable).toHaveBeenCalledTimes(2);
  info.mockRestore();
});

describe("playback bounds", () => {
  const providerId = "44444444-4444-4444-8444-444444444444";
  const audio = (range?: string) => audioRoute(new Request(`https://crm.example.test/api/recordings/${recordingId}/audio`, range ? { headers: { range } } : undefined), ctx(recordingId));
  const bytes = (size: number) => new Uint8Array(size).fill(7);
  const stream = (chunks: number, size: number) => new ReadableStream<Uint8Array>({
    pull(controller) { if (chunks-- > 0) controller.enqueue(bytes(size)); else controller.close(); },
  });
  beforeEach(() => {
    m.playable.mockResolvedValue({ providerId });
    m.mediaUrl.mockResolvedValue("https://media.example.test/signed?token=secret-presigned");
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("caps every upstream request at 4,000,000 bytes and sends a timeout signal", async () => {
    const upstream = vi.fn(async () => new Response(bytes(10), { status: 206, headers: { "content-range": "bytes 0-9/9000000" } }));
    vi.stubGlobal("fetch", upstream);
    const first = await audio();
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe("bytes 0-9/9000000");
    expect(first.headers.get("content-length")).toBe("10");
    expect(upstream).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ headers: { Range: "bytes=0-3999999" }, redirect: "error", signal: expect.any(AbortSignal) }));
    upstream.mockResolvedValueOnce(new Response(bytes(10), { status: 206, headers: { "content-range": "bytes 5000000-5000009/9000000" } }));
    expect((await audio("bytes=5000000-")).status).toBe(206);
    expect(upstream).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ headers: { Range: "bytes=5000000-8999999" } }));
  });

  it("rejects a provider range that is wider than, or not, the requested window", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    upstream.mockResolvedValueOnce(new Response(stream(5, 1_000_000), { status: 206, headers: { "content-range": "bytes 0-4999999/9000000" } }));
    expect((await audio("bytes=0-")).status).toBe(502);
    upstream.mockResolvedValueOnce(new Response(bytes(10), { status: 206, headers: { "content-range": "bytes 100-109/9000000" } }));
    expect((await audio("bytes=0-")).status).toBe(502);
    upstream.mockResolvedValueOnce(new Response(bytes(10), { status: 206 }));
    expect((await audio("bytes=0-")).status).toBe(502);
    upstream.mockResolvedValueOnce(new Response(bytes(50), { status: 206, headers: { "content-range": "bytes 0-9/9000000" } }));
    expect((await audio("bytes=0-")).status).toBe(502);
  });

  it("serves a 200 that ignored the range only when the whole file fits one bounded response", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    upstream.mockResolvedValueOnce(new Response(bytes(9), { status: 200, headers: { "content-length": "9" } }));
    const small = await audio("bytes=0-");
    expect(small.status).toBe(200);
    expect(small.headers.get("content-length")).toBe("9");
    expect(small.headers.get("content-range")).toBeNull();
    expect((await small.arrayBuffer()).byteLength).toBe(9);
    upstream.mockResolvedValueOnce(new Response(stream(5, 1_000_000), { status: 200, headers: { "content-length": "5000000" } }));
    expect((await audio("bytes=0-")).status).toBe(502);
    upstream.mockResolvedValueOnce(new Response(stream(5, 1_000_000), { status: 200 }));
    expect((await audio("bytes=0-")).status).toBe(502);
    upstream.mockResolvedValueOnce(new Response(bytes(9), { status: 200, headers: { "content-length": "9" } }));
    expect((await audio("bytes=100-")).status).toBe(502);
  });

  it("rejects unsupported ranges before any provider request and maps a timeout to 502", async () => {
    const upstream = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); });
    vi.stubGlobal("fetch", upstream);
    for (const range of ["bytes=-500", "bytes=0-1,5-9", "items=0-1", "bytes=9-1"]) expect((await audio(range)).status).toBe(416);
    expect(upstream).not.toHaveBeenCalled();
    expect(m.playable).not.toHaveBeenCalled();
    expect((await audio("bytes=0-")).status).toBe(502);
  });

  it("still rechecks access on every range request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes(10), { status: 206, headers: { "content-range": "bytes 0-9/20" } })));
    m.playable.mockResolvedValueOnce({ providerId }).mockResolvedValueOnce(null);
    expect((await audio("bytes=0-")).status).toBe(206);
    expect((await audio("bytes=10-")).status).toBe(404);
    m.profile = null;
    expect((await audio("bytes=0-")).status).toBe(401);
    expect(m.playable).toHaveBeenCalledTimes(2);
  });
});

it("sweep requires the cron bearer secret and the schema flag", async () => {
  vi.stubEnv("CRON_SECRET", "s".repeat(32));
  expect((await sweepRoute(new Request("https://crm.example.test/api/cron/call-recordings"))).status).toBe(401);
  expect((await sweepRoute(new Request("https://crm.example.test/api/cron/call-recordings", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  m.sweep.mockResolvedValue({ claimed: 0, results: {} });
  const ok = await sweepRoute(new Request("https://crm.example.test/api/cron/call-recordings", { headers: { authorization: `Bearer ${"s".repeat(32)}` } }));
  expect(ok.status).toBe(200);
  vi.stubEnv("TELNYX_RECORDING_SCHEMA_READY", "false");
  expect((await sweepRoute(new Request("https://crm.example.test/api/cron/call-recordings", { headers: { authorization: `Bearer ${"s".repeat(32)}` } }))).status).toBe(409);
  expect(m.sweep).toHaveBeenCalledOnce();
});
