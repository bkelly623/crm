import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSalesManager, salesLeadScope } from "@/lib/leads/access";

type Actor = { id: string; role: string };

// Unlinked or ambiguous conversations are admin-only. Others see a conversation only
// while its lead is in their current assignment scope.
export function conversationScope(actor: Actor): Prisma.Sql | null {
  if (!salesLeadScope(actor)) return null;
  if (actor.role === "admin") return Prisma.sql`TRUE`;
  if (isSalesManager(actor)) return Prisma.sql`c.lead_id IS NOT NULL`;
  return Prisma.sql`c.lead_id IN (SELECT id FROM leads WHERE setter_id = ${actor.id}::uuid OR closer_id = ${actor.id}::uuid)`;
}

export type ConversationCursor = { at: string; id: string };
export type ConversationRow = {
  id: string; ownedNumber: string; remoteNumber: string; leadId: string | null; linkState: "linked" | "unlinked" | "ambiguous";
  businessName: string | null; contactName: string | null; lastMessageAt: string; unread: number; preview: string; consent: "opted_out" | "opted_in" | null;
};
type Row = { id: string; owned_number: string; remote_number: string; lead_id: string | null; link_state: ConversationRow["linkState"]; business_name: string | null; contact_name: string | null; last_message_at: Date; unread: number; preview: string | null; consent: ConversationRow["consent"] };
const columns = Prisma.sql`
  c.id::text AS id, c.owned_number, c.remote_number, c.lead_id, c.link_state, l.business_name, l.contact_name, c.last_message_at,
  (SELECT count(*)::int FROM sms_messages m WHERE m.conversation_id = c.id AND m.read_at IS NULL) AS unread,
  (SELECT left(m.body, 140) FROM sms_messages m WHERE m.conversation_id = c.id ORDER BY m.received_at DESC, m.id LIMIT 1) AS preview,
  (SELECT s.state FROM sms_consent s WHERE s.owned_number = c.owned_number AND s.remote_number = c.remote_number) AS consent`;
const toRow = (r: Row): ConversationRow => ({
  id: r.id, ownedNumber: r.owned_number, remoteNumber: r.remote_number, leadId: r.lead_id, linkState: r.link_state,
  businessName: r.business_name, contactName: r.contact_name, lastMessageAt: r.last_message_at.toISOString(), unread: r.unread, preview: r.preview ?? "", consent: r.consent,
});

export async function listConversations(scope: Prisma.Sql, cursor: ConversationCursor | null, limit = 30) {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT ${columns} FROM sms_conversations c LEFT JOIN leads l ON l.id = c.lead_id
    WHERE ${scope} ${cursor ? Prisma.sql`AND (c.last_message_at < ${cursor.at}::timestamptz OR (c.last_message_at = ${cursor.at}::timestamptz AND c.id::text COLLATE "C" > ${cursor.id}))` : Prisma.empty}
    ORDER BY c.last_message_at DESC, c.id::text COLLATE "C" ASC LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit).map(toRow);
  const last = page.at(-1);
  return { conversations: page, next: rows.length > limit && last ? { at: last.lastMessageAt, id: last.id } : null };
}

export async function getConversation(scope: Prisma.Sql, id: string) {
  const [row] = await prisma.$queryRaw<Row[]>`SELECT ${columns} FROM sms_conversations c LEFT JOIN leads l ON l.id = c.lead_id WHERE c.id = ${id}::uuid AND ${scope}`;
  return row ? toRow(row) : null;
}

export async function unreadTotal(scope: Prisma.Sql) {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM sms_messages m JOIN sms_conversations c ON c.id = m.conversation_id WHERE m.read_at IS NULL AND ${scope}`;
  return row?.n ?? 0;
}

export type MessageRow = { id: string; body: string; mediaCount: number; receivedAt: string; read: boolean };
// Newest first; `before` continues from the server's cursor.
export async function listMessages(conversationId: string, before: ConversationCursor | null, limit = 50) {
  const rows = await prisma.$queryRaw<{ id: string; body: string; media_count: number; received_at: Date; read_at: Date | null }[]>`
    SELECT id::text AS id, body, media_count, received_at, read_at FROM sms_messages m
    WHERE m.conversation_id = ${conversationId}::uuid
    ${before ? Prisma.sql`AND (m.received_at < ${before.at}::timestamptz OR (m.received_at = ${before.at}::timestamptz AND m.id::text COLLATE "C" > ${before.id}))` : Prisma.empty}
    ORDER BY m.received_at DESC, m.id::text COLLATE "C" ASC LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit).map(r => ({ id: r.id, body: r.body, mediaCount: r.media_count, receivedAt: r.received_at.toISOString(), read: r.read_at !== null }));
  const last = page.at(-1);
  return { messages: page, next: rows.length > limit && last ? { at: last.receivedAt, id: last.id } : null };
}

// Idempotent: marks only currently unread messages received up to `upTo`.
export async function markRead(conversationId: string, upTo: Date) {
  return prisma.$executeRaw`UPDATE sms_messages SET read_at = now() WHERE conversation_id = ${conversationId}::uuid AND read_at IS NULL AND received_at <= ${upTo}`;
}

const cursorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function parseCursor(at: string | null, id: string | null): ConversationCursor | null | "invalid" {
  if (at === null && id === null) return null;
  if (!at || !id || !cursorId.test(id)) return "invalid";
  const date = new Date(at);
  return Number.isNaN(date.getTime()) || date.toISOString() !== at ? "invalid" : { at, id };
}
