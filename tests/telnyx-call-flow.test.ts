import { generateKeyPairSync } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ queries: [] as string[], values: [] as unknown[], attempts: 0, lease: false, failLock: false, intent: null as Record<string, unknown> | null, status: null as Record<string, unknown> | null }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    profile: { findUnique: async () => ({ id: "rep", role: "sales_rep" }) },
    lead: { findFirst: async () => ({ id: "lead-1", phone: "+12025550199" }) },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      state.queries.push(sql);
      if (sql.includes('AS "leadId"')) return state.status ? [state.status] : [];
      return sql.includes("call_intent_leases") && state.lease ? [{ userId: "other-rep" }] : [];
    },
    $executeRaw: async (strings: TemplateStringsArray) => { state.queries.push(strings.join(" ")); return 0; },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(" ");
        state.queries.push(sql);
        state.values.push(...values);
        if (sql.includes("pg_advisory_xact_lock")) throw Object.assign(new Error("Failed to deserialize column of type void"), { code: "P2010" });
        if (sql.includes("AS attempts")) return [{ attempts: state.attempts }];
        if (sql.includes("AS now")) return [{ now: new Date("2026-10-11T18:00:00.000Z") }];
        if (sql.includes("INSERT INTO call_intents")) return [{ id: "11111111-1111-4111-8111-111111111111" }];
        if (sql.includes("FROM call_intents")) return state.intent ? [state.intent] : [];
        return [];
      },
      $executeRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ");
        state.queries.push(sql);
        if (state.failLock && sql.includes("pg_advisory_xact_lock")) throw Object.assign(new Error("Failed to deserialize column of type void"), { code: "P2010" });
        return 1;
      },
      profile: { findUnique: async () => ({ id: "rep", role: "sales_rep" }) },
      lead: { findFirst: async () => ({ id: "lead-1", phone: "+12025550199" }) },
      callIntentLease: { findFirst: async () => (state.lease ? { intentId: "existing" } : null), deleteMany: async () => ({ count: 0 }) },
    }),
  },
}));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: vi.fn(async () => ({ id: "rep", role: "sales_rep" })) }));

import { voiceProvider } from "@/lib/voice/provider";
import { issueTelnyxCallIntent, TelnyxFlowError } from "@/lib/telnyx/call-intents";
import { reconcileTelnyxCallIntent } from "@/lib/telnyx/call-lifecycle";
import { ownedTelnyxNumbers, ownedTelnyxNumber } from "@/lib/telnyx/numbers";
import { POST as issue } from "@/app/api/dialer/intents/route";
import { GET as numbers } from "@/app/api/dialer/numbers/route";
import { GET as token } from "@/app/api/telnyx/token/route";

const publicKey = Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
const phoneId = "1293384261075731499";
const number = { id: phoneId, record_type: "phone_number", phone_number: "+12025550101", status: "active", connection_id: "1293384261075731499", country_iso_alpha2: "US", tags: [], phone_number_type: "local" };

function enable() {
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_PUBLIC_KEY", publicKey);
  vi.stubEnv("TELNYX_CONNECTION_ID", "1293384261075731499");
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "2293384261075731401");
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  state.queries = [];
  state.values = [];
  state.attempts = 0;
  state.lease = false;
  state.failLock = false;
  state.intent = null;
  state.status = null;
  vi.stubGlobal("fetch", vi.fn());
});

it("defaults to Twilio and treats an explicit typo as invalid", () => {
  expect(voiceProvider()).toBe("twilio");
  vi.stubEnv("VOICE_PROVIDER", "twilio");
  expect(voiceProvider()).toBe("twilio");
  vi.stubEnv("VOICE_PROVIDER", "Telnyx");
  expect(voiceProvider()).toBe("invalid");
});

