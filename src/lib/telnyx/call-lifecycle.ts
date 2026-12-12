import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { salesLeadScope } from "@/lib/leads/access";
import { DIALABLE_SDR_STATUSES } from "@/lib/leads/constants";
import { isTelnyxControlId, loadTelnyxConfig, TelnyxFlowError } from "./config";
import { hangupLeg, mapHangupCause, telnyxLegState, type DialedLeg } from "./commands";
import { ownedTelnyxNumber } from "./numbers";
import { telnyxFetch } from "./http";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

const ranks: Record<string, number> = { queued: 0, initiated: 1, ringing: 2, "in-progress": 3, completed: 4, busy: 4, "no-answer": 4, failed: 4, canceled: 4 };
const terminal = (status: string | null) => status !== null && ranks[status] === 4;
const eligibleLead = { segment: "active" as const, sdrStatus: { in: [...DIALABLE_SDR_STATUSES] } };
const legUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function advance(previous: string | null, incoming: string) {
  return previous !== null && ranks[previous] >= ranks[incoming] ? previous : incoming;
}
function destination(phone: string | null) {
  if (!phone || !/^\+[0-9 ()-]+$/.test(phone)) throw new TelnyxFlowError("forbidden");
  const normalized = phone.replace(/[ ()-]/g, "");
  if (!/^\+[1-9][0-9]{7,14}$/.test(normalized)) throw new TelnyxFlowError("forbidden");
  return normalized;
}

export type TelnyxIntentRow = {
  id: string;
  userId: string;
  leadId: string;
  state: string;
  callerNumber: string;
  destination: string;
  phoneNumberId: string | null;
  parentControlId: string | null;
  childControlId: string | null;
  sessionId: string | null;
  childSessionId: string | null;
  parentLegId: string | null;
  childLegId: string | null;
  dispatchState: string | null;
  parentStatus: string | null;
  childStatus: string | null;
  finishedAt: Date | null;
};

function callStatus(status: string) {
  return (status === "queued" ? "initiated" : status.replaceAll("-", "_"));
}
function duration(value: number | null | undefined, status: string) {
  if (!terminal(status) || value == null || !Number.isInteger(value) || value < 0 || value > 14400) return null;
  return value;
}

