import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rows: [] as Array<Record<string, unknown>>, writes: 0, commands: [] as string[] }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: mocks.auth }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: async () => mocks.rows,
    $executeRaw: async () => { mocks.writes += 1; return 0; },
    $transaction: async () => { throw new Error("explicit hangup must not write"); },
  },
}));
vi.mock("@/lib/telnyx/commands", async () => {
  const actual = await vi.importActual<typeof import("@/lib/telnyx/commands")>("@/lib/telnyx/commands");
  return { ...actual, hangupLeg: async (id: string) => { mocks.commands.push(id); } };
});

import { POST as hangup } from "@/app/api/dialer/intents/[id]/hangup/route";
import { POST as diagnostic } from "@/app/api/dialer/diagnostics/route";
import { hangupOwnedTelnyxIntent } from "@/lib/telnyx/call-lifecycle";

const intentId = "11111111-1111-4111-8111-111111111111";
const parent = "v3:ParentControlIdValue0001";
const child = "v3:ChildControlIdValue00001";
const call = (body?: unknown, headers?: HeadersInit) => new Request(`http://localhost/api/dialer/intents/${intentId}/hangup`, { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  mocks.auth.mockResolvedValue({ id: "rep", role: "sales_rep" });
  mocks.rows = [];
  mocks.writes = 0;
  mocks.commands = [];
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_PUBLIC_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("TELNYX_CONNECTION_ID", "1293384261075731499");
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "2293384261075731401");
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
});

it("denies an unauthenticated, wrong-role, cross-site, or malformed hangup", async () => {
  mocks.auth.mockResolvedValueOnce(null);
  expect((await hangup(call(), { params: Promise.resolve({ id: intentId }) })).status).toBe(401);
  mocks.auth.mockResolvedValueOnce({ id: "rep", role: "client" });
  expect((await hangup(call(), { params: Promise.resolve({ id: intentId }) })).status).toBe(403);
  expect((await hangup(call(undefined, { origin: "https://evil.example", host: "localhost" }), { params: Promise.resolve({ id: intentId }) })).status).toBe(403);
  expect((await hangup(call(), { params: Promise.resolve({ id: "not-a-uuid" }) })).status).toBe(400);
  expect(mocks.commands).toEqual([]);
  expect(mocks.writes).toBe(0);
});

it("hangs up only the stored legs for the signed-in owner and ignores a client control id", async () => {
  mocks.rows = [{ parentControlId: parent, childControlId: child, finishedAt: null, state: "bound" }];
  const response = await hangup(call({ callControlId: "v3:ClientSuppliedControlId" }), { params: Promise.resolve({ id: intentId }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ requested: true });
  expect(mocks.commands).toEqual([parent, child]);
  expect(mocks.writes).toBe(0);
  await hangupOwnedTelnyxIntent("rep", intentId);
  expect(mocks.commands).toEqual([parent, child, parent, child]);
  expect(mocks.writes).toBe(0);
});

it("does not command hangup or release a lease when the intent is not owned or has no provider legs", async () => {
  expect(await hangupOwnedTelnyxIntent("rep", intentId)).toBe("absent");
  expect((await hangup(call(), { params: Promise.resolve({ id: intentId }) })).status).toBe(404);
  mocks.rows = [{ parentControlId: null, childControlId: null, finishedAt: null, state: "bound" }];
  expect(await hangupOwnedTelnyxIntent("rep", intentId)).toBe("held");
  mocks.rows = [{ parentControlId: parent, childControlId: child, finishedAt: new Date("2026-10-15T17:13:00Z"), state: "bound" }];
  expect(await hangupOwnedTelnyxIntent("rep", intentId)).toBe("settled");
  expect(mocks.commands).toEqual([]);
  expect(mocks.writes).toBe(0);
});

it("rejects a diagnostic that carries a phone number and logs only the allowlisted fields", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const denied = await diagnostic(new Request("http://localhost/api/dialer/diagnostics", { method: "POST", body: JSON.stringify({ intentId, generation: 1, toneStop: "hangup", audioState: "running", sdkState: "active", action: "hangup", pollStop: "", phone: "+12025550101" }) }));
  expect(denied.status).toBe(400);
  expect(info).not.toHaveBeenCalled();
  const ok = await diagnostic(new Request("http://localhost/api/dialer/diagnostics", { method: "POST", body: JSON.stringify({ intentId, generation: 2, toneStop: "answer", audioState: "suspended", sdkState: "active", action: "skip", pollStop: "failure-budget" }) }));
  expect(ok.status).toBe(204);
  expect(info).toHaveBeenCalledOnce();
  const logged = String(info.mock.calls[0][0]);
  expect(logged).toContain("dialer_diagnostic");
  expect(logged).not.toContain("+1202");
  expect(logged).not.toContain("token");
  info.mockRestore();
});
