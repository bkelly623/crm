import "server-only";
import { prisma } from "@/lib/prisma";
import { terminalCallStatus } from "@/lib/twilio/call-lifecycle";
import { releaseRejectedTelnyxDispatch, releaseRejectedTelnyxLeases, settleProvenTelnyxLeases } from "./call-lifecycle";

type StatusRow = {
  id: string;
  leadId: string;
  state: string;
  expiresAt: Date;
  parentStatus: string | null;
  childStatus: string | null;
  finishedAt: Date | null;
  childControlId: string | null;
  dispatchState: string | null;
  leaseId: string | null;
};

// Telnyx proof is the child call_control_id. A null Twilio child SID is not a missing call.
export async function readTelnyxIntentStatus(userId: string, id?: string) {
  if (id) await releaseRejectedTelnyxDispatch(id, userId);
  else await releaseRejectedTelnyxLeases(userId);
  await settleProvenTelnyxLeases(userId);
  const rows = id
    ? await prisma.$queryRaw<StatusRow[]>`
      SELECT i.id, i.lead_id AS "leadId", i.state, i.expires_at AS "expiresAt",
        i.parent_status AS "parentStatus", i.child_status AS "childStatus", i.finished_at AS "finishedAt",
        i.telnyx_child_call_control_id AS "childControlId", i.telnyx_dispatch_state AS "dispatchState", l.intent_id AS "leaseId"
      FROM call_intents i
      LEFT JOIN call_intent_leases l ON l.intent_id = i.id AND l.user_id = i.user_id
      WHERE i.user_id = ${userId}::uuid AND i.provider = 'telnyx' AND i.id = ${id}::uuid
      LIMIT 1`
    : await prisma.$queryRaw<StatusRow[]>`
      SELECT i.id, i.lead_id AS "leadId", i.state, i.expires_at AS "expiresAt",
        i.parent_status AS "parentStatus", i.child_status AS "childStatus", i.finished_at AS "finishedAt",
        i.telnyx_child_call_control_id AS "childControlId", i.telnyx_dispatch_state AS "dispatchState", l.intent_id AS "leaseId"
      FROM call_intents i
      LEFT JOIN call_intent_leases l ON l.intent_id = i.id AND l.user_id = i.user_id
      WHERE i.user_id = ${userId}::uuid AND i.provider = 'telnyx'
      ORDER BY (l.intent_id IS NOT NULL) DESC, i.created_at DESC, i.id DESC
      LIMIT 1`;
  const intent = rows[0];
  if (!intent) return null;
  const bothLegs = Boolean(intent.finishedAt && terminalCallStatus(intent.parentStatus) && terminalCallStatus(intent.childStatus) && intent.childControlId);
  const rejectedNoChild = intent.dispatchState === "rejected" && !intent.childControlId && intent.childStatus == null && !intent.finishedAt && terminalCallStatus(intent.parentStatus);
  const terminal = bothLegs || (rejectedNoChild && !intent.leaseId);
  const state = terminal ? "terminal" : intent.state !== "bound" ? intent.state :
    terminalCallStatus(intent.parentStatus) || terminalCallStatus(intent.childStatus) ? "uncertain" :
    intent.childStatus === "in-progress" ? "connected" : intent.childStatus === "ringing" ? "ringing" :
    intent.childStatus ? "dialing" : "uncertain";
  const locked = Boolean(intent.leaseId);
  return {
    id: intent.id, leadId: intent.leadId, state, expiresAt: intent.expiresAt,
    parentStatus: intent.parentStatus, childStatus: intent.childStatus, finishedAt: intent.finishedAt,
    locked, canStartNewIntent: !locked && (terminal || intent.state === "expired" || intent.state === "canceled"),
    recording: "do-not-record" as const,
  };
}
