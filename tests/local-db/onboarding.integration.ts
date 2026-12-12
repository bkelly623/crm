import { expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertLocalUrl } from "./guard";

const draft = "docs/schema-drafts/onboarding.sql";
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
const db = () => new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
const present = async (c: PrismaClient) => (await c.$queryRaw<{ p: boolean }[]>`SELECT to_regclass('public.lead_onboarding') IS NOT NULL AS p`)[0].p;

it("schema is additive and server-only: RLS on, no policies, no PUBLIC/anon/authenticated grants; checks reject bad values; rolls back", async () => {
  const client = db();
  const stop = new Error("rollback fixture");
  try {
    expect(await present(client)).toBe(false);
    await expect(client.$transaction(async tx => {
      const roles = (await tx.$queryRaw<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map(r => r.rolname);
      if (roles.length) await tx.$executeRawUnsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${roles.join(", ")}`);
      await tx.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC");
      for (const s of statements(draft)) await tx.$executeRawUnsafe(s);
      const [info] = await tx.$queryRaw<{ rls: boolean; policies: number; foreign: number }[]>`
        SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies,
               (SELECT count(*)::int FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee <> c.relowner) AS foreign
        FROM pg_class c WHERE c.relname = 'lead_onboarding' AND c.relnamespace = 'public'::regnamespace`;
      expect(info).toEqual({ rls: true, policies: 0, foreign: 0 });
      const [lead] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM leads LIMIT 1`;
      const [user] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles LIMIT 1`;
      for (const [i, bad] of ["phone_type = 'satellite'", "route_plan = 'magic'", "owner_phone = '555'", "services = ARRAY['sms_blast']", "tests_passed = ARRAY['skip']",
        "registration_reference = 'has space'", "trial_start = '2026-11-01', trial_end = '2026-10-01'", "go_live_status = 'live'"].entries()) {
        await tx.$executeRawUnsafe(`SAVEPOINT bad${i}`);
        const sets = bad.split(/,\s(?=\w+ =)/).map(p => p.split(" = "));
        await expect(tx.$executeRawUnsafe(`INSERT INTO lead_onboarding (lead_id, created_by, updated_by, ${sets.map(s => s[0]).join(", ")}) VALUES ($1, $2::uuid, $2::uuid, ${sets.map(s => s[1]).join(", ")})`, lead.id, user.id)).rejects.toThrow();
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT bad${i}`);
      }
      throw stop;
    })).rejects.toBe(stop);
    expect(await present(client)).toBe(false);
  } finally { await client.$disconnect(); }
});

