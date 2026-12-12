import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertLocalUrl } from "./guard";
import { getCurrentProfile } from "@/lib/auth";
vi.mock("server-only", () => ({}));
import { prisma } from "@/lib/prisma";
import { GET as nextLead } from "@/app/api/dialer/next-lead/route";
import { POST as listPassRoute } from "@/app/api/dialer/list-passes/route";
import { markListAttempt, nextNamedLead, restartNamedList, resumeNamedList, skipNamedLead } from "@/lib/dialer/list-pass";

const url = assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "");
const db = new PrismaClient({ datasourceUrl: url, log: [] });
const tables = ["profiles", "leads", "tasks", "calls", "smart_views", "org_settings", "tags", "lead_tags", "lead_lists", "lead_list_memberships", "call_intents", "call_intent_leases"];
const ns = `list-pass-${randomUUID()}`;
const ownerId = randomUUID();
const otherId = randomUUID();
const clientId = randomUUID();
const listId = `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
const leads = { a: `${ns}-a`, dup: `${ns}-dup`, b: `${ns}-b`, c: `${ns}-c` };
let createdSchema = false;
const extraListIds: string[] = [];
const extraLeadIds: string[] = [];
let baseline: unknown;
let verified = false;

function statements(sql: string) {
  const out: string[] = [];
  let current = "";
  let dollar = false;
  for (const line of sql.replace(/^--.*$/gm, "").split("\n")) {
    const marks = line.match(/\$\$/g)?.length ?? 0;
    if (marks % 2 === 1) dollar = !dollar;
    current += `${line}\n`;
    if (!dollar && /;\s*$/.test(line)) {
      const statement = current.trim();
      current = "";
      if (statement) out.push(statement);
    }
  }
  if (current.trim()) throw new Error("List-pass SQL did not split cleanly");
  return out;
}

async function snapshot() {
  return Promise.all(tables.map(table => db.$queryRaw(Prisma.sql`SELECT count(*)::int AS count, md5(coalesce(string_agg(row_to_json(t)::text, '' ORDER BY row_to_json(t)::text), '')) AS digest FROM ${Prisma.raw(`"${table}"`)} t`)));
}

async function intent(id: string, leadId: string, userId = ownerId) {
  await db.$executeRaw`
    INSERT INTO call_intents (
      id, user_id, lead_id, account_sid, caller_id_sid, caller_number, destination, state, expires_at
    ) VALUES (
      ${id}::uuid, ${userId}::uuid, ${leadId}, ${"AC" + "0".repeat(32)}, ${"PN" + "1".repeat(32)}, '+12025550100', '+12025550101',
      'issued', clock_timestamp() + interval '1 minute'
    )`;
}

beforeAll(async () => {
  for (const client of [db, prisma]) expect(await client.$queryRaw`SELECT current_database() AS db, inet_server_port() AS port`).toEqual([{ db: "crm_local_staging", port: 5432 }]);
  verified = true;
  baseline = await snapshot();
  const present = await db.$queryRaw<{ passes: string | null }[]>`SELECT to_regclass('public.list_passes')::text AS passes`;
  if (!present[0]?.passes) {
    const sql = readFileSync(new URL("../../docs/schema-drafts/list-passes.sql", import.meta.url), "utf8");
    for (const statement of statements(sql)) await db.$executeRawUnsafe(statement);
    createdSchema = true;
  }
});

afterAll(async () => {
  try {
    if (!verified) return;
    await db.$executeRaw`DELETE FROM list_pass_visits WHERE pass_id IN (SELECT id FROM list_passes WHERE user_id IN (${ownerId}::uuid, ${otherId}::uuid, ${clientId}::uuid))`;
    await db.$executeRaw`DELETE FROM list_passes WHERE user_id IN (${ownerId}::uuid, ${otherId}::uuid, ${clientId}::uuid)`;
    await db.callIntentLease.deleteMany({ where: { userId: { in: [ownerId, otherId, clientId] } } });
    await db.callIntent.deleteMany({ where: { userId: { in: [ownerId, otherId, clientId] } } });
    await db.call.deleteMany({ where: { userId: { in: [ownerId, otherId, clientId] } } });
    await db.leadListMembership.deleteMany({ where: { listId: { in: [listId, ...extraListIds] } } });
    await db.leadList.deleteMany({ where: { id: { in: [listId, ...extraListIds] } } });
    await db.lead.deleteMany({ where: { id: { in: [...Object.values(leads), ...extraLeadIds] } } });
    await db.profile.deleteMany({ where: { id: { in: [ownerId, otherId, clientId] } } });
    if (createdSchema) {
      await db.$executeRawUnsafe("DROP TABLE IF EXISTS list_pass_visits");
      await db.$executeRawUnsafe("DROP TABLE IF EXISTS list_passes");
    }
    expect(await snapshot()).toEqual(baseline);
  } finally {
    await Promise.all([db.$disconnect(), prisma.$disconnect()]);
  }
});

it("rolls back a synthetic pass: attempt A reloads as B, skip B reaches C, and phones are not redialed", async () => {
  await expect(prisma.$transaction(async tx => {
    await tx.profile.createMany({ data: [
      { id: ownerId, email: `${ns}-owner@example.invalid`, role: "sales_rep" },
      { id: otherId, email: `${ns}-other@example.invalid`, role: "sales_rep" },
    ] });
    await tx.lead.createMany({ data: [
      { id: leads.a, businessName: "Alpha Co", phone: "+1 (202) 555-0101", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
      { id: leads.dup, businessName: "Zulu Duplicate", phone: "+1 202-555-0101", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
      { id: leads.b, businessName: "Bravo Co", phone: "+12025550102", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
      { id: leads.c, businessName: "Charlie Co", phone: "+12025550103", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
    ] });
    await tx.leadList.create({ data: { id: listId, ownerId, name: ns, nameKey: ns } });
    await tx.leadListMembership.createMany({ data: Object.values(leads).map(leadId => ({ leadId, listId })) });
    const owner = { id: ownerId, role: "sales_rep" };
    const pass = await resumeNamedList(owner, listId, tx);
    expect((await nextNamedLead(owner, listId, pass.id, tx)).lead?.id).toBe(leads.a);
    const attempt = randomUUID();
    await tx.$executeRaw`
      INSERT INTO call_intents (
        id, user_id, lead_id, account_sid, caller_id_sid, caller_number, destination, state, expires_at
      ) VALUES (
        ${attempt}::uuid, ${ownerId}::uuid, ${leads.a}, ${"AC" + "0".repeat(32)}, ${"PN" + "1".repeat(32)}, '+12025550100', '+12025550101',
        'issued', clock_timestamp() + interval '1 minute'
      )`;
    await markListAttempt(tx, { userId: ownerId, listId, passId: pass.id, version: pass.version, leadId: leads.a, phone: "+1 (202) 555-0101", intentId: attempt });
    const reloaded = await nextNamedLead(owner, listId, pass.id, tx);
    expect(reloaded.lead?.id).toBe(leads.b);
    await skipNamedLead(owner, { listId, passId: pass.id, version: pass.version, leadId: leads.b }, tx);
    expect((await nextNamedLead(owner, listId, pass.id, tx)).lead?.id).toBe(leads.c);
    await tx.call.create({ data: { leadId: leads.c, userId: ownerId, status: "failed", startedAt: new Date() } });
    const held = await nextNamedLead(owner, listId, pass.id, tx);
    expect(held).toMatchObject({ lead: null, exhausted: false, heldBack: true });
    await expect(restartNamedList(owner, { listId, passId: pass.id, version: pass.version, confirm: true }, tx)).rejects.toMatchObject({ message: "not-exhausted" });
    throw new Error("ROLLBACK_SYNTHETIC_PASS");
  })).rejects.toThrow("ROLLBACK_SYNTHETIC_PASS");
  expect(await db.profile.count({ where: { id: ownerId } })).toBe(0);
});

it("keeps one visit under replayed and concurrent skip, attempt, and restart", async () => {
  await db.profile.createMany({ data: [
    { id: ownerId, email: `${ns}-owner@example.invalid`, role: "sales_rep" },
    { id: otherId, email: `${ns}-other@example.invalid`, role: "sales_rep" },
    { id: clientId, email: `${ns}-client@example.invalid`, role: "client" },
  ] });
  await db.lead.createMany({ data: [
    { id: leads.a, businessName: "Alpha Co", phone: "+12025550101", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
    { id: leads.dup, businessName: "Zulu Duplicate", phone: "+1 202-555-0101", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
    { id: leads.b, businessName: "Bravo Co", phone: "+12025550102", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
    { id: leads.c, businessName: "Charlie Co", phone: "+12025550103", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
  ] });
  await db.leadList.create({ data: { id: listId, ownerId, name: ns, nameKey: ns } });
  await db.leadListMembership.createMany({ data: Object.values(leads).map(leadId => ({ leadId, listId })) });
  const owner = { id: ownerId, role: "sales_rep" };
  vi.mocked(getCurrentProfile).mockResolvedValue({ ...owner, email: `${ns}@example.invalid`, fullName: ns, active: true, ghlUserId: null } as never);
  const first = await nextLead(new Request(`http://127.0.0.1/api/dialer/next-lead?listId=${listId}&pass=server`));
  const opened = await first.json();
  expect(first.status).toBe(200);
  expect(opened.lead.id).toBe(leads.a);
  const attempt = randomUUID();
  const replay = randomUUID();
  await intent(attempt, leads.a);
  await intent(replay, leads.dup);
  const attempts = await Promise.allSettled([
    prisma.$transaction(tx => markListAttempt(tx, { userId: ownerId, listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.a, phone: "+12025550101", intentId: attempt })),
    prisma.$transaction(tx => markListAttempt(tx, { userId: ownerId, listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.dup, phone: "+1 (202) 555-0101", intentId: replay })),
  ]);
  expect(attempts.filter(race => race.status === "fulfilled")).toHaveLength(1);
  expect(attempts.filter(race => race.status === "rejected")).toHaveLength(1);
  vi.mocked(getCurrentProfile).mockResolvedValue({ ...owner, email: `${ns}@example.invalid`, fullName: ns, active: true, ghlUserId: null } as never);
  const reloaded = await nextLead(new Request(`http://127.0.0.1/api/dialer/next-lead?listId=${listId}&pass=server`));
  expect((await reloaded.json()).lead.id).toBe(leads.b);
  const skips = await Promise.allSettled([
    skipNamedLead(owner, { listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.b }),
    skipNamedLead(owner, { listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.b }),
  ]);
  expect(skips.every(race => race.status === "fulfilled")).toBe(true);
  expect(await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM list_pass_visits WHERE pass_id = ${opened.pass.id}::uuid AND phone = '+12025550102'`).toEqual([{ n: 1 }]);
  const afterSkip = await nextLead(new Request(`http://127.0.0.1/api/dialer/next-lead?listId=${listId}&pass=server`));
  expect((await afterSkip.json()).lead.id).toBe(leads.c);
  vi.mocked(getCurrentProfile).mockResolvedValue({ id: otherId, role: "sales_rep", email: `${ns}@example.invalid`, fullName: ns, active: true, ghlUserId: null } as never);
  expect((await nextLead(new Request(`http://127.0.0.1/api/dialer/next-lead?listId=${listId}&pass=server`))).status).toBe(404);
  await expect(skipNamedLead({ id: otherId, role: "sales_rep" }, { listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.c })).rejects.toMatchObject({ name: "ListPassRejected" });
  vi.mocked(getCurrentProfile).mockResolvedValue({ id: clientId, role: "client", email: `${ns}@example.invalid`, fullName: ns, active: true, ghlUserId: null } as never);
  expect((await nextLead(new Request(`http://127.0.0.1/api/dialer/next-lead?listId=${listId}&pass=server`))).status).toBe(403);
  vi.mocked(getCurrentProfile).mockResolvedValue({ ...owner, email: `${ns}@example.invalid`, fullName: ns, active: true, ghlUserId: null } as never);
  const cooled = await db.call.create({ data: { leadId: leads.c, userId: ownerId, status: "failed", startedAt: new Date() } });
  const held = await nextNamedLead(owner, listId, opened.pass.id);
  expect(held).toMatchObject({ lead: null, exhausted: false, heldBack: true });
  const blocked = await listPassRoute(new Request("http://127.0.0.1/api/dialer/list-passes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restart", listId, passId: opened.pass.id, version: opened.pass.version, confirm: true }) }));
  expect(blocked.status).toBe(409);
  await db.call.delete({ where: { id: cooled.id } });
  expect((await nextNamedLead(owner, listId, opened.pass.id)).lead?.id).toBe(leads.c);
  expect((await listPassRoute(new Request("http://127.0.0.1/api/dialer/list-passes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "skip", listId, passId: opened.pass.id, version: opened.pass.version, leadId: leads.c }) }))).status).toBe(200);
  expect((await nextNamedLead(owner, listId, opened.pass.id)).exhausted).toBe(true);
  const unconfirmed = await listPassRoute(new Request("http://127.0.0.1/api/dialer/list-passes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restart", listId, passId: opened.pass.id, version: opened.pass.version, confirm: false }) }));
  expect(unconfirmed.status).toBe(409);
  await db.callIntentLease.create({ data: { intentId: attempt, userId: ownerId, leadId: leads.a } });
  await expect(restartNamedList(owner, { listId, passId: opened.pass.id, version: opened.pass.version, confirm: true })).rejects.toMatchObject({ message: "lease" });
  await db.callIntentLease.delete({ where: { intentId: attempt } });
  const restarts = await Promise.allSettled([
    restartNamedList(owner, { listId, passId: opened.pass.id, version: opened.pass.version, confirm: true }),
    restartNamedList(owner, { listId, passId: opened.pass.id, version: opened.pass.version, confirm: true }),
  ]);
  const fulfilled = restarts.filter(race => race.status === "fulfilled") as PromiseFulfilledResult<{ restarted: boolean }>[];
  const rejected = restarts.filter(race => race.status === "rejected") as PromiseRejectedResult[];
  expect(rejected.map(race => race.reason instanceof Error ? race.reason.message : String(race.reason))).toEqual([]);
  expect(fulfilled).toHaveLength(2);
  expect(fulfilled.filter(race => race.value.restarted)).toHaveLength(1);
});

