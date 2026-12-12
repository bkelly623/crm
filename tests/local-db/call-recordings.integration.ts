import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertLocalUrl } from "./guard";

// Every scenario runs in one interactive transaction on the guarded local staging
// database and is always rolled back. The app's prisma client is routed to that
// transaction; only the Telnyx HTTP edge is faked. Webhooks are really signed.
const h = vi.hoisted(() => ({
  tx: null as unknown as Prisma.TransactionClient,
  api: [] as { method: string; path: string; body: unknown }[],
  stored: new Map<string, { leg: string; session: string; control: string }>(),
  startStatus: [] as number[],
  deleteStatus: [] as number[],
  listModes: [] as ("ok" | "500" | "malformed" | "unfiltered")[],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, {
    get(_target, key: string) {
      if (key === "$transaction") return (fn: (tx: Prisma.TransactionClient) => unknown) => fn(h.tx);
      const value = (h.tx as unknown as Record<string, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(h.tx) : value;
    },
  }),
}));
vi.mock("@/lib/telnyx/http", () => ({
  telnyxFetch: async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    h.api.push({ method, path, body });
    if (method === "POST" && path.endsWith("/actions/record_start")) {
      const status = h.startStatus.shift() ?? 200;
      if (status === 200) {
        const control = decodeURIComponent(path.split("/")[2]);
        h.stored.set(randomUUID(), { control, leg: fixture.childLeg, session: fixture.childSession });
        return Response.json({ data: { result: "ok" } });
      }
      return Response.json({ errors: [{ code: "90034", title: "fixture" }] }, { status });
    }
    if (method === "POST") return Response.json({ data: { result: "ok" } });
    if (method === "GET" && path.startsWith("/recordings?")) {
      const query = new URLSearchParams(path.slice("/recordings?".length));
      const mode = h.listModes.shift() ?? "ok";
      if (mode === "500") return Response.json({ errors: [] }, { status: 500 });
      if (mode === "malformed") return Response.json({ data: [] });
      const all = [...h.stored].map(([id, r]) => ({ id, record_type: "recording", call_leg_id: r.leg, call_session_id: r.session, call_control_id: r.control, connection_id: APP, source: "call", download_urls: { mp3: "https://media.example.test/never-stored.mp3" } }));
      const other = { id: randomUUID(), record_type: "recording", call_leg_id: randomUUID(), call_session_id: randomUUID(), call_control_id: "v3:SomeoneElsesControlId00001", connection_id: APP, source: "call" };
      const data = mode === "unfiltered" ? [...all, other] : all.filter(r => r.call_leg_id === query.get("filter[call_leg_id]") && r.call_session_id === query.get("filter[call_session_id]")
        && r.call_control_id === query.get("filter[call_control_id]") && r.connection_id === query.get("filter[connection_id]"));
      return Response.json({ data, meta: { total_pages: data.length ? 1 : 0, page_number: 1 } });
    }
    if (method === "DELETE" && path.startsWith("/recordings/")) {
      const status = h.deleteStatus.shift() ?? 200;
      if (status === 200) h.stored.delete(path.split("/")[2]);
      return status === 200 ? Response.json({ data: {} }) : Response.json({ errors: [{ code: "10007" }] }, { status });
    }
    return Response.json({ errors: [] }, { status: 404 });
  },
}));

import { handleTelnyxVoiceWebhook } from "@/lib/telnyx/voice-webhook";
import { listLeadRecordings, playableRecording, readOwnedRecording, settleRecording, startOwnedRecording, stopOwnedRecording, sweepRecordings } from "@/lib/telnyx/recordings";

const CREDENTIAL = "1293384261075731499";
const APP = "2293384261075731400";
const keys = generateKeyPairSync("ed25519");
const fixture = {
  owner: randomUUID(), other: randomUUID(), manager: randomUUID(), lead: `rec-lead-${randomUUID()}`, otherLead: `rec-lead-${randomUUID()}`,
  intent: randomUUID(), parent: "v3:RecordingParentControl000001", child: "v3:RecordingChildControl0000001",
  parentLeg: randomUUID(), parentSession: randomUUID(), childLeg: randomUUID(), childSession: randomUUID(),
};
const owner = () => ({ id: fixture.owner, role: "sales_rep" });
const otherRep = () => ({ id: fixture.other, role: "sales_rep" });
const manager = () => ({ id: fixture.manager, role: "sales_manager" });
const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL!) });
afterAll(async () => { await db.$disconnect(); });