export async function applyTelnyxLeg(input: {
  intentId: string;
  controlId: string;
  sessionId?: string;
  legId?: string;
  status: string;
  hangupCause?: string;
  durationSeconds?: number | null;
  occurredAt?: Date | null;
}) {
  if (!isTelnyxControlId(input.controlId) || !Object.hasOwn(ranks, input.status)) throw new TelnyxFlowError("unavailable");
  if (input.sessionId !== undefined && !legUuid.test(input.sessionId)) throw new TelnyxFlowError("forbidden");
  if (input.legId !== undefined && !legUuid.test(input.legId)) throw new TelnyxFlowError("forbidden");
  return prisma.$transaction(async tx => {
    const [intent] = await tx.$queryRaw<TelnyxIntentRow[]>`
      SELECT id, user_id AS "userId", lead_id AS "leadId", state, caller_number AS "callerNumber", destination,
        telnyx_phone_number_id AS "phoneNumberId",
        telnyx_parent_call_control_id AS "parentControlId", telnyx_child_call_control_id AS "childControlId",
        telnyx_call_session_id AS "sessionId", telnyx_child_call_session_id AS "childSessionId",
        telnyx_parent_leg_id AS "parentLegId", telnyx_child_leg_id AS "childLegId",
        telnyx_dispatch_state AS "dispatchState",
        parent_status AS "parentStatus", child_status AS "childStatus", finished_at AS "finishedAt"
      FROM call_intents WHERE id = ${input.intentId}::uuid AND provider = 'telnyx' FOR UPDATE`;
    if (!intent || intent.state !== "bound" || !intent.parentControlId || !intent.sessionId) throw new TelnyxFlowError("uncertain");
    const leg = input.controlId === intent.parentControlId ? "parent" as const
      : input.controlId === intent.childControlId ? "child" as const
      : null;
    if (!leg) throw new TelnyxFlowError(intent.dispatchState === "accepted" ? "forbidden" : "uncertain");
    if (leg === "parent" && input.sessionId && input.sessionId !== intent.sessionId) throw new TelnyxFlowError("forbidden");
    if (leg === "parent" && input.legId && intent.parentLegId && input.legId !== intent.parentLegId) throw new TelnyxFlowError("forbidden");
    if (leg === "child") {
      if (intent.dispatchState !== "accepted" || !intent.childControlId) throw new TelnyxFlowError("uncertain");
      if (input.sessionId && intent.childSessionId && input.sessionId !== intent.childSessionId) throw new TelnyxFlowError("forbidden");
      if (input.legId && intent.childLegId && input.legId !== intent.childLegId) throw new TelnyxFlowError("forbidden");
    }
    await tx.$queryRaw`SELECT id FROM profiles WHERE id = ${intent.userId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${intent.leadId} FOR UPDATE`;
    const parentStatus = leg === "parent" ? advance(intent.parentStatus, input.status) : intent.parentStatus;
    const childStatus = leg === "child" ? advance(intent.childStatus, input.status) : intent.childStatus;
    if (leg === "child" && childStatus) {
      const ended = terminal(childStatus) ? new Date() : null;
      const seconds = duration(input.durationSeconds, childStatus);
      const updated = await tx.$executeRaw`
        UPDATE calls SET status = ${callStatus(childStatus)}::"CallStatus",
          ended_at = COALESCE(ended_at, ${ended}),
          duration_seconds = COALESCE(duration_seconds, ${seconds})
        WHERE provider = 'telnyx' AND provider_call_id = ${intent.childControlId} AND twilio_call_sid IS NULL`;
      if (updated === 0) {
        await tx.$executeRaw`
          INSERT INTO calls (id, lead_id, user_id, twilio_call_sid, provider, provider_call_id, status, duration_seconds, ended_at)
          VALUES (${randomUUID()}, ${intent.leadId}, ${intent.userId}::uuid, NULL, 'telnyx', ${intent.childControlId},
            ${callStatus(childStatus)}::"CallStatus", ${seconds}, ${ended})`;
        await tx.$executeRaw`UPDATE leads SET dialed_count = dialed_count + 1 WHERE id = ${intent.leadId}`;
      }
      // Recipient-connected time for recording retention: provider occurred_at of
      // this leg's answer and hangup, independent of status rank so reordered
      // events still land. Ringing (call.initiated) is never an answer.
      const at = input.occurredAt && Number.isFinite(input.occurredAt.getTime()) ? input.occurredAt : null;
      const answered = input.status === "in-progress";
      const hungUp = terminal(input.status);
      if (at && (answered || hungUp) && recordingSchemaReady()) {
        await tx.$executeRaw`
          UPDATE call_intents SET
            telnyx_child_answered_at = CASE WHEN ${answered} THEN LEAST(COALESCE(telnyx_child_answered_at, ${at}::timestamptz), ${at}::timestamptz) ELSE telnyx_child_answered_at END,
            telnyx_child_ended_at = CASE WHEN ${hungUp} THEN COALESCE(telnyx_child_ended_at, ${at}::timestamptz) ELSE telnyx_child_ended_at END
          WHERE id = ${intent.id}::uuid AND provider = 'telnyx' AND telnyx_child_call_control_id = ${intent.childControlId}`;
      }
    }
    const finished = intent.finishedAt ?? (intent.childControlId && terminal(parentStatus) && terminal(childStatus) ? new Date() : null);
    const rejectedNoChild = !finished && intent.dispatchState === "rejected" && !intent.childControlId && !childStatus && terminal(parentStatus);
    await tx.$executeRaw`
      UPDATE call_intents SET
        parent_status = ${parentStatus}, child_status = ${childStatus},
        telnyx_parent_hangup_cause = COALESCE(telnyx_parent_hangup_cause, ${leg === "parent" ? input.hangupCause ?? null : null}),
        telnyx_child_hangup_cause = COALESCE(telnyx_child_hangup_cause, ${leg === "child" ? input.hangupCause ?? null : null}),
        finished_at = ${finished}
      WHERE id = ${intent.id}::uuid AND provider = 'telnyx'
        AND telnyx_parent_call_control_id = ${intent.parentControlId}
        AND telnyx_call_session_id = ${intent.sessionId}`;
    if (finished) await tx.$executeRaw`DELETE FROM call_intent_leases WHERE intent_id = ${intent.id}::uuid`;
    else if (rejectedNoChild) await tx.$executeRaw`
      DELETE FROM call_intent_leases AS l USING call_intents AS i
      WHERE l.intent_id = i.id AND i.id = ${intent.id}::uuid AND i.user_id = ${intent.userId}::uuid
        AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
        AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
    const hangupControlId = !finished && terminal(childStatus) && !terminal(parentStatus) ? intent.parentControlId
      : !finished && terminal(parentStatus) && intent.childControlId && !terminal(childStatus) ? intent.childControlId
      : null;
    return { id: intent.id, finished: Boolean(finished), hangupControlId, parentStatus, childStatus };
  });
}

export async function bindParkedTelnyxLeg(input: { intentId: string; controlId: string; sessionId: string; legId: string }) {
  const config = loadTelnyxConfig();
  if (!isTelnyxControlId(input.controlId) || !legUuid.test(input.sessionId) || !legUuid.test(input.legId)) throw new TelnyxFlowError("unavailable");
  const [existing] = await prisma.$queryRaw<TelnyxIntentRow[]>`
    SELECT id, user_id AS "userId", lead_id AS "leadId", state, caller_number AS "callerNumber", destination,
      telnyx_phone_number_id AS "phoneNumberId",
      telnyx_parent_call_control_id AS "parentControlId", telnyx_child_call_control_id AS "childControlId",
      telnyx_call_session_id AS "sessionId", telnyx_child_call_session_id AS "childSessionId", telnyx_parent_leg_id AS "parentLegId", telnyx_child_leg_id AS "childLegId",
      telnyx_dispatch_state AS "dispatchState",
      parent_status AS "parentStatus", child_status AS "childStatus", finished_at AS "finishedAt"
    FROM call_intents WHERE id = ${input.intentId}::uuid AND provider = 'telnyx'`;
  if (!existing) return { ok: false as const, reason: "revoked" as const };
  if (existing.state === "bound" && existing.parentControlId === input.controlId && existing.sessionId === input.sessionId) {
    return { ok: true as const, destination: existing.destination, callerNumber: existing.callerNumber, sessionId: input.sessionId };
  }
  if (existing.state !== "issued" || !existing.phoneNumberId) return { ok: false as const, reason: "conflict" as const };
  const caller = await ownedTelnyxNumber(existing.phoneNumberId);
  if (caller.phoneNumber !== existing.callerNumber || caller.id !== existing.phoneNumberId) throw new TelnyxFlowError("forbidden");
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM profiles WHERE id = ${existing.userId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${existing.leadId} FOR UPDATE`;
    const profile = await tx.profile.findUnique({ where: { id: existing.userId } });
    const scope = profile && salesLeadScope(profile);
    const lead = scope && await tx.lead.findFirst({ where: { AND: [scope, { id: existing.leadId, ...eligibleLead }] } });
    if (!lead || destination(lead.phone) !== existing.destination) return { ok: false as const, reason: "revoked" as const };
    if (process.env.TELNYX_CALLING_ENABLED !== "true" || process.env.TELNYX_SCHEMA_READY !== "true") throw new TelnyxFlowError("disabled");
    const rows = await tx.$queryRaw<{ id: string; destination: string; callerNumber: string }[]>`
      UPDATE call_intents SET state = 'bound', parent_status = 'initiated',
        telnyx_parent_call_control_id = ${input.controlId},
        telnyx_call_session_id = ${input.sessionId},
        telnyx_parent_leg_id = ${input.legId}
      WHERE id = ${input.intentId}::uuid AND provider = 'telnyx' AND state = 'issued'
        AND telnyx_parent_call_control_id IS NULL AND parent_call_sid IS NULL
        AND telnyx_dispatch_state IS NULL AND telnyx_connection_id = ${config.connectionId}
        AND expires_at > clock_timestamp()
        AND EXISTS (SELECT 1 FROM call_intent_leases l WHERE l.intent_id = call_intents.id)
      RETURNING id, destination, caller_number AS "callerNumber"`;
    if (rows.length !== 1) return { ok: false as const, reason: "conflict" as const };
    return { ok: true as const, destination: rows[0].destination, callerNumber: rows[0].callerNumber, sessionId: input.sessionId };
  });
}