it("opens one pass for two tabs, blocks restart behind issuance, scopes skip, and seeds the dialed destination", async () => {
  const owner = { id: ownerId, role: "sales_rep" };
  const emptyList = `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  extraListIds.push(emptyList);
  await db.leadList.create({ data: { id: emptyList, ownerId, name: `${ns}-empty`, nameKey: `${ns}-empty` } });
  const opened = await Promise.all([resumeNamedList(owner, emptyList), resumeNamedList(owner, emptyList)]);
  expect(opened[0].id).toBe(opened[1].id);
  expect(await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM list_passes WHERE list_id = ${emptyList} AND closed_at IS NULL`).toEqual([{ n: 1 }]);
  const moved = `${ns}-moved`;
  const seeded = `${ns}-seeded`;
  extraLeadIds.push(moved, seeded);
  await db.lead.createMany({ data: [
    { id: moved, businessName: "Moved Co", phone: "+12025550121", setterId: otherId, segment: "active", sdrStatus: "no_contact" },
    { id: seeded, businessName: "Seed Co", phone: "+12025550111", setterId: ownerId, segment: "active", sdrStatus: "no_contact" },
  ] });
  await db.leadListMembership.createMany({ data: [{ leadId: moved, listId: emptyList }, { leadId: seeded, listId: emptyList }] });
  await expect(skipNamedLead(owner, { listId: emptyList, passId: opened[0].id, version: opened[0].version, leadId: moved })).rejects.toMatchObject({ name: "ListPassRejected" });
  const dialed = randomUUID();
  await db.$executeRaw`
    INSERT INTO call_intents (
      id, user_id, lead_id, account_sid, caller_id_sid, caller_number, destination, state, expires_at
    ) VALUES (
      ${dialed}::uuid, ${ownerId}::uuid, ${seeded}, ${"AC" + "0".repeat(32)}, ${"PN" + "1".repeat(32)}, '+12025550100', '+12025550999',
      'issued', clock_timestamp() + interval '1 minute'
    )`;
  const seededPass = await resumeNamedList(owner, emptyList);
  expect(seededPass.id).toBe(opened[0].id);
  expect(await db.$queryRaw<{ phone: string }[]>`SELECT phone FROM list_pass_visits WHERE pass_id = ${seededPass.id}::uuid AND lead_id = ${seeded}`).toEqual([]);
  const freshList = `c${randomUUID().replaceAll("-", "").slice(0, 24)}`;
  extraListIds.push(freshList);
  await db.leadList.create({ data: { id: freshList, ownerId, name: `${ns}-fresh`, nameKey: `${ns}-fresh` } });
  await db.leadListMembership.create({ data: { leadId: seeded, listId: freshList } });
  const fresh = await resumeNamedList(owner, freshList);
  expect(await db.$queryRaw<{ phone: string; intent_id: string }[]>`SELECT phone, intent_id::text AS intent_id FROM list_pass_visits WHERE pass_id = ${fresh.id}::uuid`).toEqual([{ phone: "+12025550999", intent_id: dialed }]);
  expect((await nextNamedLead(owner, freshList, fresh.id)).lead?.id).toBe(seeded);
  let releaseHold: () => void = () => {};
  const hold = new Promise<void>(resolve => { releaseHold = resolve; });
  let markLocked: () => void = () => {};
  const locked = new Promise<void>(resolve => { markLocked = resolve; });
  const issuance = prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM profiles WHERE id = ${ownerId}::uuid FOR UPDATE`;
    await tx.$executeRaw`INSERT INTO call_intent_leases (intent_id, user_id, lead_id) VALUES (${dialed}::uuid, ${ownerId}::uuid, ${seeded})`;
    markLocked();
    await hold;
  });
  await locked;
  const pending = restartNamedList(owner, { listId: freshList, passId: fresh.id, version: fresh.version, confirm: true });
  const raced = await Promise.race([pending.then(() => "done", () => "done"), new Promise(resolve => setTimeout(() => resolve("blocked"), 400))]);
  expect(raced).toBe("blocked");
  releaseHold();
  await issuance;
  await expect(pending).rejects.toMatchObject({ message: "lease" });
});
