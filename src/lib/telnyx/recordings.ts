import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { salesLeadScope } from "@/lib/leads/access";
import { isTelnyxControlId, loadTelnyxConfig, type TelnyxConfig } from "./config";
import { allowlistedProviderCode } from "./commands";
import { telnyxFetch } from "./http";
import { recordingSchemaReady, retentionDecision, retryDelayMs, type RecordingCommandState, type RecordingView } from "@/lib/voice/recording-policy";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const terminalStatuses = ["completed", "busy", "no-answer", "failed", "canceled"];
// call.recording.saved can trail hangup; a recording that never reports saved is
// looked up directly after this window instead of waiting forever.
const SAVED_GRACE_MS = 6 * 60 * 60_000;
// A claim older than this outlived its request (provider timeout is 10s), so the
// process holding it is gone; the outcome is unknown, never assumed.
const STALE_CLAIM_SECONDS = 60;
// Validated, exactly filtered empty listings needed before a saved recording is
// treated as already gone.
const ABSENT_CHECKS_REQUIRED = 3;
const LIST_PAGE_SIZE = 50;
const errorReasons = ["Failed to authorize with storage using custom credentials", "Invalid credentials json", "Unsupported backend", "Internal server error"];

type Actor = { id: string; role: string };
export type ProviderRecording = { id: string };
export type RecordingProvider = {
  start: (callControlId: string, commandId: string) => Promise<"accepted" | "rejected" | "uncertain">;
  stop: (callControlId: string, commandId: string) => Promise<"accepted" | "ended" | "uncertain">;
  list: (leg: { legId: string; sessionId: string; controlId: string; connectionId: string }) => Promise<ProviderRecording[]>;
  remove: (recordingId: string) => Promise<{ ok: true } | { ok: false; status: number }>;
  mediaUrl: (recordingId: string) => Promise<string | null>;
};

function retryable(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

// record_start: both tracks of the recipient leg, which is bridged to the
// operator, in stereo. No client_state, so the leg keeps the intent client_state
// that call webhooks already bind to. Response is only { result: "ok" }.
export function recordStartBody(commandId: string) {
  return { format: "mp3" as const, channels: "dual" as const, recording_track: "both" as const, command_id: commandId };
}

type ListedLeg = Parameters<RecordingProvider["list"]>[0];

// GET /recordings, filtered on every identity of the exact recipient leg.
export function recordingListQuery(leg: ListedLeg) {
  if (!uuid.test(leg.legId) || !uuid.test(leg.sessionId) || !isTelnyxControlId(leg.controlId) || !/^[0-9]{8,32}$/.test(leg.connectionId)) throw new Error("invalid leg");
  const query = new URLSearchParams({
    "filter[call_leg_id]": leg.legId,
    "filter[call_session_id]": leg.sessionId,
    "filter[call_control_id]": leg.controlId,
    "filter[connection_id]": leg.connectionId,
    "page[number]": "1",
    "page[size]": String(LIST_PAGE_SIZE),
  });
  return query.toString();
}

// Contract: { data: Recording[], meta: { page_number, total_pages } }. Anything
// that does not prove the filters were applied throws, so a malformed or
// unfiltered listing can never count as "absent" or hide a recording.
export function parseRecordingList(body: unknown, leg: ListedLeg): ProviderRecording[] {
  const value = body as { data?: unknown; meta?: { page_number?: unknown; total_pages?: unknown } } | null;
  if (!value || typeof value !== "object" || !Array.isArray(value.data) || !value.meta || typeof value.meta !== "object") throw new Error("list shape");
  const { page_number: page, total_pages: pages } = value.meta;
  if (page !== 1 || !Number.isInteger(pages) || (pages as number) < 0) throw new Error("list meta");
  if ((pages as number) > 1 || value.data.length > LIST_PAGE_SIZE) throw new Error("list paged");
  if (pages === 0 && value.data.length) throw new Error("list meta");
  return value.data.map(raw => {
    const row = raw as { id?: unknown; record_type?: unknown; call_leg_id?: unknown; call_session_id?: unknown; call_control_id?: unknown; connection_id?: unknown; source?: unknown } | null;
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !uuid.test(row.id)) throw new Error("list identity");
    if (typeof row.call_leg_id !== "string" || typeof row.call_session_id !== "string") throw new Error("list identity");
    if (row.call_leg_id !== leg.legId || row.call_session_id !== leg.sessionId) throw new Error("list filter");
    if (row.call_control_id != null && row.call_control_id !== leg.controlId) throw new Error("list filter");
    if (row.connection_id != null && String(row.connection_id) !== leg.connectionId) throw new Error("list filter");
    if ((row.source != null && row.source !== "call") || (row.record_type != null && row.record_type !== "recording")) throw new Error("list filter");
    return { id: row.id };
  });
}

