import { prisma } from "@/lib/prisma";

// A manual marker is a person's statement that they emailed the lead elsewhere.
// The CRM sends nothing; never label this as an email sent by the CRM.
export type LeadActivity = { id: string; kind: "email_sent_manual"; at: string; mine: boolean };
type Row = { id: string; occurred_at: Date; user_id: string };
const toActivity = (row: Row, viewerId: string): LeadActivity => ({ id: row.id, kind: "email_sent_manual", at: new Date(row.occurred_at).toISOString(), mine: row.user_id === viewerId });

// Null means the additive lead_activities table is not installed or unreadable.
export async function listLeadActivities(leadId: string, viewerId: string, limit = 50): Promise<LeadActivity[] | null> {
  try {
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT id::text AS id, occurred_at, user_id::text AS user_id FROM lead_activities
      WHERE lead_id = ${leadId} AND kind = 'email_sent_manual'
      ORDER BY occurred_at DESC, id ASC LIMIT ${limit}`;
    return rows.map(row => toActivity(row, viewerId));
  } catch { return null; }
}

// Idempotent on clientKey. Returns the persisted row, "conflict" when that key
// belongs to another lead or actor, or null when the table is unavailable.
export async function markEmailSentManually(leadId: string, userId: string, clientKey: string): Promise<{ activity: LeadActivity; created: boolean } | "conflict" | null> {
  try {
    const inserted = await prisma.$executeRaw`
      INSERT INTO lead_activities (lead_id, user_id, kind, client_key)
      VALUES (${leadId}, ${userId}::uuid, 'email_sent_manual', ${clientKey}::uuid)
      ON CONFLICT (client_key) DO NOTHING`;
    const rows = await prisma.$queryRaw<(Row & { lead_id: string })[]>`
      SELECT id::text AS id, occurred_at, user_id::text AS user_id, lead_id FROM lead_activities
      WHERE client_key = ${clientKey}::uuid LIMIT 1`;
    const row = rows[0];
    if (!row) return null;
    if (row.lead_id !== leadId || row.user_id !== userId) return "conflict";
    return { activity: toActivity(row, userId), created: inserted === 1 };
  } catch { return null; }
}