function statements(path: string) {
  const sql = readFileSync(path, "utf8").replace(/--.*$/gm, "");
  const out: string[] = []; let current = ""; let dollar = false;
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("$$", i)) { dollar = !dollar; current += "$$"; i++; continue; }
    if (sql[i] === ";" && !dollar) { out.push(current.trim()); current = ""; continue; }
    current += sql[i];
  }
  out.push(current.trim());
  return out.filter(s => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

beforeEach(() => {
  h.api = []; h.stored.clear(); h.startStatus = []; h.deleteStatus = []; h.listModes = [];
  for (const [key, value] of Object.entries({
    VOICE_PROVIDER: "telnyx", TELNYX_CALLING_ENABLED: "true", TELNYX_SCHEMA_READY: "true", TELNYX_CALL_PARKING_ENABLED: "true",
    TELNYX_RECORDING_SCHEMA_READY: "true", TELNYX_RECORDING_ENABLED: "true", TELNYX_API_KEY: "fixture-not-a-key",
    TELNYX_PUBLIC_KEY: Buffer.from(keys.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
    TELNYX_CONNECTION_ID: CREDENTIAL, TELNYX_CALL_CONTROL_APP_ID: APP, TELNYX_TELEPHONY_CREDENTIAL_ID: "fixture-credential",
    TELNYX_PARK_SIP_URI: "sip:crm-park@sip.telnyx.com", TELNYX_WEBHOOK_BASE_URL: "https://crm.example.test", TELNYX_ATTEMPT_TIMEZONE: "America/New_York",
  })) vi.stubEnv(key, value);
});

const rollback = new Error("rollback fixture");
async function scenario(run: () => Promise<void>) {
  await expect(db.$transaction(async tx => {
    h.tx = tx;
    const [identity] = await tx.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(identity.db).toBe("crm_local_staging");
    for (const file of ["docs/schema-drafts/telnyx-voice-review-only.sql", "docs/schema-drafts/call-recordings.sql"]) {
      for (const statement of statements(file)) await tx.$executeRawUnsafe(statement);
    }
    await tx.$executeRaw`INSERT INTO profiles (id, email, role) VALUES
      (${fixture.owner}::uuid, ${`${fixture.owner}@example.invalid`}, 'sales_rep'),
      (${fixture.other}::uuid, ${`${fixture.other}@example.invalid`}, 'sales_rep'),
      (${fixture.manager}::uuid, ${`${fixture.manager}@example.invalid`}, 'sales_manager')`;
    await tx.$executeRaw`INSERT INTO leads (id, business_name, phone, setter_id) VALUES
      (${fixture.lead}, 'Recording fixture', '+12025550199', ${fixture.owner}::uuid),
      (${fixture.otherLead}, 'Other rep fixture', '+12025550198', ${fixture.other}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO call_intents (id, user_id, lead_id, provider, account_sid, caller_id_sid, caller_number, destination,
        state, expires_at, telnyx_connection_id, telnyx_phone_number_id, telnyx_parent_call_control_id, telnyx_call_session_id,
        telnyx_parent_leg_id, telnyx_child_call_control_id, telnyx_child_leg_id, telnyx_child_call_session_id,
        telnyx_dispatch_state, parent_status, child_status)
      VALUES (${fixture.intent}::uuid, ${fixture.owner}::uuid, ${fixture.lead}, 'telnyx', NULL, NULL, '+12025550101', '+12025550199',
        'bound', clock_timestamp() + interval '1 minute', ${CREDENTIAL}, ${CREDENTIAL}, ${fixture.parent}, ${fixture.parentSession},
        ${fixture.parentLeg}, ${fixture.child}, ${fixture.childLeg}, ${fixture.childSession}, 'accepted', 'in-progress', 'ringing')`;
    await tx.$executeRaw`INSERT INTO call_intent_leases (intent_id, user_id, lead_id) VALUES (${fixture.intent}::uuid, ${fixture.owner}::uuid, ${fixture.lead})`;
    await run();
    throw rollback;
  }, { timeout: 60_000, maxWait: 10_000 })).rejects.toBe(rollback);
  const [after] = await db.$queryRaw<{ table: string | null; leads: number }[]>`
    SELECT to_regclass('public.call_recordings')::text AS table, (SELECT count(*)::int FROM leads WHERE id = ${fixture.lead}) AS leads`;
  expect(after).toEqual({ table: null, leads: 0 });
}

function signed(body: unknown, tamper = false) {
  const payload = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(`${timestamp}|${payload}`), keys.privateKey).toString("base64");
  return new Request("https://crm.example.test/api/telnyx/voice", {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": timestamp, "telnyx-signature-ed25519": tamper ? signature.slice(0, -4) + "AAA=" : signature },
    body: payload,
  });
}
const T0 = Date.now() - 20 * 60_000;
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const clientState = (id = fixture.intent) => Buffer.from(id, "utf8").toString("base64");
const childEvent = (type: string, seconds: number, extra: Record<string, unknown> = {}, id = randomUUID()) => ({
  data: { record_type: "event", event_type: type, id, occurred_at: at(seconds), payload: {
    call_control_id: fixture.child, connection_id: APP, call_leg_id: fixture.childLeg, call_session_id: fixture.childSession,
    client_state: clientState(), direction: "outgoing", ...extra } },
});
const saved = (seconds: number, extra: Record<string, unknown> = {}, id = randomUUID()) => ({
  data: { record_type: "event", event_type: "call.recording.saved", id, occurred_at: at(seconds), payload: {
    connection_id: APP, call_leg_id: fixture.childLeg, call_session_id: fixture.childSession, client_state: clientState(),
    recording_started_at: at(5), recording_ended_at: at(seconds), channels: "dual",
    recording_urls: { mp3: "https://media.example.test/presigned.mp3" }, public_recording_urls: {}, ...extra } },
});
async function deliver(body: unknown, tamper = false) {
  const response = await handleTelnyxVoiceWebhook(signed(body, tamper));
  return response.status;
}
async function row() {
  const [value] = await h.tx.$queryRaw<{ id: string; command: string; retention: string; providerId: string | null; connectedMs: number | null; attempts: number; absentChecks: number; lastError: string | null; savedAt: Date | null; settledAt: Date | null; due: boolean }[]>`
    SELECT id::text AS id, command_state AS command, retention, provider_recording_id AS "providerId", connected_ms AS "connectedMs",
      attempts, absent_checks AS "absentChecks", last_error AS "lastError", saved_at AS "savedAt", settled_at AS "settledAt", next_attempt_at <= clock_timestamp() AS due
    FROM call_recordings WHERE intent_id = ${fixture.intent}::uuid`;
  return value;
}
const calls = (method: string, fragment: string) => h.api.filter(c => c.method === method && c.path.includes(fragment));
async function answerAndRecord() {
  expect(await deliver(childEvent("call.answered", 0))).toBe(200);
  const started = await startOwnedRecording(owner(), fixture.intent, fixture.lead);
  expect(started).toEqual({ ok: true, view: { state: "recording" } });
  return row();
}

it("starts only on the owner's connected recipient leg, once, with the documented body", async () => {
  await scenario(async () => {
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: false, reason: "ineligible" });
    expect(await deliver(childEvent("call.initiated", -20))).toBe(200);
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: false, reason: "ineligible" });
    expect(await deliver(childEvent("call.answered", 0))).toBe(200);
    expect(await startOwnedRecording(otherRep(), fixture.intent, fixture.lead)).toEqual({ ok: false, reason: "absent" });
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.otherLead)).toEqual({ ok: false, reason: "absent" });
    expect(calls("POST", "record_start")).toHaveLength(0);
    expect(await row()).toBeUndefined();
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "recording" } });
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "recording" } });
    const recording = await row();
    expect(calls("POST", "record_start")).toEqual([{ method: "POST", path: `/calls/${encodeURIComponent(fixture.child)}/actions/record_start`,
      body: { format: "mp3", channels: "dual", recording_track: "both", command_id: recording.id } }]);
    expect(await readOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "recording" });
    expect(await readOwnedRecording(otherRep(), fixture.intent, fixture.lead)).toBeNull();
    expect(await stopOwnedRecording(otherRep(), fixture.intent, fixture.lead)).toBeNull();
    expect(await stopOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "stopped" });
    expect(await stopOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "stopped" });
    expect(calls("POST", "record_stop")).toEqual([{ method: "POST", path: `/calls/${encodeURIComponent(fixture.child)}/actions/record_stop`, body: { command_id: `${recording.id}:stop` } }]);
  });
});

