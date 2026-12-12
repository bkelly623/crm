import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isSalesManager } from "@/lib/leads/access";
import { DIALABLE_SDR_STATUSES } from "@/lib/leads/constants";
import { canonicalPhone, classifyQueue, restartDecision } from "./list-pass-rules";

export class ListPassUnavailable extends Error {
  constructor() { super("schema_inactive"); this.name = "ListPassUnavailable"; }
}

type Profile = { id: string; role: string };
type Db = Prisma.TransactionClient | typeof prisma;

const phoneSql = `CASE WHEN regexp_replace(l.phone, '[^0-9]', '', 'g') ~ '^[1-9][0-9]{7,14}$' THEN '+' || regexp_replace(l.phone, '[^0-9]', '', 'g') ELSE NULL END`;
const dialableSql = DIALABLE_SDR_STATUSES.map(status => `'${status}'`).join(", ");

async function ready(db: Db) {
  const rows = await db.$queryRaw<{ passes: string | null; visits: string | null }[]>`
    SELECT to_regclass('public.list_passes')::text AS passes, to_regclass('public.list_pass_visits')::text AS visits`;
  if (!rows[0]?.passes || !rows[0]?.visits) throw new ListPassUnavailable();
}

async function lockProfile(db: Db, userId: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM profiles WHERE id = ${userId}::uuid FOR UPDATE`;
  if (!rows.length) throw Object.assign(new Error("rejected"), { name: "ListPassRejected" });
}

function uniqueViolation(error: unknown) {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  return code === "P2002" || code === "23505" || (error instanceof Error && error.message.includes("23505"));
}

const destinationSql = `CASE WHEN regexp_replace(ci.destination, '[^0-9]', '', 'g') ~ '^[1-9][0-9]{7,14}$' THEN '+' || regexp_replace(ci.destination, '[^0-9]', '', 'g') ELSE NULL END`;

async function seed(db: Db, passId: string, userId: string, listId: string) {
  await db.$executeRawUnsafe(`
    INSERT INTO list_pass_visits (pass_id, phone, lead_id, reason, intent_id)
    SELECT $1::uuid, canon.phone, canon.lead_id, 'attempt', canon.intent_id
    FROM (
      SELECT DISTINCT ON (phone) phone, lead_id, intent_id FROM (
        SELECT ${destinationSql} AS phone, l.id AS lead_id, ci.id AS intent_id, ci.created_at
        FROM call_intents ci
        JOIN leads l ON l.id = ci.lead_id
        JOIN lead_list_memberships m ON m.lead_id = l.id AND m.list_id = $3
        WHERE ci.user_id = $2::uuid
      ) raw
      WHERE phone IS NOT NULL
      ORDER BY phone, created_at DESC
    ) canon
    ON CONFLICT (pass_id, phone) DO NOTHING
  `, passId, userId, listId);
}

export async function resumeNamedList(profile: Profile, listId: string, db?: Prisma.TransactionClient) {
  const run = async (tx: Db) => {
    await ready(tx);
    await lockProfile(tx, profile.id);
    const openPass = async () => tx.$queryRaw<{ id: string; version: number }[]>`
      SELECT id, version FROM list_passes
      WHERE user_id = ${profile.id}::uuid AND list_id = ${listId} AND closed_at IS NULL
      FOR UPDATE`;
    const open = await openPass();
    if (open.length === 1) return { id: open[0].id, version: Number(open[0].version) };
    const id = randomUUID();
    const [{ version }] = await tx.$queryRaw<{ version: number }[]>`
      SELECT COALESCE(MAX(version), 0) + 1 AS version FROM list_passes
      WHERE user_id = ${profile.id}::uuid AND list_id = ${listId}`;
    try {
      await tx.$executeRaw`
        INSERT INTO list_passes (id, user_id, list_id, version)
        VALUES (${id}::uuid, ${profile.id}::uuid, ${listId}, ${version})`;
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      const winner = await openPass();
      if (winner.length === 1) return { id: winner[0].id, version: Number(winner[0].version) };
      throw error;
    }
    await seed(tx, id, profile.id, listId);
    return { id, version: Number(version) };
  };
  return db ? run(db) : prisma.$transaction(tx => run(tx));
}

export async function nextNamedLead(profile: Profile, listId: string, passId: string, db: Db = prisma) {
  const manager = isSalesManager(profile);
  const rows = await db.$queryRawUnsafe<{ id: string; business_name: string; contact_name: string | null; email: string | null; phone: string | null; sdr_status: string; industry: string | null; location: string | null; website: string | null }[]>(`
    SELECT l.id, l.business_name, l.contact_name, l.email, l.phone, l.sdr_status, l.industry, l.location, l.website
    FROM leads l
    JOIN lead_list_memberships m ON m.lead_id = l.id AND m.list_id = $2
    WHERE l.segment = 'active'
      AND l.sdr_status IN (${dialableSql})
      AND l.phone IS NOT NULL AND l.phone <> ''
      AND ($4::boolean OR l.setter_id = $1::uuid OR l.closer_id = $1::uuid)
      AND ${phoneSql} IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM list_pass_visits v
        WHERE v.pass_id = $3::uuid AND v.phone = ${phoneSql}
      )
      AND NOT EXISTS (
        SELECT 1 FROM calls c
        WHERE c.lead_id = l.id
          AND c.status IN ('failed', 'busy', 'no_answer', 'canceled')
          AND c.started_at >= clock_timestamp() - interval '24 hours'
      )
    ORDER BY l.business_name ASC, l.id ASC
    LIMIT 1
  `, profile.id, listId, passId, manager);
  const lead = rows[0] ? {
    id: rows[0].id, businessName: rows[0].business_name, contactName: rows[0].contact_name, email: rows[0].email, phone: rows[0].phone,
    sdrStatus: rows[0].sdr_status, industry: rows[0].industry, location: rows[0].location, website: rows[0].website,
  } : null;
  if (lead) return { lead, exhausted: false, heldBack: false };
  const [counts] = await db.$queryRawUnsafe<{ unvisited: number; eligible: number }[]>(`
    SELECT
      count(*) FILTER (WHERE ${phoneSql} IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM list_pass_visits v WHERE v.pass_id = $3::uuid AND v.phone = ${phoneSql}
      ))::int AS unvisited,
      count(*) FILTER (WHERE ${phoneSql} IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM list_pass_visits v WHERE v.pass_id = $3::uuid AND v.phone = ${phoneSql}
      ) AND l.segment = 'active' AND l.sdr_status IN (${dialableSql})
        AND l.phone IS NOT NULL AND l.phone <> ''
        AND ($4::boolean OR l.setter_id = $1::uuid OR l.closer_id = $1::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM calls c WHERE c.lead_id = l.id
            AND c.status IN ('failed', 'busy', 'no_answer', 'canceled')
            AND c.started_at >= clock_timestamp() - interval '24 hours'
        ))::int AS eligible
    FROM leads l
    JOIN lead_list_memberships m ON m.lead_id = l.id AND m.list_id = $2
  `, profile.id, listId, passId, manager);
  return { lead: null, ...classifyQueue(null, counts?.unvisited ?? 0, counts?.eligible ?? 0) };
}

export async function markListAttempt(tx: Prisma.TransactionClient, input: { userId: string; listId: string; passId: string; version: number; leadId: string; phone: string; intentId: string }) {
  await ready(tx);
  await lockProfile(tx, input.userId);
  const phone = canonicalPhone(input.phone);
  if (!phone) throw Object.assign(new Error("rejected"), { name: "ListPassRejected" });
  const locked = await tx.$queryRaw<{ id: string; version: number }[]>`
    SELECT id, version FROM list_passes
    WHERE id = ${input.passId}::uuid AND user_id = ${input.userId}::uuid AND list_id = ${input.listId} AND closed_at IS NULL
    FOR UPDATE`;
  if (locked.length !== 1 || Number(locked[0].version) !== input.version) throw Object.assign(new Error("conflict"), { name: "ListPassRejected" });
  const member = await tx.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok FROM lead_list_memberships WHERE lead_id = ${input.leadId} AND list_id = ${input.listId}`;
  if (!member.length) throw Object.assign(new Error("rejected"), { name: "ListPassRejected" });
  await tx.$executeRaw`
    INSERT INTO list_pass_visits (pass_id, phone, lead_id, reason, intent_id)
    VALUES (${input.passId}::uuid, ${phone}, ${input.leadId}, 'attempt', ${input.intentId}::uuid)
    ON CONFLICT (pass_id, phone) DO NOTHING`;
  const owner = await tx.$queryRaw<{ intent_id: string | null }[]>`
    SELECT intent_id::text AS intent_id FROM list_pass_visits WHERE pass_id = ${input.passId}::uuid AND phone = ${phone}`;
  if (owner[0] && owner[0].intent_id !== input.intentId) throw Object.assign(new Error("reserved"), { name: "ListPassConflict" });
}