it("refuses outbound calling when the call control app is missing, malformed, or the credential connection", async () => {
  enable();
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "");
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId })).rejects.toMatchObject({ code: "misconfigured" });
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "12");
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId })).rejects.toMatchObject({ code: "misconfigured" });
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "1293384261075731499");
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId })).rejects.toMatchObject({ code: "misconfigured" });
  expect(fetch).not.toHaveBeenCalled();
  expect(state.queries).toEqual([]);
});

it("does not issue a Telnyx intent or touch the database before the review SQL is activated", async () => {
  enable();
  vi.stubEnv("TELNYX_SCHEMA_READY", "false");
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId })).rejects.toMatchObject({ code: "schema_inactive" });
  expect(state.queries).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses Twilio PN SIDs as Telnyx caller ids", async () => {
  enable();
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: "PN" + "1".repeat(32) })).rejects.toBeInstanceOf(TelnyxFlowError);
  expect(fetch).not.toHaveBeenCalled();
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intents"))).toBe(false);
});

it("issues the same authorized caller after the old daily count and does not query a cap", async () => {
  enable();
  state.attempts = 25;
  vi.stubEnv("TELNYX_DAILY_ATTEMPT_CAP", "1");
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const issued = await issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId });
  expect(issued.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.queries.some(sql => sql.includes("pg_advisory_xact_lock"))).toBe(true);
  expect(state.queries.some(sql => sql.includes("AS attempts"))).toBe(false);
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intents"))).toBe(true);
  expect(state.queries.join("\n")).not.toMatch(/date_trunc\('day'/);
});

it("requires an explicit timezone and does not assume UTC", async () => {
  enable();
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "");
  await expect(issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId })).rejects.toMatchObject({ code: "misconfigured" });
  expect(fetch).not.toHaveBeenCalled();
});

it("lists only active numbers on the configured connection and keeps their Telnyx ids", async () => {
  enable();
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes(`/phone_numbers/${phoneId}`)) return Response.json({ data: number });
    return Response.json({
      data: [number, { ...number, id: "99887766", status: "purchase-pending" }, { ...number, id: "88776655", connection_id: "555" }, { ...number, id: "PN" + "3".repeat(32) }],
      meta: { total_pages: 1, page_number: 1, page_size: 50, total_results: 4 },
    });
  });
  const page = await ownedTelnyxNumbers(0);
  expect(page.numbers).toEqual([{ sid: phoneId, phoneNumber: "+12025550101", friendlyName: "+12025550101" }]);
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("/v2/phone_numbers?");
  expect(String(vi.mocked(fetch).mock.calls[0][0])).not.toMatch(/https?:\/\/(?!api\.telnyx\.com)/);
  const owned = await ownedTelnyxNumber(phoneId);
  expect(owned).toMatchObject({ id: phoneId, phoneNumber: "+12025550101" });
});

it("refuses a second actor while the shared telephony credential has a lease", async () => {
  enable();
  state.lease = true;
  const response = await token();
  expect(response.status).toBe(409);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the API key off the browser token response", async () => {
  enable();
  vi.mocked(fetch).mockResolvedValue(new Response("header.payload.signature", { status: 201, headers: { "content-type": "text/plain" } }));
  const response = await token();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.token).toBe("header.payload.signature");
  expect(body.provider).toBe("telnyx");
  expect(body.parkDestination).toBe("sip:crm-park@sip.telnyx.com");
  expect(JSON.stringify(body)).not.toContain("synthetic-server-key");
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe("https://api.telnyx.com/v2/telephony_credentials/cred-123/token");
});