it("an uncertain start retries with the same command id; a rejected start is final and never re-sent", async () => {
  await scenario(async () => {
    expect(await deliver(childEvent("call.answered", 0))).toBe(200);
    h.startStatus = [503];
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "start_uncertain" } });
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "recording" } });
    const ids = calls("POST", "record_start").map(c => (c.body as { command_id: string }).command_id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
    await h.tx.$executeRaw`DELETE FROM call_recordings WHERE intent_id = ${fixture.intent}::uuid`;
    h.api = []; h.startStatus = [422];
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "start_rejected" } });
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "start_rejected" } });
    expect(calls("POST", "record_start")).toHaveLength(1);
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    expect((await row()).retention).toBe("none");
  });
});

it("retains above 60s of recipient-connected time to the exact lead, with scoped playback, and ignores duplicate deliveries", async () => {
  await scenario(async () => {
    await answerAndRecord();
    const savedEvent = saved(61);
    expect(await deliver(childEvent("call.hangup", 61, { hangup_cause: "normal_clearing" }))).toBe(200);
    expect((await row()).retention).toBe("pending");
    expect(await deliver(savedEvent)).toBe(200);
    const kept = await row();
    expect(kept).toMatchObject({ retention: "retained", connectedMs: 61_000 });
    expect(kept.providerId).toBe([...h.stored.keys()][0]);
    expect(calls("DELETE", "/recordings/")).toHaveLength(0);
    const lists = calls("GET", "/recordings?").length;
    expect(await deliver(savedEvent)).toBe(200);
    expect(calls("GET", "/recordings?")).toHaveLength(lists);
    expect(await listLeadRecordings(owner(), fixture.lead)).toEqual([{ id: kept.id, at: expect.any(String), connectedSeconds: 61 }]);
    expect(await listLeadRecordings(manager(), fixture.lead)).toHaveLength(1);
    expect(await listLeadRecordings(otherRep(), fixture.lead)).toBeNull();
    expect(await listLeadRecordings(otherRep(), fixture.otherLead)).toEqual([]);
    expect(await playableRecording(owner(), kept.id)).toEqual({ providerId: kept.providerId });
    expect(await playableRecording(otherRep(), kept.id)).toBeNull();
    const stored = JSON.stringify(await h.tx.$queryRaw`SELECT * FROM call_recordings`);
    expect(stored).not.toContain("media.example.test");
  });
});