export async function skipNamedLead(profile: Profile, input: { listId: string; passId: string; version: number; leadId: string }, db?: Prisma.TransactionClient) {
  const run = async (tx: Db) => {
    await ready(tx);
    await lockProfile(tx, profile.id);
    const locked = await tx.$queryRaw<{ version: number }[]>`
      SELECT version FROM list_passes
      WHERE id = ${input.passId}::uuid AND user_id = ${profile.id}::uuid AND list_id = ${input.listId} AND closed_at IS NULL
      FOR UPDATE`;
    if (locked.length !== 1 || Number(locked[0].version) !== input.version) throw Object.assign(new Error("conflict"), { name: "ListPassRejected" });
    const manager = isSalesManager(profile);
    const leads = await tx.$queryRaw<{ id: string; phone: string | null }[]>`
      SELECT l.id, l.phone FROM leads l
      JOIN lead_list_memberships m ON m.lead_id = l.id AND m.list_id = ${input.listId}
      WHERE l.id = ${input.leadId}
        AND (${manager}::boolean OR l.setter_id = ${profile.id}::uuid OR l.closer_id = ${profile.id}::uuid)`;
    const phone = canonicalPhone(leads[0]?.phone);
    if (!phone) throw Object.assign(new Error("rejected"), { name: "ListPassRejected" });
    await tx.$executeRaw`
      INSERT INTO list_pass_visits (pass_id, phone, lead_id, reason)
      VALUES (${input.passId}::uuid, ${phone}, ${input.leadId}, 'skip')
      ON CONFLICT (pass_id, phone) DO NOTHING`;
    return { skipped: true };
  };
  return db ? run(db) : prisma.$transaction(tx => run(tx));
}

