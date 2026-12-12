import { afterAll, beforeAll, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { configureLocalDatabase } from "./local-db/guard";

// Explicit opt-in, exact pre-existing loopback staging allowlist; never production.
const enabled = process.env.DISCOVERY_REPORT_LOCAL_DB_TEST === "true";
let db: PrismaClient; let installed = false;
function statements(sql: string) {
  const out: string[] = []; let current = ""; let dollar = false;
  sql = sql.replace(/--.*$/gm, "");
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("$$", i)) { dollar = !dollar; current += "$$"; i++; continue; }
    if (sql[i] === ";" && !dollar) { out.push(current.trim()); current = ""; } else current += sql[i];
  }
  out.push(current.trim()); return out.filter(s => s && !["BEGIN", "COMMIT"].includes(s));
}
beforeAll(async () => {
  if (!enabled) return;
  db = new PrismaClient({ datasourceUrl: configureLocalDatabase() });
  const [existing] = await db.$queryRaw<{ table_name: string | null; function_name: string | null }[]>`
    SELECT to_regclass('public.discovery_report_delivery')::text AS table_name,
      to_regprocedure('public.discovery_report_reserve(uuid,text,text)')::text AS function_name`;
  if (existing.table_name || existing.function_name) throw new Error("Unexpected discovery objects; refusing modification");
  await db.$transaction(async tx => {
    for (const sql of statements(readFileSync("docs/schema-drafts/discovery-report.sql", "utf8"))) await tx.$executeRawUnsafe(sql);
  });
  installed = true;
});
afterAll(async () => {
  if (installed) {
    await db.$executeRawUnsafe("DROP FUNCTION public.discovery_report_reserve(uuid,text,text)");
    await db.$executeRawUnsafe("DROP FUNCTION public.discovery_report_purge()");
    await db.$executeRawUnsafe("DROP TABLE public.discovery_report_delivery");
  }
  await db?.$disconnect();
});
it("migration explicitly revokes inherited API-role grants", () => {
  const sql = readFileSync("docs/schema-drafts/discovery-report.sql", "utf8");
  expect(sql).toContain("ARRAY['anon','authenticated','service_role']");
  expect(sql).toContain("REVOKE ALL ON public.discovery_report_delivery FROM %I");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.discovery_report_reserve(uuid,text,text) FROM %I");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.discovery_report_purge() FROM %I");
});
it.skipIf(!enabled)("real PostgreSQL atomic claims, quota, receipts, isolation and retention", async () => {
  const reserve = (id: string, hash = "a".repeat(64), recipient = "b".repeat(64)) => db.$queryRaw<{status: string; provider_id: string | null}[]>`
    SELECT * FROM discovery_report_reserve(${id}::uuid,${hash},${recipient})`;
  const id = randomUUID();
  const parallel = await Promise.all([reserve(id), reserve(id)]);
  expect(parallel.flat().map(r => r.status).sort()).toEqual(["reserved", "unknown"]);
  expect((await reserve(id, "c".repeat(64)))[0].status).toBe("collision");
  await db.$executeRaw`UPDATE discovery_report_delivery SET state='accepted',provider_id='123456',finished_at=now() WHERE delivery_id=${id}::uuid`;
  expect((await reserve(id))[0]).toEqual({status: "accepted", provider_id: "123456"});
  const concurrent = await Promise.all(Array.from({length: 5}, () => reserve(randomUUID())));
  expect(concurrent.flat().filter(r => r.status === "reserved")).toHaveLength(2);
  expect(concurrent.flat().filter(r => r.status === "quota")).toHaveLength(3);
  for (let i = 0; i < 27; i++) expect((await reserve(randomUUID(), "a".repeat(64), i.toString(16).padStart(64, "0")))[0].status).toBe("reserved");
  expect((await reserve(randomUUID(), "a".repeat(64), "f".repeat(64)))[0].status).toBe("quota");
  const [security] = await db.$queryRaw<{rls: boolean; public_access: boolean}[]>`
    SELECT relrowsecurity AS rls, EXISTS(SELECT 1 FROM aclexplode(coalesce(relacl,acldefault('r',relowner))) WHERE grantee=0) AS public_access
    FROM pg_class WHERE oid='public.discovery_report_delivery'::regclass`;
  expect(security).toEqual({rls:true, public_access:false});
  await db.$executeRaw`UPDATE discovery_report_delivery SET finished_at=now()-interval '31 days' WHERE delivery_id=${id}::uuid`;
  await db.$executeRaw`SELECT discovery_report_purge()`;
  expect((await reserve(id))[0].status).toBe("unknown");
  const [old] = await db.$queryRaw<{state:string;recipient_hash:string|null;provider_id:string|null}[]>`
    SELECT state,recipient_hash,provider_id FROM discovery_report_delivery WHERE delivery_id=${id}::uuid`;
  expect(old).toEqual({state:"expired",recipient_hash:null,provider_id:null});
  const [retained] = await db.$queryRaw<{n: bigint}[]>`SELECT count(*) AS n FROM discovery_report_delivery WHERE state='reserved'`;
  expect(Number(retained.n)).toBe(29);
}, 30000);