it("deletes at exactly 60s including the provider copy; later saved events do not delete again", async () => {
  await scenario(async () => {
    const recording = await answerAndRecord();
    expect(await deliver(childEvent("call.hangup", 60, { hangup_cause: "normal_clearing" }))).toBe(200);
    const event = saved(60);
    expect(await deliver(event)).toBe(200);
    expect(await row()).toMatchObject({ retention: "deleted", connectedMs: 60_000, providerId: null });
    expect(calls("DELETE", "/recordings/")).toHaveLength(1);
    expect(h.stored.size).toBe(0);
    expect(await deliver(event)).toBe(200);
    expect(await deliver(saved(70))).toBe(200);
    expect(calls("DELETE", "/recordings/")).toHaveLength(1);
    expect(await settleRecording(recording.id)).toBe("deleted");
    expect(await listLeadRecordings(owner(), fixture.lead)).toEqual([]);
    expect(await playableRecording(owner(), recording.id)).toBeNull();
  });
});

it("excludes ringing: 30s ringing + 45s connected is deleted", async () => {
  await scenario(async () => {
    expect(await deliver(childEvent("call.initiated", -30))).toBe(200);
    await answerAndRecord();
    expect(await deliver(saved(45))).toBe(200);
    expect((await row()).retention).toBe("pending");
    expect(await deliver(childEvent("call.hangup", 45, { hangup_cause: "normal_clearing" }))).toBe(200);
    expect(await row()).toMatchObject({ retention: "deleted", connectedMs: 45_000 });
    expect(h.stored.size).toBe(0);
  });
});