async function storeAccepted(intentId: string, parentControlId: string, parentSessionId: string, leg: DialedLeg) {
  if (leg.callControlId === parentControlId || !legUuid.test(leg.callSessionId)) throw new TelnyxFlowError("uncertain");
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE call_intents SET telnyx_dispatch_state = 'accepted',
      telnyx_child_call_control_id = ${leg.callControlId},
      telnyx_child_leg_id = ${leg.callLegId},
      telnyx_child_call_session_id = ${leg.callSessionId}
    WHERE id = ${intentId}::uuid AND provider = 'telnyx' AND state = 'bound'
      AND telnyx_parent_call_control_id = ${parentControlId}
      AND telnyx_call_session_id = ${parentSessionId}
      AND telnyx_dispatch_state IN ('claimed', 'uncertain')
      AND (telnyx_child_call_control_id IS NULL OR telnyx_child_call_control_id = ${leg.callControlId})
      AND (telnyx_child_call_session_id IS NULL OR telnyx_child_call_session_id = ${leg.callSessionId})
    RETURNING id`;
  if (rows.length !== 1) throw new TelnyxFlowError("uncertain");
}

export async function acceptParkedDispatch(input: {
  intentId: string;
  parentControlId: string;
  expectedSessionId: string;
  dial: () => Promise<DialedLeg>;
  reconcile: () => Promise<DialedLeg | null>;
}) {
  const claimed = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE call_intents SET telnyx_dispatch_state = 'claimed'
    WHERE id = ${input.intentId}::uuid AND provider = 'telnyx' AND state = 'bound'
      AND telnyx_parent_call_control_id = ${input.parentControlId}
      AND telnyx_call_session_id = ${input.expectedSessionId}
      AND telnyx_dispatch_state IS NULL AND telnyx_child_call_control_id IS NULL
      AND EXISTS (SELECT 1 FROM call_intent_leases l WHERE l.intent_id = call_intents.id)
    RETURNING id`;
  if (claimed.length === 1) {
    try {
      const leg = await input.dial();
      await storeAccepted(input.intentId, input.parentControlId, input.expectedSessionId, leg);
      return "accepted" as const;
    } catch (error) {
      const code = error instanceof TelnyxFlowError && error.code === "rejected" ? "rejected" : "uncertain";
      await prisma.$executeRaw`
        UPDATE call_intents SET telnyx_dispatch_state = ${code}
        WHERE id = ${input.intentId}::uuid AND provider = 'telnyx' AND telnyx_dispatch_state = 'claimed'
          AND telnyx_child_call_control_id IS NULL`;
      if (code === "rejected") await releaseRejectedTelnyxDispatch(input.intentId);
      const failure = new TelnyxFlowError(code);
      if (error instanceof TelnyxFlowError) { failure.providerCode = error.providerCode; failure.providerStatus = error.providerStatus; }
      throw failure;
    }
  }
  const [row] = await prisma.$queryRaw<TelnyxIntentRow[]>`
    SELECT id, user_id AS "userId", lead_id AS "leadId", state, caller_number AS "callerNumber", destination,
      telnyx_phone_number_id AS "phoneNumberId",
      telnyx_parent_call_control_id AS "parentControlId", telnyx_child_call_control_id AS "childControlId",
      telnyx_call_session_id AS "sessionId", telnyx_child_call_session_id AS "childSessionId", telnyx_parent_leg_id AS "parentLegId", telnyx_child_leg_id AS "childLegId",
      telnyx_dispatch_state AS "dispatchState",
      parent_status AS "parentStatus", child_status AS "childStatus", finished_at AS "finishedAt"
    FROM call_intents WHERE id = ${input.intentId}::uuid AND provider = 'telnyx'`;
  if (!row || row.parentControlId !== input.parentControlId || row.sessionId !== input.expectedSessionId) throw new TelnyxFlowError("forbidden");
  if (row.dispatchState === "accepted" && row.childControlId) return "accepted" as const;
  if (row.dispatchState === "rejected") throw new TelnyxFlowError("rejected");
  const observed = await input.reconcile();
  if (!observed) throw new TelnyxFlowError("uncertain");
  await storeAccepted(input.intentId, input.parentControlId, input.expectedSessionId, observed);
  return "accepted" as const;
}

