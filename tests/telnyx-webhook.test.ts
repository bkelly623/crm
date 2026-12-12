import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ queries: [] as string[], attempts: 0, eventIds: new Set<string>(), intent: null as Record<string, unknown> | null }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ");
        db.queries.push(sql);
        if (sql.includes("AS attempts")) return [{ attempts: db.attempts }];
        if (sql.includes("AS now")) return [{ now: new Date("2026-10-11T18:00:00.000Z") }];
        if (sql.includes("telnyx_webhook_events") && sql.includes("RETURNING")) {
          const id = String(sql);
          return db.eventIds.has(id) ? [] : [{ id: "recorded" }];
        }
        if (sql.includes("FROM call_intents") && sql.includes("provider = 'telnyx'")) return db.intent ? [db.intent] : [];
        if (sql.includes("RETURNING")) return [{ id: "11111111-1111-4111-8111-111111111111" }];
        return [];
      },
      $executeRaw: async (strings: TemplateStringsArray) => { db.queries.push(strings.join(" ")); return 1; },
      profile: { findUnique: async () => ({ id: "rep", role: "sales_rep" }) },
      lead: { findFirst: async () => ({ id: "lead-1", phone: "+12025550199", segment: "active", sdrStatus: "no_contact" }) },
      callIntentLease: { findFirst: async () => null, deleteMany: async () => ({ count: 1 }) },
    }),
    profile: { findUnique: async () => ({ id: "rep", role: "sales_rep" }) },
    lead: { findFirst: async () => ({ id: "lead-1", phone: "+12025550199", segment: "active", sdrStatus: "no_contact" }) },
  },
}));

import { authenticateTelnyxWebhook } from "@/lib/telnyx/webhook";
import { handleTelnyxVoiceWebhook } from "@/lib/telnyx/voice-webhook";
import { mapHangupCause, pstnDialBody } from "@/lib/telnyx/commands";

const keys = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(keys.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
const intentId = "11111111-1111-4111-8111-111111111111";
const controlId = "v3:MdI91X4lWFEs7IgbBEOT9M4AigoY08M0WWZFISt1Yw2axZ_IiE4pqg";

function signed(body: unknown, options: { timestamp?: string; signature?: string; tamper?: boolean } = {}) {
  const payload = JSON.stringify(body);
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = options.signature ?? sign(null, Buffer.from(`${timestamp}|${payload}`), keys.privateKey).toString("base64");
  return new Request("https://crm.example.test/api/telnyx/voice", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": timestamp,
      "telnyx-signature-ed25519": options.tamper ? signature.slice(0, -2) + "AA" : signature,
    },
    body: payload,
  });
}

const initiated = (direction: "incoming" | "outgoing", extra: Record<string, unknown> = {}) => ({
  data: {
    record_type: "event",
    event_type: "call.initiated",
    id: "22222222-2222-4222-8222-222222222222",
    occurred_at: "2026-10-11T18:00:00.000Z",
    payload: {
      call_control_id: controlId,
      connection_id: "1293384261075731499",
      call_leg_id: "2dc6fc34-f9e0-11ea-b68e-02420a0f7768",
      call_session_id: "2dc1b3c8-f9e0-11ea-bc5a-02420a0f7768",
      direction,
      state: "parked",
      from: "sip:gencred@sip.telnyx.com",
      to: direction === "incoming" ? "+12025550123" : "sip:crm-park@sip.telnyx.com",
      custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
      ...extra,
    },
  },
  meta: { attempt: 1, delivered_to: "https://crm.example.test/api/telnyx/voice" },
});

beforeEach(() => {
  vi.clearAllMocks();
  db.queries = [];
  db.attempts = 0;
  db.eventIds = new Set();
  db.intent = null;
  vi.stubEnv("TELNYX_PUBLIC_KEY", publicKey);
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_CONNECTION_ID", "1293384261075731499");
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "2293384261075731401");
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
});

it("rejects a missing or bad Ed25519 signature before any command", async () => {
  const hangup = vi.fn();
  expect((await authenticateTelnyxWebhook(signed(initiated("outgoing"), { signature: "" }))).ok).toBe(false);
  const response = await handleTelnyxVoiceWebhook(signed(initiated("incoming"), { tamper: true }), { hangup, dial: vi.fn() });
  expect(response.status).toBe(403);
  expect(hangup).not.toHaveBeenCalled();
});

it("rejects a replayed timestamp", async () => {
  const stale = String(Math.floor(Date.now() / 1000) - 301);
  const result = await authenticateTelnyxWebhook(signed(initiated("outgoing"), { timestamp: stale }));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.status).toBe(403);
});

it("explicitly hangs up inbound calls instead of acknowledging them without a command", async () => {
  const hangup = vi.fn(async () => undefined);
  const dial = vi.fn();
  const response = await handleTelnyxVoiceWebhook(signed(initiated("incoming", { state: "ringing", custom_headers: [] })), { hangup, dial });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ disposition: "inbound_blocked_pending_configuration" });
  expect(hangup).toHaveBeenCalledWith(controlId, "22222222-2222-4222-8222-222222222222");
  expect(dial).not.toHaveBeenCalled();
  expect(db.queries.join("\n")).not.toMatch(/parent_call_sid|twilio_call_sid/);
});

it("rejects an inbound event that arrives on the call control app", async () => {
  const hangup = vi.fn();
  const response = await handleTelnyxVoiceWebhook(signed(initiated("incoming", { state: "ringing", connection_id: "2293384261075731401", custom_headers: [] })), { hangup, dial: vi.fn() });
  expect(response.status).toBe(422);
  expect(hangup).not.toHaveBeenCalled();
});

it("dials the stored destination with recording omitted and bridge_intent off", () => {
  const body = pstnDialBody({
    connectionId: "2293384261075731401",
    to: "+12025550199",
    from: "+12025550101",
    linkTo: controlId,
    webhookUrl: "https://crm.example.test/api/telnyx/voice",
    intentId,
  });
  expect(body.connection_id).toBe("2293384261075731401");
  expect(body.to).toBe("+12025550199");
  expect(body.bridge_intent).toBe(false);
  expect(body.bridge_on_answer).toBe(true);
  expect(body.link_to).toBe(controlId);
  expect(body.command_id).toBe(intentId);
  expect(body).not.toHaveProperty("record");
  expect(JSON.stringify(body)).not.toMatch(/CA[0-9a-fA-F]{32}|PN[0-9a-fA-F]{32}/);
});

it("maps official hangup causes onto existing terminal statuses and fails closed on unknown causes", () => {
  expect(mapHangupCause("normal_clearing")).toBe("completed");
  expect(mapHangupCause("user_busy")).toBe("busy");
  expect(mapHangupCause("call_rejected")).toBe("busy");
  expect(mapHangupCause("no_answer")).toBe("no-answer");
  expect(mapHangupCause("timeout")).toBe("no-answer");
  expect(mapHangupCause("originator_cancel")).toBe("canceled");
  expect(mapHangupCause("time_limit")).toBe("completed");
  expect(mapHangupCause("not_found")).toBe("failed");
  expect(mapHangupCause("unspecified")).toBe("failed");
  expect(mapHangupCause("carrier_secret_cause")).toBe("failed");
});

it("does not accept SMS events on the voice webhook", async () => {
  const hangup = vi.fn();
  const response = await handleTelnyxVoiceWebhook(signed({ data: { record_type: "event", event_type: "message.received", id: "33333333-3333-4333-8333-333333333333", payload: {} } }), { hangup, dial: vi.fn() });
  expect(response.status).toBe(422);
  expect(hangup).not.toHaveBeenCalled();
});