it("holds missing recipient duration pending instead of guessing, until the timing arrives", async () => {
  await scenario(async () => {
    const recording = await answerAndRecord();
    await h.tx.$executeRaw`UPDATE call_intents SET telnyx_child_answered_at = NULL WHERE id = ${fixture.intent}::uuid`;
    expect(await deliver(saved(30))).toBe(200);
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    await h.tx.$executeRaw`UPDATE call_recordings SET next_attempt_at = clock_timestamp() - interval '1 minute'`;
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { pending: 1 } });
    expect(await row()).toMatchObject({ retention: "pending", connectedMs: null, providerId: null });
    expect(calls("DELETE", "/recordings/")).toHaveLength(0);
    expect(calls("GET", "/recordings?")).toHaveLength(0);
    // The answer event arriving late (reordered) completes the decision.
    expect(await deliver(childEvent("call.answered", -60))).toBe(200);
    expect(await row()).toMatchObject({ retention: "retained", connectedMs: 90_000 });
    expect(await settleRecording(recording.id)).toBe("retained");
  });
});

it("retries a failed provider delete durably from the sweep until the provider copy is gone", async () => {
  await scenario(async () => {
    await answerAndRecord();
    h.deleteStatus = [500];
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    expect(await deliver(saved(30))).toBe(200);
    expect(await row()).toMatchObject({ retention: "delete_pending", attempts: 1, lastError: "delete_500", due: false });
    expect(h.stored.size).toBe(1);
    expect(await sweepRecordings()).toEqual({ claimed: 0, results: {} });
    await h.tx.$executeRaw`UPDATE call_recordings SET next_attempt_at = clock_timestamp() - interval '1 minute'`;
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { deleted: 1 } });
    expect(await row()).toMatchObject({ retention: "deleted", connectedMs: 30_000, lastError: null });
    expect(h.stored.size).toBe(0);
    expect(calls("DELETE", "/recordings/")).toHaveLength(2);
  });
});

it("rejects bad signatures, other legs, other connections and another intent's client_state without touching the row", async () => {
  await scenario(async () => {
    await answerAndRecord();
    expect(await deliver(saved(30), true)).toBe(403);
    expect(await deliver(saved(30, { call_leg_id: randomUUID() }))).toBe(422);
    expect(await deliver(saved(30, { call_session_id: randomUUID() }))).toBe(422);
    expect(await deliver(saved(30, { connection_id: CREDENTIAL }))).toBe(422);
    expect(await deliver(saved(30, { client_state: clientState(randomUUID()) }))).toBe(422);
    expect((await row()).savedAt).toBeNull();
    expect(calls("GET", "/recordings?")).toHaveLength(0);
    vi.stubEnv("TELNYX_RECORDING_SCHEMA_READY", "false");
    expect(await deliver(saved(30))).toBe(422);
  });
});

const makeDue = () => h.tx.$executeRaw`UPDATE call_recordings SET next_attempt_at = clock_timestamp() - interval '1 minute'`;

it("the retained CHECK rejects an unknown (NULL) connected duration and a short one", async () => {
  await scenario(async () => {
    const recording = await answerAndRecord();
    await h.tx.$executeRawUnsafe("SAVEPOINT retained_null");
    await expect(h.tx.$executeRaw`UPDATE call_recordings SET retention = 'retained', provider_recording_id = ${randomUUID()}, connected_ms = NULL, settled_at = clock_timestamp()
      WHERE id = ${recording.id}::uuid`).rejects.toThrow(/call_recordings_retained_shape/);
    await h.tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT retained_null");
    await expect(h.tx.$executeRaw`UPDATE call_recordings SET retention = 'retained', provider_recording_id = ${randomUUID()}, connected_ms = 60000, settled_at = clock_timestamp()
      WHERE id = ${recording.id}::uuid`).rejects.toThrow(/call_recordings_retained_shape/);
    await h.tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT retained_null");
    expect(await row()).toMatchObject({ retention: "pending", connectedMs: null });
  });
});