async function command(path: string, body: unknown) {
  try {
    return await telnyxFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return null;
  }
}

export const telnyxRecordingProvider: RecordingProvider = {
  async start(callControlId, commandId) {
    if (!isTelnyxControlId(callControlId)) return "rejected";
    const response = await command(`/calls/${encodeURIComponent(callControlId)}/actions/record_start`, recordStartBody(commandId));
    if (!response) return "uncertain";
    if (response.ok) return "accepted";
    return retryable(response.status) ? "uncertain" : "rejected";
  },
  async stop(callControlId, commandId) {
    if (!isTelnyxControlId(callControlId)) return "uncertain";
    const response = await command(`/calls/${encodeURIComponent(callControlId)}/actions/record_stop`, { command_id: commandId });
    if (!response) return "uncertain";
    if (response.ok) return "accepted";
    if (response.status === 422) {
      let code: string | undefined;
      try { code = allowlistedProviderCode(await response.json()); } catch { /* unknown body stays uncertain */ }
      // 90018: call has already ended; Telnyx stops recording on hangup.
      if (code === "90018") return "ended";
    }
    return "uncertain";
  },
  async list(leg) {
    const response = await telnyxFetch(`/recordings?${recordingListQuery(leg)}`);
    if (!response.ok) throw new Error(`list ${response.status}`);
    return parseRecordingList(await response.json(), leg);
  },
  async remove(recordingId) {
    if (!uuid.test(recordingId)) return { ok: false, status: 0 };
    let response: Response;
    try { response = await telnyxFetch(`/recordings/${recordingId}`, { method: "DELETE" }); }
    catch { return { ok: false, status: 0 }; }
    // 404: already gone (a previous attempt may have deleted it).
    return response.ok || response.status === 404 ? { ok: true } : { ok: false, status: response.status };
  },
  async mediaUrl(recordingId) {
    if (!uuid.test(recordingId)) return null;
    const response = await telnyxFetch(`/recordings/${recordingId}`);
    if (!response.ok) return null;
    const body = await response.json() as { data?: { id?: unknown; download_urls?: { mp3?: unknown } } };
    const url = body.data?.id === recordingId ? body.data.download_urls?.mp3 : undefined;
    if (typeof url !== "string") return null;
    try { return new URL(url).protocol === "https:" ? url : null; } catch { return null; }
  },
};

type IntentRow = {
  id: string; leadId: string; state: string; dispatchState: string | null;
  childControlId: string | null; childLegId: string | null; childSessionId: string | null;
  parentStatus: string | null; childStatus: string | null; finishedAt: Date | null;
  answeredAt: Date | null; endedAt: Date | null; leased: boolean;
};
type RecordingRow = { id: string; commandState: RecordingCommandState; controlId: string };