export function observeChild(calls: { call_control_id?: string; call_leg_id?: string; call_session_id?: string; client_state?: string }[] | undefined, input: { intentId: string; parentControlId: string; sessionId: string }) {
  const encoded = Buffer.from(input.intentId, "utf8").toString("base64");
  const matches = (calls ?? []).filter(call => call.client_state === encoded && call.call_control_id && call.call_control_id !== input.parentControlId && call.call_leg_id && call.call_session_id && legUuid.test(call.call_leg_id) && legUuid.test(call.call_session_id) && isTelnyxControlId(call.call_control_id));
  if (matches.length !== 1) return null;
  return verifiedObserved(matches[0]);
}

function verifiedObserved(call: { call_control_id?: string; call_leg_id?: string; call_session_id?: string }): DialedLeg {
  if (!call.call_control_id || !call.call_leg_id || !call.call_session_id || !isTelnyxControlId(call.call_control_id) || !legUuid.test(call.call_leg_id) || !legUuid.test(call.call_session_id)) {
    throw new TelnyxFlowError("uncertain");
  }
  return { callControlId: call.call_control_id, callLegId: call.call_leg_id, callSessionId: call.call_session_id };
}

export async function reconcileObservedChild(intentId: string, parentControlId: string, sessionId: string) {
  const config = loadTelnyxConfig();
  const response = await telnyxFetch(`/connections/${encodeURIComponent(config.callControlAppId)}/active_calls?page[size]=250`);
  if (!response.ok) throw new TelnyxFlowError("uncertain");
  const body = await response.json() as { data?: { call_control_id?: string; call_leg_id?: string; call_session_id?: string; client_state?: string }[]; meta?: { next?: string | null } };
  if (body.meta?.next) throw new TelnyxFlowError("uncertain");
  return observeChild(body.data, { intentId, parentControlId, sessionId });
}