it("treats a saved recording as gone only after repeated validated empty listings; failed, malformed or unfiltered listings never count", async () => {
  await scenario(async () => {
    await answerAndRecord();
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    h.stored.clear();
    expect(await deliver(saved(30))).toBe(200);
    expect(await row()).toMatchObject({ retention: "delete_pending", absentChecks: 1, lastError: "not_listed" });
    for (const mode of ["500", "malformed", "unfiltered"] as const) {
      h.listModes = [mode];
      await makeDue();
      expect(await sweepRecordings()).toEqual({ claimed: 1, results: { delete_pending: 1 } });
      expect(await row()).toMatchObject({ retention: "delete_pending", absentChecks: 1, lastError: "list_uncertain" });
    }
    await makeDue();
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { delete_pending: 1 } });
    expect((await row()).absentChecks).toBe(2);
    await makeDue();
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { deleted: 1 } });
    expect(await row()).toMatchObject({ retention: "deleted", connectedMs: 30_000 });
    expect(calls("DELETE", "/recordings/")).toHaveLength(0);
    for (const call of calls("GET", "/recordings?")) {
      const query = new URLSearchParams(call.path.slice("/recordings?".length));
      expect([query.get("filter[call_leg_id]"), query.get("filter[call_session_id]"), query.get("filter[call_control_id]"), query.get("filter[connection_id]")])
        .toEqual([fixture.childLeg, fixture.childSession, fixture.child, APP]);
    }
  });
});

it("a listed recording found while absence is being checked is deleted, not declared gone", async () => {
  await scenario(async () => {
    await answerAndRecord();
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    const [id] = [...h.stored.keys()];
    const stored = h.stored.get(id)!;
    h.stored.clear();
    expect(await deliver(saved(30))).toBe(200);
    expect((await row()).absentChecks).toBe(1);
    h.stored.set(id, stored);
    await makeDue();
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { deleted: 1 } });
    expect(calls("DELETE", `/recordings/${id}`)).toHaveLength(1);
    expect(h.stored.size).toBe(0);
  });
});

it("a saved webhook arriving after the row settled as 'none' reopens it so the late recording is not orphaned", async () => {
  await scenario(async () => {
    const recording = await answerAndRecord();
    expect(await deliver(childEvent("call.hangup", 30, { hangup_cause: "normal_clearing" }))).toBe(200);
    expect((await row()).retention).toBe("pending");
    await h.tx.$executeRaw`UPDATE call_intents SET telnyx_child_answered_at = clock_timestamp() - interval '7 hours',
      telnyx_child_ended_at = clock_timestamp() - interval '7 hours' + interval '30 seconds' WHERE id = ${fixture.intent}::uuid`;
    const [late] = [...h.stored];
    h.stored.clear();
    await makeDue();
    expect(await sweepRecordings()).toEqual({ claimed: 1, results: { none: 1 } });
    expect(await row()).toMatchObject({ retention: "none", savedAt: null });
    expect((await row()).settledAt).not.toBeNull();
    h.stored.set(late[0], late[1]);
    expect(await deliver(saved(30))).toBe(200);
    expect(await row()).toMatchObject({ retention: "deleted", connectedMs: 30_000 });
    expect(calls("DELETE", `/recordings/${late[0]}`)).toHaveLength(1);
    expect(h.stored.size).toBe(0);
    expect(await settleRecording(recording.id)).toBe("deleted");
  });
});

it("downgrades a stale starting/stopping claim to uncertain by age, never auto-starts, and retries with the same command ids", async () => {
  await scenario(async () => {
    const recording = await answerAndRecord();
    expect(calls("POST", "record_start")).toHaveLength(1);
    await h.tx.$executeRaw`UPDATE call_recordings SET command_state = 'starting', updated_at = clock_timestamp() - interval '10 seconds'`;
    expect(await readOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "starting" });
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "starting" } });
    await h.tx.$executeRaw`UPDATE call_recordings SET updated_at = clock_timestamp() - interval '2 minutes'`;
    expect(await readOwnedRecording(otherRep(), fixture.intent, fixture.lead)).toBeNull();
    expect((await row()).command).toBe("starting");
    expect(await readOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "start_uncertain" });
    expect(await readOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "start_uncertain" });
    expect(calls("POST", "record_start")).toHaveLength(1);
    expect(await startOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ ok: true, view: { state: "recording" } });
    expect(calls("POST", "record_start").map(c => (c.body as { command_id: string }).command_id)).toEqual([recording.id, recording.id]);
    await h.tx.$executeRaw`UPDATE call_recordings SET command_state = 'stopping', updated_at = clock_timestamp() - interval '2 minutes'`;
    expect(await readOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "stop_uncertain" });
    expect(calls("POST", "record_stop")).toHaveLength(0);
    expect(await stopOwnedRecording(owner(), fixture.intent, fixture.lead)).toEqual({ state: "stopped" });
    expect(calls("POST", "record_stop").map(c => (c.body as { command_id: string }).command_id)).toEqual([`${recording.id}:stop`]);
  });
});