function liveConnected(intent: IntentRow) {
  return intent.state === "bound" && intent.dispatchState === "accepted"
    && Boolean(intent.childControlId && isTelnyxControlId(intent.childControlId))
    && Boolean(intent.childLegId && uuid.test(intent.childLegId)) && Boolean(intent.childSessionId && uuid.test(intent.childSessionId))
    && intent.childStatus === "in-progress" && !terminalStatuses.includes(intent.parentStatus ?? "")
    && !intent.finishedAt && Boolean(intent.answeredAt) && !intent.endedAt && intent.leased;
}

async function ownedLead(tx: Pick<typeof prisma, "lead">, actor: Actor, leadId: string) {
  const scope = salesLeadScope(actor);
  if (!scope) return false;
  return Boolean(await tx.lead.findFirst({ where: { AND: [scope, { id: leadId }] }, select: { id: true } }));
}

// A claim whose process died stays unknown rather than blocking the call: it
// becomes *_uncertain, and only an operator Retry resends the same command_id.
async function releaseStaleClaims(tx: Pick<typeof prisma, "$executeRaw">, intentId: string) {
  await tx.$executeRaw`
    UPDATE call_recordings
    SET command_state = CASE command_state WHEN 'starting' THEN 'start_uncertain' ELSE 'stop_uncertain' END, updated_at = clock_timestamp()
    WHERE intent_id = ${intentId}::uuid AND command_state IN ('starting', 'stopping')
      AND updated_at < clock_timestamp() - make_interval(secs => ${STALE_CLAIM_SECONDS})`;
}