export async function restartNamedList(profile: Profile, input: { listId: string; passId: string; version: number; confirm: boolean }, db?: Prisma.TransactionClient) {
  const run = async (tx: Db) => {
    await ready(tx);
    await lockProfile(tx, profile.id);
    const lease = await tx.callIntentLease.findFirst({ where: { userId: profile.id } });
    const owned = await tx.$queryRaw<{ id: string; version: number; closed: boolean }[]>`
      SELECT id, version, closed_at IS NOT NULL AS closed FROM list_passes
      WHERE id = ${input.passId}::uuid AND user_id = ${profile.id}::uuid AND list_id = ${input.listId}
      FOR UPDATE`;
    const open = await tx.$queryRaw<{ id: string; version: number }[]>`
      SELECT id, version FROM list_passes
      WHERE user_id = ${profile.id}::uuid AND list_id = ${input.listId} AND closed_at IS NULL
      FOR UPDATE`;
    if (!owned.length) throw Object.assign(new Error("conflict"), { name: "ListPassRestart" });
    const current = open[0] ?? null;
    const closed = !current || current.id !== input.passId;
    const successor = closed ? current?.version ?? null : null;
    const counts = current ? await nextNamedLead(profile, input.listId, current.id, tx) : { exhausted: false };
    const decision = restartDecision({
      confirm: input.confirm, lease: Boolean(lease), exhausted: counts.exhausted === true,
      expectedPassId: input.passId, expectedVersion: input.version,
      openPassId: current?.id ?? null, openVersion: current ? Number(current.version) : null,
      closed, successorVersion: successor === null ? null : Number(successor),
    });
    if (decision === "already" && current) return { pass: { id: current.id, version: Number(current.version) }, restarted: false };
    if (decision !== "ok" || !current) {
      const error = new Error(decision);
      error.name = "ListPassRestart";
      throw error;
    }
    await tx.$executeRaw`UPDATE list_passes SET closed_at = clock_timestamp() WHERE id = ${current.id}::uuid`;
    const id = randomUUID();
    const version = Number(current.version) + 1;
    await tx.$executeRaw`
      INSERT INTO list_passes (id, user_id, list_id, version)
      VALUES (${id}::uuid, ${profile.id}::uuid, ${input.listId}, ${version})`;
    return { pass: { id, version }, restarted: true };
  };
  return db ? run(db) : prisma.$transaction(tx => run(tx));
}