export async function releaseRejectedTelnyxLeases(userId: string) {
  await prisma.$executeRaw`
    DELETE FROM call_intent_leases AS l USING call_intents AS i
    WHERE l.intent_id = i.id AND i.user_id = ${userId}::uuid
      AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
      AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
      AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
}

export async function releaseRejectedTelnyxDispatch(intentId: string, userId?: string) {
  if (userId) {
    await prisma.$executeRaw`
      DELETE FROM call_intent_leases AS l USING call_intents AS i
      WHERE l.intent_id = i.id AND i.id = ${intentId}::uuid AND i.user_id = ${userId}::uuid
        AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
        AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
    return;
  }
  await prisma.$executeRaw`
    DELETE FROM call_intent_leases AS l USING call_intents AS i
    WHERE l.intent_id = i.id AND i.id = ${intentId}::uuid
      AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
      AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
      AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
}

// DB-proven releases only, no provider read. An issued intent past expires_at with
// no parent can never bind (bind requires state='issued' AND expires_at > now on
// the same row), matching the sweep issuance already runs. A finished intent with
// both legs terminal, or an expired one, keeps no lease. Leases of other owners are
// touched only by the expiry rule issuance itself applies to this lead.
export async function settleProvenTelnyxLeases(userId: string, leadId?: string) {
  if (leadId === undefined) {
    await prisma.$executeRaw`
      WITH expired AS (
        UPDATE call_intents SET state = 'expired'
        WHERE provider = 'telnyx' AND state = 'issued' AND parent_call_sid IS NULL
          AND telnyx_parent_call_control_id IS NULL AND telnyx_dispatch_state IS NULL
          AND expires_at <= clock_timestamp() AND user_id = ${userId}::uuid
        RETURNING id)
      DELETE FROM call_intent_leases WHERE intent_id IN (SELECT id FROM expired)`;
  } else {
    await prisma.$executeRaw`
      WITH expired AS (
        UPDATE call_intents SET state = 'expired'
        WHERE provider = 'telnyx' AND state = 'issued' AND parent_call_sid IS NULL
          AND telnyx_parent_call_control_id IS NULL AND telnyx_dispatch_state IS NULL
          AND expires_at <= clock_timestamp() AND (user_id = ${userId}::uuid OR lead_id = ${leadId})
        RETURNING id)
      DELETE FROM call_intent_leases WHERE intent_id IN (SELECT id FROM expired)`;
  }
  await prisma.$executeRaw`
    DELETE FROM call_intent_leases AS l USING call_intents AS i
    WHERE l.intent_id = i.id AND i.user_id = ${userId}::uuid AND i.provider = 'telnyx'
      AND (i.state = 'expired' OR (i.finished_at IS NOT NULL AND i.telnyx_child_call_control_id IS NOT NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')
        AND i.child_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')))`;
}

const load = (userId: string, intentId: string) => prisma.$transaction(tx => tx.$queryRaw<TelnyxIntentRow[]>`
  SELECT id, user_id AS "userId", lead_id AS "leadId", state, caller_number AS "callerNumber", destination,
    telnyx_phone_number_id AS "phoneNumberId",
    telnyx_parent_call_control_id AS "parentControlId", telnyx_child_call_control_id AS "childControlId",
    telnyx_call_session_id AS "sessionId", telnyx_child_call_session_id AS "childSessionId", telnyx_parent_leg_id AS "parentLegId", telnyx_child_leg_id AS "childLegId",
    telnyx_dispatch_state AS "dispatchState",
    parent_status AS "parentStatus", child_status AS "childStatus", finished_at AS "finishedAt"
  FROM call_intents
  WHERE id = ${intentId}::uuid AND user_id = ${userId}::uuid AND provider = 'telnyx'`);

// Active-call absence is not a terminal proof. Telnyx documents call status as
// available about ten minutes after hangup, so a miss must keep the lease.
// Explicit Hang up sends provider hangup for the persisted legs only. It does
// not write a terminal status or delete the lease; webhooks still prove both legs.
export async function hangupOwnedTelnyxIntent(userId: string, intentId: string): Promise<"absent" | "held" | "requested" | "settled"> {
  loadTelnyxConfig();
  const rows = await prisma.$queryRaw<{ parentControlId: string | null; childControlId: string | null; finishedAt: Date | null; state: string }[]>`
    SELECT telnyx_parent_call_control_id AS "parentControlId",
      telnyx_child_call_control_id AS "childControlId",
      finished_at AS "finishedAt", state
    FROM call_intents
    WHERE id = ${intentId}::uuid AND user_id = ${userId}::uuid AND provider = 'telnyx'
    LIMIT 1`;
  const intent = rows[0];
  if (!intent) return "absent";
  if (intent.finishedAt || intent.state === "expired" || intent.state === "canceled") return "settled";
  const ids = [...new Set([intent.parentControlId, intent.childControlId].filter((id): id is string => typeof id === "string" && isTelnyxControlId(id)))];
  if (!ids.length) return "held";
  for (const id of ids) await hangupLeg(id, randomUUID());
  return "requested";
}

type ReconcileDeps = { legState: typeof telnyxLegState; apply: typeof applyTelnyxLeg; hangup: typeof hangupLeg };

// A lost hangup webhook leaves a bound intent held forever. Settle it only from a
// provider record of the persisted leg (is_alive=false); unknown keeps the lease.
// When one leg is proven ended, the other gets the same hangup the webhook issues.
// No-child dispatch other than rejected stays held: a child may exist unobserved.
async function settleEndedLegs(intent: TelnyxIntentRow, deps: ReconcileDeps): Promise<"held" | "settled"> {
  if (intent.state !== "bound" || !intent.parentControlId || !intent.sessionId) return "held";
  const parentState = terminal(intent.parentStatus) ? "ended" : await deps.legState(intent.parentControlId);
  if (parentState === "unknown") return "held";
  if (parentState === "ended" && !terminal(intent.parentStatus)) {
    const applied = await deps.apply({ intentId: intent.id, controlId: intent.parentControlId, status: "completed" });
    if (applied.finished) return "settled";
  }
  const child = intent.dispatchState === "accepted" ? intent.childControlId : null;
  if (!child || terminal(intent.childStatus)) return "held";
  const childState = await deps.legState(child);
  if (childState === "ended") {
    // No hangup cause is available here; unknown causes are failures (mapHangupCause).
    const applied = await deps.apply({ intentId: intent.id, controlId: child, status: intent.childStatus === "in-progress" ? "completed" : mapHangupCause(undefined) });
    if (applied.finished) return "settled";
    if (applied.hangupControlId) await deps.hangup(applied.hangupControlId, randomUUID());
    return "held";
  }
  if (parentState === "ended") await deps.hangup(child, randomUUID());
  return "held";
}

async function releaseSettledTelnyxLease(intentId: string, userId: string) {
  await prisma.$executeRaw`
    DELETE FROM call_intent_leases AS l USING call_intents AS i
    WHERE l.intent_id = i.id AND i.id = ${intentId}::uuid AND i.user_id = ${userId}::uuid AND i.provider = 'telnyx'
      AND (i.state = 'expired' OR (i.finished_at IS NOT NULL AND i.telnyx_child_call_control_id IS NOT NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')
        AND i.child_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')))`;
}

export async function reconcileTelnyxCallIntent(userId: string, intentId: string, overrides: Partial<ReconcileDeps> = {}): Promise<"absent" | "held" | "settled"> {
  const deps: ReconcileDeps = { legState: telnyxLegState, apply: applyTelnyxLeg, hangup: hangupLeg, ...overrides };
  loadTelnyxConfig();
  const [intent] = await load(userId, intentId);
  if (!intent) return "absent";
  if (intent.finishedAt || intent.state === "expired" || intent.state === "canceled") {
    await releaseSettledTelnyxLease(intent.id, userId);
    return "settled";
  }
  if (intent.state === "bound" && intent.dispatchState === "rejected" && !intent.childControlId && !intent.childStatus && terminal(intent.parentStatus)) {
    await releaseRejectedTelnyxDispatch(intent.id, userId);
    return "settled";
  }
  if (intent.state === "issued") {
    const expired = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE call_intents SET state = 'expired'
      WHERE id = ${intent.id}::uuid AND user_id = ${userId}::uuid AND provider = 'telnyx' AND state = 'issued'
        AND telnyx_parent_call_control_id IS NULL AND telnyx_dispatch_state IS NULL AND parent_call_sid IS NULL
        AND expires_at <= clock_timestamp()
      RETURNING id`;
    if (expired.length) await prisma.$executeRaw`DELETE FROM call_intent_leases WHERE intent_id = ${intent.id}::uuid`;
    return expired.length ? "settled" : "held";
  }
  if ((intent.dispatchState === "uncertain" || intent.dispatchState === "claimed") && intent.parentControlId && intent.sessionId && !intent.childControlId) {
    const observed = await reconcileObservedChild(intent.id, intent.parentControlId, intent.sessionId);
    if (!observed) return "held";
    await storeAccepted(intent.id, intent.parentControlId, intent.sessionId, observed);
    const [accepted] = await load(userId, intentId);
    return accepted ? settleEndedLegs(accepted, deps) : "held";
  }
  return settleEndedLegs(intent, deps);
}

export async function intentForExactParentLeg(input: { controlId: string; sessionId: string; legId: string; connectionId: string }) {
  const config = loadTelnyxConfig();
  if (input.connectionId !== config.connectionId || !isTelnyxControlId(input.controlId) || !legUuid.test(input.sessionId) || !legUuid.test(input.legId)) return null;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM call_intents
    WHERE provider = 'telnyx'
      AND telnyx_parent_call_control_id = ${input.controlId}
      AND telnyx_call_session_id = ${input.sessionId}
      AND telnyx_parent_leg_id = ${input.legId}
      AND telnyx_connection_id = ${input.connectionId}
      /* exact-parent-leg */`;
  return rows.length === 1 ? rows[0].id : null;
}

export function legStatus(eventType: string, hangupCause: string | undefined) {
  if (eventType === "call.hangup") return mapHangupCause(hangupCause);
  if (eventType === "call.answered" || eventType === "call.bridged") return "in-progress";
  if (eventType === "call.initiated") return "ringing";
  return null;
}
