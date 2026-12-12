import { expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertLocalUrl } from "./guard";

// Splits on semicolons outside $$ bodies; comments are stripped first.
function statements(path: string) {
  const sql = readFileSync(path, "utf8").replace(/--.*$/gm, "");
  const out: string[] = []; let current = ""; let dollar = false;
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("$$", i)) { dollar = !dollar; current += "$$"; i++; continue; }
    if (sql[i] === ";" && !dollar) { out.push(current.trim()); current = ""; continue; }
    current += sql[i];
  }
  out.push(current.trim());
  return out.filter(Boolean);
}
const draft = "docs/schema-drafts/lead-activities.sql";

it("adds manual email activity without touching calls or intents, with full rollback", async () => {
  const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
  const stop = new Error("rollback fixture");
  try {
    await expect(db.$transaction(async tx => {
      const before = await tx.$queryRaw<{ calls: bigint; intents: bigint }[]>`SELECT (SELECT count(*) FROM calls) AS calls, (SELECT count(*) FROM call_intents) AS intents`;
      for (const statement of statements(draft)) await tx.$executeRawUnsafe(statement);
      const lead = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM leads LIMIT 1`;
      const user = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles LIMIT 1`;
      expect(lead.length && user.length).toBeTruthy();
      const key = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      await tx.$executeRaw`INSERT INTO lead_activities (lead_id, user_id, kind, client_key) VALUES (${lead[0].id}, ${user[0].id}::uuid, 'email_sent_manual', ${key}::uuid)`;
      // Retried POST: the route's exact statement writes nothing the second time.
      const retried = await tx.$executeRaw`INSERT INTO lead_activities (lead_id, user_id, kind, client_key) VALUES (${lead[0].id}, ${user[0].id}::uuid, 'email_sent_manual', ${key}::uuid) ON CONFLICT (client_key) DO NOTHING`;
      expect(retried).toBe(0);
      await tx.$executeRaw`SAVEPOINT bad`;
      await expect(tx.$executeRaw`INSERT INTO lead_activities (lead_id, user_id, kind, client_key) VALUES (${lead[0].id}, ${user[0].id}::uuid, 'email_sent_auto', gen_random_uuid())`).rejects.toThrow();
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT bad`;
      const rows = await tx.$queryRaw<{ kind: string }[]>`SELECT kind FROM lead_activities WHERE lead_id = ${lead[0].id}`;
      expect(rows).toEqual([{ kind: "email_sent_manual" }]);
      const after = await tx.$queryRaw<{ calls: bigint; intents: bigint }[]>`SELECT (SELECT count(*) FROM calls) AS calls, (SELECT count(*) FROM call_intents) AS intents`;
      expect(after).toEqual(before);
      throw stop;
    })).rejects.toBe(stop);
    const exists = await db.$queryRaw<{ present: boolean }[]>`SELECT to_regclass('public.lead_activities') IS NOT NULL AS present`;
    expect(exists[0].present).toBe(false);
  } finally { await db.$disconnect(); }
});

it("route persistence: idempotent replay reads back the exact marker; another actor's key conflicts", async () => {
  const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
  const { markEmailSentManually, listLeadActivities } = await import("@/lib/leads/activities");
  try {
    expect((await db.$queryRaw<{ present: boolean }[]>`SELECT to_regclass('public.lead_activities') IS NOT NULL AS present`)[0].present).toBe(false);
    for (const statement of statements(draft)) await db.$executeRawUnsafe(statement);
    const [lead] = await db.$queryRaw<{ id: string }[]>`SELECT id FROM leads LIMIT 1`;
    const users = await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles LIMIT 2`;
    const key = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const first = await markEmailSentManually(lead.id, users[0].id, key);
    const replay = await markEmailSentManually(lead.id, users[0].id, key);
    expect(first).toMatchObject({ created: true, activity: { kind: "email_sent_manual", mine: true } });
    expect(replay).toEqual({ ...(first as object), created: false });
    expect(await listLeadActivities(lead.id, users[0].id)).toEqual([(first as { activity: unknown }).activity]);
    if (users[1]) expect(await markEmailSentManually(lead.id, users[1].id, key)).toBe("conflict");
  } finally {
    await db.$executeRawUnsafe("DROP TABLE IF EXISTS lead_activities");
    await db.$disconnect();
  }
});

it("is server-only: RLS on, no policies, no grants for PUBLIC/anon/authenticated, owner connection keeps access", async () => {
  const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
  const stop = new Error("rollback fixture");
  try {
    await expect(db.$transaction(async tx => {
      const [me] = await tx.$queryRaw<{ name: string; superuser: boolean; createrole: boolean }[]>`SELECT current_user AS name, rolsuper AS superuser, rolcreaterole AS createrole FROM pg_roles WHERE rolname = current_user`;
      const native = (await tx.$queryRaw<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map(r => r.rolname);
      const created: string[] = [];
      // Absent locally: create them inside this rolled-back transaction, with Supabase's
      // default table grants, so the draft's revokes are exercised for real.
      for (const role of ["anon", "authenticated"].filter(r => !native.includes(r))) {
        if (!me.superuser && !me.createrole) continue;
        await tx.$executeRawUnsafe(`CREATE ROLE ${role} NOLOGIN`);
        created.push(role);
      }
      const roles = [...native, ...created];
      if (roles.length) await tx.$executeRawUnsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${roles.join(", ")}`);
      await tx.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC");
      for (const statement of statements(draft)) await tx.$executeRawUnsafe(statement);

      const [table] = await tx.$queryRaw<{ rls: boolean; forced: boolean; owner: string }[]>`
        SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, pg_get_userbyid(c.relowner) AS owner FROM pg_class c WHERE c.oid = 'public.lead_activities'::regclass`;
      expect(table).toEqual({ rls: true, forced: false, owner: me.name });
      expect(await tx.$queryRaw`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lead_activities'`).toEqual([{ n: 0 }]);
      const grantees = await tx.$queryRaw<{ grantee: string; privilege: string }[]>`
        SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type AS privilege
        FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = 'public.lead_activities'::regclass`;
      expect(grantees.filter(g => g.grantee !== me.name)).toEqual([]);
      for (const role of roles) {
        const [privileges] = await tx.$queryRawUnsafe<{ any: boolean }[]>(`SELECT has_table_privilege('${role}', 'public.lead_activities', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS any`);
        expect(privileges.any).toBe(false);
      }
      // The backend's privileged owner connection still reads and writes.
      const [owner] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege(current_user, 'public.lead_activities', 'SELECT,INSERT') AS ok`;
      expect(owner.ok).toBe(true);
      const [lead] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM leads LIMIT 1`;
      const [user] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles LIMIT 1`;
      await tx.$executeRaw`INSERT INTO lead_activities (lead_id, user_id, kind, client_key) VALUES (${lead.id}, ${user.id}::uuid, 'email_sent_manual', gen_random_uuid())`;
      expect(await tx.$queryRaw`SELECT count(*)::int AS n FROM lead_activities`).toEqual([{ n: 1 }]);
      // A client role that can be assumed is denied outright.
      let probed = 0;
      for (const role of roles) {
        const [can] = await tx.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT pg_has_role(current_user, '${role}', 'SET') AS ok`).catch(() => [{ ok: me.superuser }]);
        if (!can.ok) continue;
        await tx.$executeRaw`SAVEPOINT probe`;
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
        await expect(tx.$queryRawUnsafe("SELECT 1 FROM lead_activities")).rejects.toThrow(/permission denied/);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT probe`;
        probed++;
      }
      console.info(`lead_activities grants: native roles [${native.join(", ")}], created in rollback [${created.join(", ")}], denial probes ${probed}`);
      throw stop;
    })).rejects.toBe(stop);
    expect((await db.$queryRaw<{ present: boolean }[]>`SELECT to_regclass('public.lead_activities') IS NOT NULL AS present`)[0].present).toBe(false);
  } finally { await db.$disconnect(); }
});