it("serves Twilio inventory when the provider is unset", async () => {
  const response = await numbers(new Request("https://crm.test/api/dialer/numbers"));
  expect([503, 502]).toContain(response.status);
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects a PN caller id on the Telnyx intent route", async () => {
  enable();
  const response = await issue(new Request("https://crm.test/api/dialer/intents", { method: "POST", body: JSON.stringify({ leadId: "lead-1", callerIdSid: "PN" + "1".repeat(32) }) }));
  expect(response.status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it("does not release a bound lease when the active-call list omits the leg", async () => {
  enable();
  state.intent = { id: "11111111-1111-4111-8111-111111111111", userId: "rep", leadId: "lead-1", state: "bound", callerNumber: "+12025550101", destination: "+12025550199", parentControlId: "v3:ParentControlIdValue0001", childControlId: "v3:ChildControlIdValue00001", parentStatus: "in-progress", childStatus: "in-progress", finishedAt: null };
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: [], meta: { total_items: 0 } }));
  const result = await reconcileTelnyxCallIntent("rep", "11111111-1111-4111-8111-111111111111");
  expect(result).toBe("held");
  expect(state.queries.join("\n")).not.toMatch(/DELETE FROM call_intent_leases/);
});

function postIntent() {
  return issue(new Request("https://crm.test/api/dialer/intents", { method: "POST", body: JSON.stringify({ leadId: "lead-1", callerIdSid: phoneId }) }));
}

it("issues a Telnyx intent after the void advisory lock runs through executeRaw", async () => {
  enable();
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const issued = await issueTelnyxCallIntent("rep", { leadId: "lead-1", callerIdSid: phoneId });
  expect(issued.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.values).toContain(issued.id);
  const locks = state.queries.filter(sql => sql.includes("pg_advisory_xact_lock"));
  expect(locks).toEqual([expect.stringContaining("hashtextextended")]);
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intents"))).toBe(true);
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intent_leases"))).toBe(true);
});

it("issues through the intent route when the old daily cap env is still set", async () => {
  enable();
  state.attempts = 25;
  vi.stubEnv("TELNYX_DAILY_ATTEMPT_CAP", "20");
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const response = await postIntent();
  expect(response.status).toBe(201);
  const body = await response.json();
  expect(body.callingAvailable).toBe(true);
  expect(body.recording).toBe("do-not-record");
  expect(body).not.toHaveProperty("cap");
  expect(state.queries.some(sql => sql.includes("AS attempts"))).toBe(false);
});

it("issues a fresh manual intent without consulting recent call history", async () => {
  enable();
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const response = await postIntent();
  expect(response.status).toBe(201);
  expect((await response.json()).intent.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.queries.some(sql => /\bFROM\s+calls\b/i.test(sql))).toBe(false);
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intent_leases"))).toBe(true);
});

it("names a pre-insert configuration refusal as not issued", async () => {
  enable();
  vi.stubEnv("TELNYX_SCHEMA_READY", "false");
  const response = await postIntent();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ issued: false, reason: "schema_inactive" });
  expect(state.queries).toEqual([]);
});

it("returns the existing lease when issuance is reserved", async () => {
  enable();
  state.lease = true;
  state.status = {
    id: "11111111-1111-4111-8111-111111111111", leadId: "lead-1", state: "issued",
    expiresAt: new Date("2026-10-13T00:01:00.000Z"), parentStatus: null, childStatus: null,
    finishedAt: null, childControlId: null, leaseId: "11111111-1111-4111-8111-111111111111",
  };
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const response = await postIntent();
  expect(response.status).toBe(409);
  const body = await response.json();
  expect(body).toMatchObject({
    issued: false, reason: "reserved",
    intent: { id: "11111111-1111-4111-8111-111111111111", locked: true, state: "issued", recording: "do-not-record" },
  });
  expect(state.queries.some(sql => sql.includes("INSERT INTO call_intents"))).toBe(false);
});

it("stays unknown when a reserved lease cannot be read back", async () => {
  enable();
  state.lease = true;
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const response = await postIntent();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Call reservation unavailable" });
});

it("does not treat a database failure during the lock as proof the intent was absent", async () => {
  enable();
  state.failLock = true;
  vi.mocked(fetch).mockResolvedValue(Response.json({ data: number }));
  const response = await postIntent();
  expect(response.status).toBe(503);
  const body = await response.json();
  expect(body).toEqual({ error: "Call reservation unavailable" });
  expect(body).not.toHaveProperty("issued");
});
