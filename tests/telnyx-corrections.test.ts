import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({
  queries: [] as string[],
  events: new Set<string>(),
  calls: 0,
  dialed: 0,
  leases: 1,
  eligible: true,
  intent: null as Record<string, unknown> | null,
  status: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => query(strings.join(" "), values),
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => execute(strings.join(" "), values),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => query(strings.join(" "), values),
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => execute(strings.join(" "), values),
      profile: { findUnique: async () => ({ id: "11111111-1111-4111-8111-111111111111", role: "sales_rep" }) },
      lead: { findFirst: async () => db.eligible ? { id: "lead-1", phone: "+12025550199", segment: "active", sdrStatus: "no_contact" } : null },
    }),
  },
}));

function query(sql: string, values: unknown[]) {
  db.queries.push(sql);
  if (sql.includes("AS \"childControlId\"") && sql.includes("LEFT JOIN")) return db.status ? [db.status] : [];
  if (sql.includes("INSERT INTO telnyx_webhook_events")) {
    const id = String(values[0]);
    if (db.events.has(id)) return [];
    db.events.add(id);
    return [{ id }];
  }
  if (sql.includes("FROM telnyx_webhook_events")) return db.events.has(String(values[0])) ? [{ id: values[0] }] : [];
  if (sql.includes("telnyx_dispatch_state = 'claimed'")) {
    if (db.intent?.state === "bound" && db.intent.dispatchState == null) {
      db.intent.dispatchState = "claimed";
      return [{ id: db.intent.id }];
    }
    return [];
  }
  if (sql.includes("telnyx_dispatch_state = 'accepted'")) {
    if (db.intent && (db.intent.dispatchState === "claimed" || db.intent.dispatchState === "uncertain")) {
      db.intent.dispatchState = "accepted";
      db.intent.childControlId = values.find(value => typeof value === "string" && value.startsWith("v3:Child"));
      db.intent.childLegId = values.find(value => typeof value === "string" && value.includes("-"));
      return [{ id: db.intent.id }];
    }
    return [];
  }
  if (sql.includes("SET state = 'bound'")) {
    if (db.intent?.state !== "issued" || !db.leases) return [];
    db.intent.state = "bound";
    db.intent.parentControlId = values.find(value => typeof value === "string" && value.startsWith("v3:"));
    db.intent.sessionId = values.find(value => typeof value === "string" && value.includes("-"));
    return [{ id: db.intent.id, destination: db.intent.destination, callerNumber: db.intent.callerNumber }];
  }
  if (sql.includes("exact-parent-leg")) {
    const [controlId, sessionId, legId, connectionId] = values;
    if (db.intent && db.intent.parentControlId === controlId && db.intent.sessionId === sessionId && db.intent.parentLegId === legId && connectionId === phoneId) return [{ id: db.intent.id }];
    return [];
  }
  if (sql.includes("FROM call_intents")) return db.intent ? [db.intent] : [];
  return [];
}
function execute(sql: string, values: unknown[]) {
  db.queries.push(sql);
  if (sql.includes("UPDATE calls SET")) return db.calls > 0 ? 1 : 0;
  if (sql.includes("INSERT INTO calls")) { db.calls += 1; return 1; }
  if (sql.includes("dialed_count")) { db.dialed += 1; return 1; }
  if (sql.includes("DELETE FROM call_intent_leases")) { db.leases = 0; return 1; }
  if (sql.includes("telnyx_dispatch_state") && db.intent) db.intent.dispatchState = values[0];
  if (sql.includes("parent_status") && db.intent) {
    db.intent.parentStatus = values[0];
    db.intent.childStatus = values[1];
  }
  return 1;
}

