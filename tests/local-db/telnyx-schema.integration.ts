import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { assertLocalUrl } from "./guard";

const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL!) });
const tables = ["profiles", "leads", "tasks", "calls", "smart_views", "org_settings", "tags", "lead_tags", "lead_lists", "lead_list_memberships", "call_intents", "call_intent_leases"];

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
      if (statement && !/^BEGIN;?$/i.test(statement) && !/^COMMIT;?$/i.test(statement)) out.push(statement);
    }
  }
  if (current.trim()) throw new Error("Review SQL did not split cleanly");
  return out;
}

async function snapshot() {
  return Promise.all(tables.map(table => db.$queryRaw(Prisma.sql`SELECT count(*)::int AS count, md5(coalesce(string_agg(row_to_json(t)::text, '' ORDER BY row_to_json(t)::text), '')) AS digest FROM ${Prisma.raw(`"${table}"`)} t`)));
}

afterAll(async () => { await db.$disconnect(); });

it("rehearses the review SQL on the local staging database and rolls it back", async () => {
  const identity = await db.$queryRaw<{ db: string; port: number }[]>`SELECT current_database() AS db, inet_server_port() AS port`;
  expect(identity).toEqual([{ db: "crm_local_staging", port: 5432 }]);
  const before = await snapshot();
  const sql = statements(readFileSync(new URL("../../docs/schema-drafts/telnyx-voice-review-only.sql", import.meta.url), "utf8"));
  const userId = randomUUID();
  const leadId = randomUUID();
  const intentId = randomUUID();
  await expect(db.$transaction(async tx => {
    for (const statement of sql) await tx.$executeRawUnsafe(statement);
    await tx.$executeRaw`INSERT INTO profiles (id, email, role) VALUES (${userId}::uuid, ${`${userId}@example.invalid`}, 'sales_rep')`;
    await tx.$executeRaw`INSERT INTO leads (id, business_name, phone, setter_id) VALUES (${leadId}, 'Telnyx schema rehearsal', '+12025550199', ${userId}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO call_intents (
        id, user_id, lead_id, provider, account_sid, caller_id_sid, caller_number, destination,
        state, expires_at, telnyx_connection_id, telnyx_phone_number_id
      ) VALUES (
        ${intentId}::uuid, ${userId}::uuid, ${leadId}, 'telnyx', NULL, NULL, '+12025550101', '+12025550199',
        'issued', clock_timestamp() + interval '1 minute', '1293384261075731499', '1293384261075731499'
      )`;
    await tx.$executeRaw`SAVEPOINT telnyx_sid_reject`;
    await expect(tx.$executeRaw`
      UPDATE call_intents SET parent_call_sid = ${"CA" + "a".repeat(32)} WHERE id = ${intentId}::uuid`).rejects.toThrow();
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT telnyx_sid_reject`;
    const control = "v3:ParentControlIdValue0001";
    const child = "v3:ChildControlIdValue00001";
    await tx.$executeRaw`
      UPDATE call_intents SET state = 'bound', telnyx_parent_call_control_id = ${control},
        telnyx_child_call_control_id = ${child}, telnyx_dispatch_state = 'accepted',
        parent_status = 'completed', child_status = 'completed', finished_at = clock_timestamp()
      WHERE id = ${intentId}::uuid`;
    const stored = await tx.$queryRaw<{ parent: string | null; child: string | null }[]>`
      SELECT parent_call_sid AS parent, telnyx_child_call_control_id AS child FROM call_intents WHERE id = ${intentId}::uuid`;
    expect(stored).toEqual([{ parent: null, child }]);
    const rejectedLead = randomUUID();
    const rejectedIntent = randomUUID();
    const parent = "v3:RejectedParentControl0001";
    await tx.$executeRaw`INSERT INTO leads (id, business_name, phone, setter_id) VALUES (${rejectedLead}, 'Rejected no child', '+12025550198', ${userId}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO call_intents (
        id, user_id, lead_id, provider, account_sid, caller_id_sid, caller_number, destination,
        state, expires_at, telnyx_connection_id, telnyx_phone_number_id, telnyx_parent_call_control_id,
        telnyx_dispatch_state, parent_status
      ) VALUES (
        ${rejectedIntent}::uuid, ${userId}::uuid, ${rejectedLead}, 'telnyx', NULL, NULL, '+12025550101', '+12025550198',
        'bound', clock_timestamp() + interval '1 minute', '1293384261075731499', '1293384261075731499', ${parent},
        'rejected', 'completed'
      )`;
    await tx.$executeRaw`INSERT INTO call_intent_leases (intent_id, user_id, lead_id) VALUES (${rejectedIntent}::uuid, ${userId}::uuid, ${rejectedLead})`;
    await tx.$executeRaw`SAVEPOINT rejected_finished`;
    await expect(tx.$executeRaw`UPDATE call_intents SET finished_at = clock_timestamp(), child_status = 'completed' WHERE id = ${rejectedIntent}::uuid`).rejects.toThrow();
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT rejected_finished`;
    const removed = await tx.$executeRaw`
      DELETE FROM call_intent_leases AS l USING call_intents AS i
      WHERE l.intent_id = i.id AND i.id = ${rejectedIntent}::uuid AND i.user_id = ${userId}::uuid
        AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
        AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
    expect(removed).toBe(1);
    const afterRelease = await tx.$queryRaw<{ finished: Date | null; child: string | null; leases: number }[]>`
      SELECT i.finished_at AS finished, i.telnyx_child_call_control_id AS child,
        (SELECT count(*)::int FROM call_intent_leases WHERE intent_id = ${rejectedIntent}::uuid) AS leases
      FROM call_intents i WHERE i.id = ${rejectedIntent}::uuid`;
    expect(afterRelease).toEqual([{ finished: null, child: null, leases: 0 }]);
    await tx.$executeRaw`UPDATE call_intents SET telnyx_dispatch_state = 'claimed', parent_status = 'in-progress' WHERE id = ${rejectedIntent}::uuid`;
    await tx.$executeRaw`INSERT INTO call_intent_leases (intent_id, user_id, lead_id) VALUES (${rejectedIntent}::uuid, ${userId}::uuid, ${rejectedLead})`;
    const kept = await tx.$executeRaw`
      DELETE FROM call_intent_leases AS l USING call_intents AS i
      WHERE l.intent_id = i.id AND i.id = ${rejectedIntent}::uuid AND i.user_id = ${userId}::uuid
        AND i.provider = 'telnyx' AND i.state = 'bound' AND i.telnyx_dispatch_state = 'rejected'
        AND i.telnyx_child_call_control_id IS NULL AND i.child_status IS NULL AND i.finished_at IS NULL
        AND i.parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')`;
    expect(kept).toBe(0);
    throw new Error("ROLLBACK_REHEARSAL");
  }, { timeout: 20000 })).rejects.toThrow("ROLLBACK_REHEARSAL");
  expect(await snapshot()).toEqual(before);
});
