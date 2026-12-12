import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { salesLeadScope } from "@/lib/leads/access";
import { DIALABLE_SDR_STATUSES } from "@/lib/leads/constants";
import { isTelnyxPhoneId, loadTelnyxConfig, TelnyxFlowError } from "./config";
import { ownedTelnyxNumber } from "./numbers";

export { TelnyxFlowError } from "./config";

const eligibleLead = { segment: "active" as const, sdrStatus: { in: [...DIALABLE_SDR_STATUSES] } };

function destination(phone: string | null) {
  if (!phone || !/^\+[0-9 ()-]+$/.test(phone)) throw new TelnyxFlowError("forbidden");
  const normalized = phone.replace(/[ ()-]/g, "");
  if (!/^\+[1-9][0-9]{7,14}$/.test(normalized)) throw new TelnyxFlowError("forbidden");
  return normalized;
}

// Persistence uses the review-only columns. Until TELNYX_SCHEMA_READY=true the
// insert is refused. A daily attempt count does not gate this insert.
export async function issueTelnyxCallIntent(userId: string, input: { leadId: string; callerIdSid: string; listId?: string; passId?: string; passVersion?: number }) {
  const config = loadTelnyxConfig();
  if (!isTelnyxPhoneId(input.callerIdSid)) throw new TelnyxFlowError("invalid_caller");
  const profile = await prisma.profile.findUnique({ where: { id: userId } });
  const scope = profile && salesLeadScope(profile);
  if (!scope || !await prisma.lead.findFirst({ where: { AND: [scope, { id: input.leadId, ...eligibleLead }] } })) throw new TelnyxFlowError("forbidden");
  const caller = await ownedTelnyxNumber(input.callerIdSid);
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM profiles WHERE id = ${userId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`;
    const current = await tx.profile.findUnique({ where: { id: userId } });
    const currentScope = current && salesLeadScope(current);
    if (!currentScope) throw new TelnyxFlowError("forbidden");
    const lead = await tx.lead.findFirst({ where: { AND: [currentScope, { id: input.leadId, ...eligibleLead }] } });
    if (!lead) throw new TelnyxFlowError("forbidden");
    const to = destination(lead.phone);
    const expired = await tx.$queryRaw<{ id: string }[]>`
      UPDATE call_intents SET state = 'expired'
      WHERE provider = 'telnyx' AND state = 'issued' AND parent_call_sid IS NULL
        AND telnyx_parent_call_control_id IS NULL AND telnyx_dispatch_state IS NULL
        AND expires_at <= clock_timestamp()
        AND (user_id = ${userId}::uuid OR lead_id = ${lead.id}) RETURNING id`;
    if (expired.length) await tx.callIntentLease.deleteMany({ where: { intentId: { in: expired.map(row => row.id) } } });
    if (await tx.callIntentLease.findFirst({ where: { OR: [{ userId }, { leadId: lead.id }] } })) throw new TelnyxFlowError("reserved");
    // pg_advisory_xact_lock returns void. Prisma $queryRaw cannot deserialize that column (P2010).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`telnyx:${caller.phoneNumber}`}, 0))`;
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + 60000);
    await tx.$queryRaw`
      INSERT INTO call_intents (
        id, user_id, lead_id, provider, account_sid, caller_id_sid, caller_number, destination,
        state, created_at, expires_at, telnyx_connection_id, telnyx_phone_number_id
      ) VALUES (
        ${id}::uuid, ${userId}::uuid, ${lead.id}, 'telnyx', NULL, NULL, ${caller.phoneNumber}, ${to},
        'issued', ${now}, ${expiresAt}, ${config.connectionId}, ${caller.id}
      )`;
    await tx.$executeRaw`
      INSERT INTO call_intent_leases (intent_id, user_id, lead_id)
      VALUES (${id}::uuid, ${userId}::uuid, ${lead.id})`;
    if (input.listId && input.passId && input.passVersion) {
      try {
        const { markListAttempt } = await import("@/lib/dialer/list-pass");
        await markListAttempt(tx, { userId, listId: input.listId, passId: input.passId, version: input.passVersion, leadId: lead.id, phone: to, intentId: id });
      } catch (error) {
        if (error instanceof Error && error.name === "ListPassConflict") throw new TelnyxFlowError("reserved");
        if (error instanceof Error && (error.name === "ListPassUnavailable" || error.name === "ListPassRejected")) throw new TelnyxFlowError(error.name === "ListPassRejected" ? "forbidden" : "schema_inactive");
        throw error;
      }
    }
    return { id, expiresAt };
  });
}