it("route persistence: create, reload, idempotent replay, versioned update, conflict, reassignment removes access", async () => {
  const client = db();
  const leadId = "onboarding-test-lead";
  const { getCurrentProfile } = await import("@/lib/auth");
  const { GET, PUT } = await import("@/app/api/leads/[id]/onboarding/route");
  const { listOnboarding } = await import("@/lib/onboarding/store");
  const { EMPTY } = await import("@/lib/onboarding/model");
  try {
    expect(await present(client)).toBe(false);
    for (const s of statements(draft)) await client.$executeRawUnsafe(s);
    const [{ id: user }] = await client.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles ORDER BY id LIMIT 1`;
    await client.$executeRaw`INSERT INTO leads (id, business_name, contact_name, setter_id, updated_at) VALUES (${leadId}, 'Onboarding Test Co', 'Alex Owner', ${user}::uuid, now())`;
    const rep = { id: user, role: "sales_rep" };
    vi.mocked(getCurrentProfile).mockResolvedValue(rep as never);
    const ctx = { params: Promise.resolve({ id: leadId }) };
    const put = (body: unknown) => PUT(new Request(`http://localhost/api/leads/${leadId}/onboarding`, {
      method: "PUT", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: JSON.stringify(body) }), ctx);
    const data = { ...EMPTY, publicName: "Onboarding Test Co", timezone: "America/New_York", ownerName: "Alex Owner", ownerPhone: "(215) 555-0142",
      existingPhone: "215-555-0100", phoneType: "landline", routePlan: "forward_to_dedicated", services: ["mctb", "webform"],
      setupMeetingAt: "2026-10-20T15:00:00.000Z", trialStart: "2026-11-02", trialEnd: "2026-12-01" };

    expect(await (await GET(new Request("http://localhost"), ctx)).json()).toEqual({ record: null });
    const created = await put({ expectedVersion: null, data });
    expect(created.status).toBe(201);
    const first = await created.json();
    expect(first.record).toMatchObject({ leadId, version: 1, ownerPhone: "+12155550142", existingPhone: "+12155550100", services: ["mctb", "webform"],
      setupMeetingAt: "2026-10-20T15:00:00.000Z", trialStart: "2026-11-02", trialEnd: "2026-12-01", websiteAccess: "not_needed" });
    expect(first.stage).toBe("registration");
    // Reload returns exactly what was saved.
    expect(await (await GET(new Request("http://localhost"), ctx)).json()).toEqual({ ...first, replayed: undefined, record: first.record });

    // Retried create after a lost response: replay, still one row at version 1.
    const replay = await put({ expectedVersion: null, data });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true, record: { version: 1 } });
    expect(await client.$queryRaw`SELECT count(*)::int AS n, max(version) AS v FROM lead_onboarding WHERE lead_id = ${leadId}`).toEqual([{ n: 1, v: 1 }]);

    const updated = await (await put({ expectedVersion: 1, data: { ...data, registrationStatus: "approved", registrationReference: "CAMP_ABC123" } })).json();
    expect(updated).toMatchObject({ record: { version: 2, registrationStatus: "approved" }, stage: "testing" });
    // A stale editor (still on version 1) with different data conflicts and gets the current record.
    const stale = await put({ expectedVersion: 1, data: { ...data, businessHours: "Mon-Fri 8-5" } });
    expect(stale.status).toBe(409);
    expect((await stale.json()).current.record).toMatchObject({ version: 2, businessHours: null });
    // Not ready: live without tests is refused and nothing changes.
    expect((await put({ expectedVersion: 2, data: { ...data, registrationStatus: "approved", goLiveStatus: "live", wentLiveOn: "2026-10-21" } })).status).toBe(422);
    expect((await put({ expectedVersion: 2, data: { ...data, notes: "x" } })).status).toBe(400);
    expect(await client.$queryRaw`SELECT version, go_live_status FROM lead_onboarding WHERE lead_id = ${leadId}`).toEqual([{ version: 2, go_live_status: "not_live" }]);
    expect((await listOnboarding(rep) as unknown[]).length).toBe(1);

    // Reassigned away from this rep: the record leaves their scope; a manager still sees it.
    await client.$executeRaw`UPDATE leads SET setter_id = NULL WHERE id = ${leadId}`;
    expect((await GET(new Request("http://localhost"), ctx)).status).toBe(404);
    expect((await put({ expectedVersion: 2, data })).status).toBe(404);
    expect(await listOnboarding(rep)).toEqual([]);
    vi.mocked(getCurrentProfile).mockResolvedValue({ id: user, role: "sales_manager" } as never);
    expect((await GET(new Request("http://localhost"), ctx)).status).toBe(200);
    expect((await listOnboarding({ id: user, role: "sales_manager" }) as { leadId: string }[]).map(r => r.leadId)).toContain(leadId);
    vi.mocked(getCurrentProfile).mockResolvedValue({ id: user, role: "client" } as never);
    expect((await GET(new Request("http://localhost"), ctx)).status).toBe(403);
  } finally {
    await client.$executeRawUnsafe("DROP TABLE IF EXISTS lead_onboarding");
    await client.$executeRaw`DELETE FROM leads WHERE id = ${leadId}`;
    await client.$disconnect();
  }
});