const twilioStatus = vi.hoisted(() => vi.fn(async () => ({ id: "twilio-intent", locked: false })));
vi.mock("@/lib/twilio/intent-status", () => ({ readIntentStatus: twilioStatus }));
import { handleTelnyxVoiceWebhook } from "@/lib/telnyx/voice-webhook";
import { readTelnyxIntentStatus } from "@/lib/telnyx/intent-status";
import { readVoiceIntentStatus } from "@/lib/voice/intent-status";
import { verifiedDialLeg } from "@/lib/telnyx/commands";

const keys = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(keys.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
const intentId = "11111111-1111-4111-8111-111111111111";
const parentId = "v3:ParentControlIdValue0001";
const childId = "v3:ChildControlIdValue00001";
const sessionId = "2dc1b3c8-f9e0-11ea-bc5a-02420a0f7768";
const parentLeg = "2dc6fc34-f9e0-11ea-b68e-02420a0f7768";
const childLeg = "3dc6fc34-f9e0-11ea-b68e-02420a0f7768";
const phoneId = "1293384261075731499";
const appId = "2293384261075731401";
const owned = "+12025550101";
const leadPhone = "+12025550199";
const ownerPhone = "+12025550123";

function signed(body: unknown) {
  const payload = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(`${timestamp}|${payload}`), keys.privateKey).toString("base64");
  return new Request("https://crm.example.test/api/telnyx/voice", {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": timestamp, "telnyx-signature-ed25519": signature },
    body: payload,
  });
}
function event(eventType: string, payload: Record<string, unknown>, id = "22222222-2222-4222-8222-222222222222") {
  return { data: { record_type: "event", event_type: eventType, id, occurred_at: "2026-10-11T18:00:00.000Z", payload }, meta: { attempt: 1 } };
}
function issued() {
  db.intent = {
    id: intentId, userId: "11111111-1111-4111-8111-111111111111", leadId: "lead-1", state: "issued",
    callerNumber: owned, destination: leadPhone, phoneNumberId: phoneId, parentControlId: null, childControlId: null,
    sessionId: null, childSessionId: null, parentLegId: null, childLegId: null, dispatchState: null, parentStatus: null, childStatus: null, finishedAt: null,
  };
}
function bound() {
  issued();
  Object.assign(db.intent!, { state: "bound", parentControlId: parentId, sessionId, childSessionId: sessionId, parentLegId: parentLeg, dispatchState: "accepted", childControlId: childId, childLegId: childLeg, parentStatus: "in-progress", childStatus: "in-progress" });
}
function enable() {
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_PUBLIC_KEY", publicKey);
  vi.stubEnv("TELNYX_CONNECTION_ID", phoneId);
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", appId);
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
}
const leg = { callControlId: childId, callLegId: childLeg, callSessionId: sessionId };

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  db.queries = []; db.events = new Set(); db.calls = 0; db.dialed = 0; db.leases = 1; db.eligible = true; db.intent = null; db.status = null;
  enable();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: phoneId, phone_number: owned, status: "active", connection_id: phoneId } })));
});

it("associates a headerless parent bridge only when control, session, leg, and credential connection match", async () => {
  bound();
  db.intent!.parentStatus = "ringing";
  db.intent!.childStatus = "ringing";
  const deps = { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() };
  const bridged = event("call.bridged", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "incoming", state: "bridging", from: "sip:gencred@sip.telnyx.com", to: "sip:crm-park@sip.telnyx.com",
  }, "77777777-7777-4777-8777-777777777777");
  expect((await handleTelnyxVoiceWebhook(signed(bridged), deps)).status).toBe(200);
  expect(db.intent!.parentStatus).toBe("in-progress");
  expect(deps.hangup).not.toHaveBeenCalled();
  const updates = () => db.queries.filter(sql => sql.includes("parent_status =")).length;
  const updated = updates();
  const wrongLeg = event("call.bridged", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "incoming", state: "bridging", to: "sip:crm-park@sip.telnyx.com",
  }, "88888888-8888-4888-8888-888888888888");
  expect((await handleTelnyxVoiceWebhook(signed(wrongLeg), deps)).status).toBe(422);
  const unknown = event("call.bridged", {
    call_control_id: "v3:UnknownControlIdValue0001", connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "incoming", state: "bridging", to: "sip:crm-park@sip.telnyx.com",
  }, "99999999-9999-4999-8999-999999999999");
  expect((await handleTelnyxVoiceWebhook(signed(unknown), deps)).status).toBe(422);
  const onApp = event("call.bridged", {
    call_control_id: parentId, connection_id: appId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "outgoing", state: "bridging", to: leadPhone,
  }, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab");
  expect((await handleTelnyxVoiceWebhook(signed(onApp), deps)).status).toBe(422);
  expect((await handleTelnyxVoiceWebhook(signed(bridged), deps)).status).toBe(200);
  expect(updates()).toBe(updated);
  const childBridge = event("call.bridged", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  }, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc");
  expect((await handleTelnyxVoiceWebhook(signed(childBridge), deps)).status).toBe(200);
  expect(deps.hangup).not.toHaveBeenCalled();
});