export async function readOwnedRecording(actor: Actor, intentId: string, leadId: string): Promise<RecordingView | null> {
  if (!await ownedLead(prisma, actor, leadId)) return null;
  const [intent] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM call_intents
    WHERE id = ${intentId}::uuid AND user_id = ${actor.id}::uuid AND lead_id = ${leadId} AND provider = 'telnyx'`;
  if (!intent) return null;
  await releaseStaleClaims(prisma, intentId);
  const [row] = await prisma.$queryRaw<{ commandState: RecordingCommandState }[]>`
    SELECT command_state AS "commandState" FROM call_recordings
    WHERE intent_id = ${intentId}::uuid AND user_id = ${actor.id}::uuid AND lead_id = ${leadId}`;
  return { state: row?.commandState ?? "none" };
}

export type StartOutcome = { ok: true; view: RecordingView } | { ok: false; reason: "absent" | "ineligible" };

// Only the server-stored recipient leg of the caller's own live connected call
// is recorded. A row claims the command before the provider is asked, so double
// clicks, retries and two tabs share one command_id and one recording.
export async function startOwnedRecording(actor: Actor, intentId: string, leadId: string, provider: RecordingProvider = telnyxRecordingProvider): Promise<StartOutcome> {
  const claim = await prisma.$transaction(async tx => {
    const [intent] = await tx.$queryRaw<IntentRow[]>`
      SELECT i.id::text AS id, i.lead_id AS "leadId", i.state, i.telnyx_dispatch_state AS "dispatchState",
        i.telnyx_child_call_control_id AS "childControlId", i.telnyx_child_leg_id AS "childLegId",
        i.telnyx_child_call_session_id AS "childSessionId", i.parent_status AS "parentStatus",
        i.child_status AS "childStatus", i.finished_at AS "finishedAt",
        i.telnyx_child_answered_at AS "answeredAt", i.telnyx_child_ended_at AS "endedAt",
        EXISTS (SELECT 1 FROM call_intent_leases l WHERE l.intent_id = i.id AND l.user_id = i.user_id) AS leased
      FROM call_intents i
      WHERE i.id = ${intentId}::uuid AND i.user_id = ${actor.id}::uuid AND i.provider = 'telnyx'
      FOR UPDATE OF i`;
    if (!intent || intent.leadId !== leadId || !await ownedLead(tx, actor, leadId)) return { kind: "absent" as const };
    await releaseStaleClaims(tx, intentId);
    const [existing] = await tx.$queryRaw<RecordingRow[]>`
      SELECT id::text AS id, command_state AS "commandState", call_control_id AS "controlId"
      FROM call_recordings WHERE intent_id = ${intentId}::uuid FOR UPDATE`;
    const eligible = liveConnected(intent);
    if (existing) {
      if (existing.commandState !== "start_uncertain" || !eligible) return { kind: "existing" as const, state: existing.commandState };
      await tx.$executeRaw`UPDATE call_recordings SET command_state = 'starting', updated_at = clock_timestamp()
        WHERE id = ${existing.id}::uuid AND command_state = 'start_uncertain'`;
      return { kind: "claimed" as const, row: existing };
    }
    if (!eligible) return { kind: "ineligible" as const };
    const id = randomUUID();
    await tx.$executeRaw`
      INSERT INTO call_recordings (id, intent_id, user_id, lead_id, call_control_id, call_leg_id, call_session_id, consent_acknowledged_at, command_state)
      VALUES (${id}::uuid, ${intentId}::uuid, ${actor.id}::uuid, ${leadId}, ${intent.childControlId}, ${intent.childLegId}, ${intent.childSessionId}, clock_timestamp(), 'starting')`;
    return { kind: "claimed" as const, row: { id, commandState: "starting" as const, controlId: intent.childControlId! } };
  });
  if (claim.kind === "absent" || claim.kind === "ineligible") return { ok: false, reason: claim.kind };
  if (claim.kind === "existing") return { ok: true, view: { state: claim.state } };
  const outcome = await provider.start(claim.row.controlId, claim.row.id);
  const next: RecordingCommandState = outcome === "accepted" ? "recording" : outcome === "rejected" ? "start_rejected" : "start_uncertain";
  await prisma.$executeRaw`UPDATE call_recordings SET command_state = ${next}, updated_at = clock_timestamp()
    WHERE id = ${claim.row.id}::uuid AND command_state = 'starting'`;
  if (outcome !== "accepted") console.error(JSON.stringify({ event: "call_recording_start_not_confirmed", outcome }));
  return { ok: true, view: { state: next } };
}

export async function stopOwnedRecording(actor: Actor, intentId: string, leadId: string, provider: RecordingProvider = telnyxRecordingProvider): Promise<RecordingView | null> {
  if (!await ownedLead(prisma, actor, leadId)) return null;
  const [intent] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM call_intents
    WHERE id = ${intentId}::uuid AND user_id = ${actor.id}::uuid AND lead_id = ${leadId} AND provider = 'telnyx'`;
  if (!intent) return null;
  await releaseStaleClaims(prisma, intentId);
  const claimed = await prisma.$queryRaw<RecordingRow[]>`
    UPDATE call_recordings SET command_state = 'stopping', updated_at = clock_timestamp()
    WHERE intent_id = ${intentId}::uuid AND user_id = ${actor.id}::uuid AND lead_id = ${leadId}
      AND command_state IN ('recording', 'start_uncertain', 'stop_uncertain')
    RETURNING id::text AS id, command_state AS "commandState", call_control_id AS "controlId"`;
  if (!claimed.length) return readOwnedRecording(actor, intentId, leadId);
  const outcome = await provider.stop(claimed[0].controlId, `${claimed[0].id}:stop`);
  const next: RecordingCommandState = outcome === "uncertain" ? "stop_uncertain" : "stopped";
  await prisma.$executeRaw`UPDATE call_recordings SET command_state = ${next}, updated_at = clock_timestamp()
    WHERE id = ${claimed[0].id}::uuid AND command_state = 'stopping'`;
  return { state: next };
}

type SettleRow = {
  id: string; commandState: RecordingCommandState; retention: string; savedAt: Date | null; attempts: number; absentChecks: number;
  controlId: string; legId: string; sessionId: string; answeredAt: Date | null; endedAt: Date | null;
};

async function defer(id: string, delayMs: number) {
  await prisma.$executeRaw`UPDATE call_recordings SET next_attempt_at = ${new Date(Date.now() + delayMs)}, updated_at = clock_timestamp()
    WHERE id = ${id}::uuid AND retention IN ('pending', 'delete_pending')`;
}
async function fail(row: SettleRow, code: string, deleting: boolean) {
  await prisma.$executeRaw`
    UPDATE call_recordings SET attempts = attempts + 1, last_error = ${code},
      next_attempt_at = ${new Date(Date.now() + retryDelayMs(row.attempts + 1))},
      retention = CASE WHEN ${deleting} THEN 'delete_pending' ELSE retention END, updated_at = clock_timestamp()
    WHERE id = ${row.id}::uuid AND retention IN ('pending', 'delete_pending')`;
  console.error(JSON.stringify({ event: "call_recording_settle_retry", code, attempts: row.attempts + 1 }));
}
// Only a validated, exactly filtered empty listing counts toward absence.
async function notListed(row: SettleRow) {
  await prisma.$executeRaw`
    UPDATE call_recordings SET attempts = attempts + 1, absent_checks = absent_checks + 1, last_error = 'not_listed',
      next_attempt_at = ${new Date(Date.now() + retryDelayMs(row.attempts + 1))}, retention = 'delete_pending', updated_at = clock_timestamp()
    WHERE id = ${row.id}::uuid AND retention IN ('pending', 'delete_pending')`;
  console.error(JSON.stringify({ event: "call_recording_settle_retry", code: "not_listed", absentChecks: row.absentChecks + 1 }));
}
async function finalize(id: string, retention: "retained" | "deleted" | "none" | "review", connectedMs: number | null, providerId: string | null = null) {
  await prisma.$executeRaw`
    UPDATE call_recordings SET retention = ${retention}, connected_ms = ${connectedMs},
      provider_recording_id = ${providerId}, settled_at = clock_timestamp(), last_error = NULL, updated_at = clock_timestamp()
    WHERE id = ${id}::uuid AND retention IN ('pending', 'delete_pending')`;
}

// Server-side retain-or-delete. Idempotent: webhook and sweep may both run it,
// provider deletes treat 404 as done, and every write is conditional on an
// unsettled row. Retain only above 60s of recipient-connected time.
export async function settleRecording(id: string, provider: RecordingProvider = telnyxRecordingProvider, config: Pick<TelnyxConfig, "callControlAppId"> = loadTelnyxConfig()) {
  const [row] = await prisma.$queryRaw<SettleRow[]>`
    SELECT r.id::text AS id, r.command_state AS "commandState", r.retention, r.saved_at AS "savedAt", r.attempts,
      r.absent_checks AS "absentChecks", r.call_control_id AS "controlId", r.call_leg_id AS "legId", r.call_session_id AS "sessionId",
      i.telnyx_child_answered_at AS "answeredAt", i.telnyx_child_ended_at AS "endedAt"
    FROM call_recordings r JOIN call_intents i ON i.id = r.intent_id AND i.user_id = r.user_id AND i.lead_id = r.lead_id
    WHERE r.id = ${id}::uuid`;
  if (!row) return "absent";
  if (row.retention !== "pending" && row.retention !== "delete_pending") return row.retention;
  const decision = retentionDecision(row.answeredAt, row.endedAt);
  const neverStarted = row.commandState === "start_rejected" && !row.savedAt;
  if (decision.kind === "pending") {
    if (neverStarted && row.endedAt) { await finalize(row.id, "none", null); return "none"; }
    await defer(row.id, 10 * 60_000);
    return "pending";
  }
  if (!row.savedAt) {
    if (neverStarted) { await finalize(row.id, "none", null); return "none"; }
    if (Date.now() - row.endedAt!.getTime() < SAVED_GRACE_MS) { await defer(row.id, 15 * 60_000); return "pending"; }
  }
  let recordings: ProviderRecording[];
  try { recordings = await provider.list({ legId: row.legId, sessionId: row.sessionId, controlId: row.controlId, connectionId: config.callControlAppId }); }
  catch { await fail(row, "list_uncertain", decision.kind === "delete"); return decision.kind === "delete" ? "delete_pending" : "pending"; }
  if (decision.kind === "delete") {
    if (!recordings.length) {
      if (!row.savedAt) { await finalize(row.id, "none", null); return "none"; }
      // Saved but not listed: absent only after repeated, spaced, validated empty
      // listings. List errors and malformed listings never count.
      if (row.absentChecks + 1 >= ABSENT_CHECKS_REQUIRED) { await finalize(row.id, "deleted", decision.connectedMs); return "deleted"; }
      await notListed(row);
      return "delete_pending";
    }
    for (const recording of recordings) {
      const removed = await provider.remove(recording.id);
      if (!removed.ok) { await fail(row, `delete_${removed.status}`, true); return "delete_pending"; }
    }
    await finalize(row.id, "deleted", decision.connectedMs);
    return "deleted";
  }
  if (!recordings.length) { await fail(row, "not_listed", false); return "pending"; }
  if (recordings.length > 1) { await finalize(row.id, "review", decision.connectedMs); return "review"; }
  await finalize(row.id, "retained", decision.connectedMs, recordings[0].id);
  return "retained";
}