it("does not hang up a webhook before the connection check", async () => {
  const hangup = vi.fn();
  const body = event("call.initiated", { call_control_id: parentId, connection_id: "555", direction: "incoming", state: "parked", from: leadPhone, to: owned });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(422);
  expect(hangup).not.toHaveBeenCalled();
});

it("treats a parked browser leg as the parent even when its direction is incoming", async () => {
  issued();
  const hangup = vi.fn();
  const dial = vi.fn(async (_body: { to: string; from: string; bridge_intent: boolean; link_to: string; command_id: string; record?: unknown }, _session: string) => leg);
  const body = event("call.initiated", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "incoming", state: "parked", from: "sip:gencred@sip.telnyx.com", to: "sip:crm-park@sip.telnyx.com",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ dispatch: "accepted" });
  expect(hangup).not.toHaveBeenCalled();
  expect(dial).toHaveBeenCalledOnce();
  expect(dial.mock.calls[0][0]).toMatchObject({ connection_id: appId, to: leadPhone, from: owned, bridge_intent: false, link_to: parentId, command_id: intentId });
  expect(dial.mock.calls[0][0]).not.toHaveProperty("record");
});

it("dials the stored lead when a parked call.initiated uses the official phone-number to field", async () => {
  issued();
  const dial = vi.fn(async (_body: { to: string; from: string; link_to: string }, _parent: string) => leg);
  const hangup = vi.fn();
  const body = event("call.initiated", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "outgoing", state: "parked", from: owned, to: "+10987654321",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(200);
  expect(hangup).not.toHaveBeenCalled();
  expect(dial.mock.calls[0][0]).toMatchObject({ to: leadPhone, from: owned, link_to: parentId });
});

it("does not dial when the lead is no longer eligible at dispatch", async () => {
  issued();
  db.eligible = false;
  const dial = vi.fn();
  const hangup = vi.fn(async () => undefined);
  const body = event("call.initiated", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "outgoing", state: "parked", to: "sip:crm-park@sip.telnyx.com",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(await response.json()).toMatchObject({ disposition: "revoked" });
  expect(dial).not.toHaveBeenCalled();
  expect(hangup).toHaveBeenCalledWith(parentId, "22222222-2222-4222-8222-222222222222");
  expect(db.intent?.state).toBe("issued");
});

it("does not ack a dial whose response was lost, and does not dial again on retry", async () => {
  issued();
  const dial = vi.fn(async (_body: unknown, _session: string): Promise<typeof leg> => { throw Object.assign(new Error("uncertain"), { name: "TelnyxFlowError", code: "uncertain" }); });
  const first = event("call.initiated", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "outgoing", state: "parked", to: "sip:crm-park@sip.telnyx.com",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(first), { hangup: vi.fn(), dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(503);
  expect(db.events.size).toBe(0);
  expect(db.intent?.dispatchState).toBe("uncertain");
  dial.mockResolvedValue(leg);
  const retry = await handleTelnyxVoiceWebhook(signed(first), { hangup: vi.fn(), dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(retry.status).toBe(503);
  expect(dial).toHaveBeenCalledOnce();
});

it("rejects a child event whose session does not match the dial response", async () => {
  bound();
  const body = event("call.answered", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(422);
  expect(db.queries.join("\n")).not.toMatch(/UPDATE calls SET/);
  db.intent!.childSessionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const parentSession = event("call.answered", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  }, "55555555-5555-4555-8555-555555555555");
  expect((await handleTelnyxVoiceWebhook(signed(parentSession), { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() })).status).toBe(422);
  const childSession = event("call.answered", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  }, "66666666-6666-4666-8666-666666666666");
  expect((await handleTelnyxVoiceWebhook(signed(childSession), { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() })).status).toBe(200);
});

it("updates the calls row on a later child event and increments the dial counter once", async () => {
  bound();
  const child = (eventType: string, id: string, extra: Record<string, unknown> = {}) => event(eventType, {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"), ...extra,
  }, id);
  const deps = { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() };
  expect((await handleTelnyxVoiceWebhook(signed(child("call.initiated", "33333333-3333-4333-8333-333333333333")), deps)).status).toBe(200);
  expect((await handleTelnyxVoiceWebhook(signed(child("call.hangup", "44444444-4444-4444-8444-444444444444", { hangup_cause: "normal_clearing", call_duration: 12 })), deps)).status).toBe(200);
  expect(db.calls).toBe(1);
  expect(db.dialed).toBe(1);
});

it("hangs up the child when the browser parent ends, and keeps the lease if that command fails", async () => {
  bound();
  const hangup = vi.fn(async () => { throw new Error("uncertain"); });
  const body = event("call.hangup", {
    call_control_id: parentId, connection_id: phoneId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "incoming", state: "hangup", hangup_cause: "originator_cancel", to: "sip:crm-park@sip.telnyx.com",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(503);
  expect(hangup).toHaveBeenCalledWith(childId, "22222222-2222-4222-8222-222222222222");
  expect(db.leases).toBe(1);
});

it("hangs up the parent when the child is busy", async () => {
  bound();
  const hangup = vi.fn(async () => undefined);
  const body = event("call.hangup", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", hangup_cause: "user_busy", from: owned, to: leadPhone,
    client_state: Buffer.from(intentId).toString("base64"),
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup, dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(200);
  expect(hangup).toHaveBeenCalledWith(parentId, "22222222-2222-4222-8222-222222222222");
  expect(db.leases).toBe(1);
});

it("forwards only an owned configured number and blocks loops without recording", async () => {
  vi.stubEnv("TELNYX_INBOUND_FORWARD_ENABLED", "true");
  vi.stubEnv("TELNYX_INBOUND_FORWARD_TO", ownerPhone);
  vi.stubEnv("TELNYX_INBOUND_NUMBERS", owned);
  const transfer = vi.fn(async (_id: string, _body: { to: string; from: string; record?: unknown }) => undefined);
  const answer = vi.fn(async () => undefined);
  const hangup = vi.fn(async () => undefined);
  const inbound = (from: string, to: string) => event("call.initiated", {
    call_control_id: parentId, connection_id: phoneId, direction: "incoming", state: "ringing", from, to,
  });
  const forwarded = await handleTelnyxVoiceWebhook(signed(inbound(leadPhone, owned)), { hangup, dial: vi.fn(), answer, transfer, ownedByPhone: async phone => phone === owned ? { phoneNumber: owned } : null });
  expect(await forwarded.json()).toMatchObject({ disposition: "inbound_forwarded", recording: "do-not-record" });
  expect(answer).toHaveBeenCalledWith(parentId, "22222222-2222-4222-8222-222222222222:answer");
  expect(transfer.mock.calls[0][1]).toMatchObject({ to: ownerPhone, from: owned, command_id: "22222222-2222-4222-8222-222222222222:transfer" });
  expect(transfer.mock.calls[0][1]).not.toHaveProperty("record");
  const loop = await handleTelnyxVoiceWebhook(signed(inbound(ownerPhone, owned)), { hangup, dial: vi.fn(), answer, transfer, ownedByPhone: async () => ({ phoneNumber: owned }) });
  expect(await loop.json()).toMatchObject({ disposition: "inbound_loop_blocked" });
  expect(transfer).toHaveBeenCalledOnce();
});

it("reports a finished Telnyx call from its child control id when the Twilio SID is null", async () => {
  db.status = {
    id: intentId, leadId: "lead-1", state: "bound", expiresAt: new Date("2026-10-11T18:01:00.000Z"),
    parentStatus: "completed", childStatus: "completed", finishedAt: new Date("2026-10-11T18:02:00.000Z"),
    childControlId: childId, leaseId: null,
  };
  const status = await readTelnyxIntentStatus("11111111-1111-4111-8111-111111111111", intentId);
  expect(status).toMatchObject({ state: "terminal", canStartNewIntent: true, recording: "do-not-record", parentStatus: "completed", childStatus: "completed" });
});

it("recovers a live Telnyx lease on reload without reading a Twilio intent", async () => {
  db.status = {
    id: intentId, leadId: "lead-1", state: "bound", expiresAt: new Date("2026-10-11T18:01:00.000Z"),
    parentStatus: "in-progress", childStatus: "ringing", finishedAt: null, childControlId: childId, leaseId: intentId,
  };
  const status = await readVoiceIntentStatus("11111111-1111-4111-8111-111111111111");
  expect(status).toMatchObject({ id: intentId, locked: true, canStartNewIntent: false });
  expect(twilioStatus).not.toHaveBeenCalled();
});

it("rejects a parked leg that arrives on the call control app", async () => {
  issued();
  const dial = vi.fn();
  const body = event("call.initiated", {
    call_control_id: parentId, connection_id: appId, call_leg_id: parentLeg, call_session_id: sessionId,
    direction: "outgoing", state: "parked", to: "sip:crm-park@sip.telnyx.com",
    custom_headers: [{ header_name: "X-CRM-Intent-Id", header_value: intentId }],
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup: vi.fn(), dial, transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(422);
  expect(dial).not.toHaveBeenCalled();
});

it("rejects a child event that uses the browser credential connection", async () => {
  bound();
  const body = event("call.answered", {
    call_control_id: childId, connection_id: phoneId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  });
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(422);
  expect(db.events.size).toBe(0);
});

it("leaves an early child event retriable until the dial response is stored", async () => {
  issued();
  Object.assign(db.intent!, { state: "bound", parentControlId: parentId, sessionId, parentLegId: parentLeg, dispatchState: "claimed", parentStatus: "initiated" });
  const body = event("call.initiated", {
    call_control_id: childId, connection_id: appId, call_leg_id: childLeg, call_session_id: sessionId,
    direction: "outgoing", from: owned, to: leadPhone, client_state: Buffer.from(intentId).toString("base64"),
  }, "77777777-7777-4777-8777-777777777777");
  const response = await handleTelnyxVoiceWebhook(signed(body), { hangup: vi.fn(), dial: vi.fn(), transfer: vi.fn(), ownedByPhone: vi.fn() });
  expect(response.status).toBe(503);
  expect(db.events.size).toBe(0);
  expect(db.intent?.childControlId ?? null).toBeNull();
});

it("accepts a dial response whose session differs from the parent and whose is_alive is true", () => {
  const childSession = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  expect(verifiedDialLeg({ data: { call_control_id: childId, call_leg_id: childLeg, call_session_id: childSession, is_alive: true } }, parentId)).toEqual({
    callControlId: childId, callLegId: childLeg, callSessionId: childSession,
  });
  expect(() => verifiedDialLeg({ data: { call_control_id: parentId, call_leg_id: childLeg, call_session_id: childSession, is_alive: false } }, parentId)).toThrow();
});