export async function settleRecordingsForIntent(intentId: string, provider: RecordingProvider = telnyxRecordingProvider) {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM call_recordings WHERE intent_id = ${intentId}::uuid AND retention IN ('pending', 'delete_pending')`;
  for (const row of rows) await settleRecording(row.id, provider);
}

// Durable retry loop; claims due rows so overlapping sweeps do not share work.
export async function sweepRecordings(provider: RecordingProvider = telnyxRecordingProvider, limit = 25) {
  const config = loadTelnyxConfig();
  const due = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE call_recordings SET next_attempt_at = clock_timestamp() + interval '5 minutes'
    WHERE id IN (
      SELECT id FROM call_recordings
      WHERE retention IN ('pending', 'delete_pending') AND next_attempt_at <= clock_timestamp()
      ORDER BY next_attempt_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id::text AS id`;
  const results: Record<string, number> = {};
  for (const { id } of due) {
    let outcome: string;
    try { outcome = await settleRecording(id, provider, config); } catch { outcome = "error"; }
    results[outcome] = (results[outcome] ?? 0) + 1;
  }
  return { claimed: due.length, results };
}

function clientIntent(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  const decoded = Buffer.from(value, "base64").toString("utf8");
  return uuid.test(decoded) ? decoded : null;
}

// call.recording.saved carries connection, leg, session and client_state but no
// recording id or call_control_id. It binds only to a row this CRM created for
// that exact recipient leg; media URLs in the payload are never read or stored.
export async function handleRecordingWebhookEvent(data: { id?: string; event_type?: string; occurred_at?: string; payload?: Record<string, unknown> }, config: Pick<TelnyxConfig, "callControlAppId">, provider: RecordingProvider = telnyxRecordingProvider) {
  const reject = () => NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  if (!recordingSchemaReady()) return NextResponse.json({ error: "Recording not enabled" }, { status: 422 });
  const eventType = data.event_type;
  if (eventType !== "call.recording.saved" && eventType !== "call.recording.error") return NextResponse.json({ error: "Unsupported event" }, { status: 422 });
  const payload = data.payload ?? {};
  const legId = typeof payload.call_leg_id === "string" ? payload.call_leg_id : "";
  const sessionId = typeof payload.call_session_id === "string" ? payload.call_session_id : "";
  if (!data.id || !uuid.test(data.id) || String(payload.connection_id ?? "") !== config.callControlAppId || !uuid.test(legId) || !uuid.test(sessionId)) return reject();
  const occurred = typeof data.occurred_at === "string" ? new Date(data.occurred_at) : null;
  if (!occurred || !Number.isFinite(occurred.getTime())) return reject();
  try {
    const seen = await prisma.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM telnyx_webhook_events WHERE id = ${data.id}::uuid`;
    if (seen.length) return NextResponse.json({ ok: true });
    const [row] = await prisma.$queryRaw<{ id: string; intentId: string }[]>`
      SELECT r.id::text AS id, r.intent_id::text AS "intentId"
      FROM call_recordings r JOIN call_intents i ON i.id = r.intent_id AND i.user_id = r.user_id AND i.lead_id = r.lead_id
      WHERE r.call_leg_id = ${legId} AND r.call_session_id = ${sessionId}
        AND i.provider = 'telnyx' AND i.telnyx_child_leg_id = ${legId} AND i.telnyx_child_call_session_id = ${sessionId}`;
    if (!row) return reject();
    const stated = clientIntent(payload.client_state);
    if (stated && stated !== row.intentId) return reject();
    if (eventType === "call.recording.saved") {
      // A recording saved after the row was settled without one (no recording
      // found, or deleted before any saved event) is reopened so it cannot be
      // orphaned at the provider.
      await prisma.$executeRaw`
        UPDATE call_recordings SET
          retention = CASE WHEN retention = 'none' THEN 'pending' WHEN retention = 'deleted' AND saved_at IS NULL THEN 'delete_pending' ELSE retention END,
          settled_at = CASE WHEN retention = 'none' OR (retention = 'deleted' AND saved_at IS NULL) THEN NULL ELSE settled_at END,
          absent_checks = CASE WHEN retention = 'none' OR (retention = 'deleted' AND saved_at IS NULL) THEN 0 ELSE absent_checks END,
          saved_at = COALESCE(saved_at, ${occurred}), next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${row.id}::uuid`;
    } else {
      const reason = typeof payload.reason === "string" && errorReasons.includes(payload.reason) ? payload.reason : "unspecified";
      await prisma.$executeRaw`UPDATE call_recordings SET provider_error = COALESCE(provider_error, ${reason}), next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE id = ${row.id}::uuid`;
    }
    await prisma.$executeRaw`
      INSERT INTO telnyx_webhook_events (id, event_type, occurred_at, intent_id)
      VALUES (${data.id}::uuid, ${eventType}, ${occurred}, ${row.intentId}::uuid) ON CONFLICT (id) DO NOTHING`;
    try { await settleRecording(row.id, provider, config); } catch { /* the sweep retries */ }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Recording state unavailable" }, { status: 503 });
  }
}

export type LeadRecording = { id: string; at: string; connectedSeconds: number };

export async function listLeadRecordings(actor: Actor, leadId: string): Promise<LeadRecording[] | null> {
  if (!await ownedLead(prisma, actor, leadId)) return null;
  const rows = await prisma.$queryRaw<{ id: string; createdAt: Date; connectedMs: number }[]>`
    SELECT id::text AS id, created_at AS "createdAt", connected_ms AS "connectedMs"
    FROM call_recordings
    WHERE lead_id = ${leadId} AND retention = 'retained' AND provider_recording_id IS NOT NULL
    ORDER BY created_at DESC, id DESC LIMIT 20`;
  return rows.map(row => ({ id: row.id, at: row.createdAt.toISOString(), connectedSeconds: Math.floor(row.connectedMs / 1000) }));
}

// Authorization is rechecked on every playback request, including each range.
export async function playableRecording(actor: Actor, recordingId: string) {
  if (!uuid.test(recordingId)) return null;
  const [row] = await prisma.$queryRaw<{ leadId: string; providerId: string }[]>`
    SELECT lead_id AS "leadId", provider_recording_id AS "providerId" FROM call_recordings
    WHERE id = ${recordingId}::uuid AND retention = 'retained' AND provider_recording_id IS NOT NULL`;
  if (!row || !await ownedLead(prisma, actor, row.leadId)) return null;
  return { providerId: row.providerId };
}
