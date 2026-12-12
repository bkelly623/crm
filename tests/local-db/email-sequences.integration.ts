import { expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertLocalUrl } from "./guard";
import type { EmailSender, OutboundEmail, PreTransportGuard, SendOutcome } from "@/lib/sequences/sender";

const draft = "docs/schema-drafts/email-sequences.sql";
const tables = ["email_sequences", "email_sequence_versions", "email_suppressions", "email_enrollments", "email_sends", "email_sender_profile", "email_test_sends", "email_mailbox_events", "email_mailbox_sync"];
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
const present = async (client: PrismaClient) => (await client.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY(${tables}) AND relnamespace = 'public'::regnamespace`)[0].n;

it("schema is additive and server-only: RLS on, no policies, no client grants; rolls back fully", async () => {
  const client = db();
  const stop = new Error("rollback fixture");
  try {
    expect(await present(client)).toBe(0);
    await expect(client.$transaction(async tx => {
      const roles = (await tx.$queryRaw<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map(r => r.rolname);
      if (roles.length) await tx.$executeRawUnsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${roles.join(", ")}`);
      await tx.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC");
      for (const statement of statements(draft)) await tx.$executeRawUnsafe(statement);
      const info = await tx.$queryRaw<{ name: string; rls: boolean; forced: boolean; policies: number; foreign: number }[]>`
        SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
               (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies,
               (SELECT count(*)::int FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee <> c.relowner) AS foreign
        FROM pg_class c WHERE c.relname = ANY(${tables}) AND c.relnamespace = 'public'::regnamespace ORDER BY 1`;
      expect(info).toEqual([...tables].sort().map(name => ({ name, rls: true, forced: false, policies: 0, foreign: 0 })));
      for (const role of roles) for (const table of tables) {
        const [row] = await tx.$queryRawUnsafe<{ any: boolean }[]>(`SELECT has_table_privilege('${role}', 'public.${table}', 'SELECT,INSERT,UPDATE,DELETE') AS any`);
        expect(row.any).toBe(false);
      }
      throw stop;
    })).rejects.toBe(stop);
    expect(await present(client)).toBe(0);
  } finally { await client.$disconnect(); }
});

it("persisted workflow: enroll, dedup by recipient, idempotent replay, suppression, stop events, and a claim-first send ledger", async () => {
  const client = db();
  const store = await import("@/lib/sequences/store");
  const leadIds = ["seqtest-lead-a", "seqtest-lead-b"];
  try {
    expect(await present(client)).toBe(0);
    for (const statement of statements(draft)) await client.$executeRawUnsafe(statement);
    const [user] = await client.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles ORDER BY id LIMIT 1`;
    for (const id of leadIds) await client.$executeRawUnsafe(`INSERT INTO leads (id, business_name, contact_name, email, setter_id, updated_at) VALUES ('${id}', 'Seq ${id}', 'Dana Lee', 'Dana@Seq.Example', '${user.id}', now())`);
    const before = await client.$queryRaw`SELECT id, sdr_status, segment FROM leads WHERE id = ANY(${leadIds}) ORDER BY id`;

    const now = new Date("2026-10-16T15:00:00Z");
    const k1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const first = await store.enroll({ leadId: leadIds[0], recipient: "dana@seq.example", actorId: user.id, clientKey: k1, now });
    expect(first).toMatchObject({ kind: "created", enrollment: { state: "active", nextStep: 0, totalSteps: 3, version: 1, lastSentAt: null, lastSendState: null } });
    expect(await store.enroll({ leadId: leadIds[0], recipient: "dana@seq.example", actorId: user.id, clientKey: k1, now })).toEqual({ ...first, kind: "replayed" });
    // Same canonical recipient on another lead, new click: refused while live.
    expect(await store.enroll({ leadId: leadIds[1], recipient: "dana@seq.example", actorId: user.id, clientKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", now })).toEqual({ kind: "already_enrolled" });
    expect(await store.enroll({ leadId: leadIds[1], recipient: "dana@seq.example", actorId: user.id, clientKey: k1, now })).toEqual({ kind: "key_conflict" });
    const id = (first as { enrollment: { id: string } }).enrollment.id;

    // Reload: the persisted enrollment is what lists return.
    expect((await store.listEnrollments([leadIds[0]])).map(e => e.id)).toEqual([id]);
    // No sender connected: nothing is claimed or sent.
    expect(await store.dispatchEnrollment(id, null, now)).toEqual({ status: "pending_setup" });
    expect(await client.$queryRaw`SELECT count(*)::int AS n FROM email_sends`).toEqual([{ n: 0 }]);

    const sent: OutboundEmail[] = [];
    const sender = (outcome: () => SendOutcome | Promise<SendOutcome>): EmailSender => ({ identity: { senderName: "Sam", companyName: "Test Co", postalAddress: "1 Test St", website: "https://example.test", senderEmail: "sam@example.test", signaturePhone: "(202) 555-0100", demoPhone: null }, send: vi.fn(async (m: OutboundEmail, guard: PreTransportGuard) => { const blocked = await guard(); if (blocked) return { kind: "not_sent" as const, reason: blocked }; sent.push(m); return outcome(); }) });
    // Enrolled before release: never dispatched until explicitly activated.
    expect(first).toMatchObject({ enrollment: { activatedAt: null } });
    expect(await store.dispatchEnrollment(id, sender(() => ({ kind: "accepted", providerMessageId: "x" })), now)).toEqual({ status: "not_activated" });
    expect(await store.transition(id, "activate", user.id)).toMatchObject({ activatedAt: expect.any(String) });
    // Activated but the global delivery hold is on: nothing is claimed.
    expect(await store.dispatchEnrollment(id, sender(() => ({ kind: "accepted", providerMessageId: "x" })), now)).toEqual({ status: "not_due" });
    await client.$executeRaw`INSERT INTO email_sender_profile (id, postal_address, delivery_released_at) VALUES ('primary', '1 Test St, Test City', now())`;
    // Missing identity values hold the send before any claim.
    expect(await store.dispatchEnrollment(id, { ...sender(() => ({ kind: "accepted", providerMessageId: "x" })), identity: { senderName: "Sam", companyName: "Test Co", postalAddress: "", website: "https://example.test", senderEmail: "sam@example.test", signaturePhone: "(202) 555-0100", demoPhone: null } }, now)).toEqual({ status: "pending_setup", missing: "postal_address" });
    expect(sent).toHaveLength(0);

    // Paused enrollments are not sent; resume restores.
    expect(await store.transition(id, "pause")).toMatchObject({ state: "paused" });
    expect(await store.dispatchEnrollment(id, sender(() => ({ kind: "accepted", providerMessageId: "x" })), now)).toEqual({ status: "not_due" });
    expect(await store.transition(id, "resume")).toMatchObject({ state: "active" });

    const accept = sender(() => ({ kind: "accepted", providerMessageId: "msg-1" }));
    expect(await store.dispatchEnrollment(id, accept, now)).toEqual({ status: "sent" });
    expect(sent[0]).toMatchObject({ to: "dana@seq.example", idempotencyKey: `${id}:0` });
    expect(sent[0].text).toContain("Hi Dana,"); expect(sent[0].text).toContain("Seq seqtest-lead-a"); expect(sent[0].text).toContain("1 Test St");
    const afterSend = await store.getEnrollment(id);
    expect(afterSend).toMatchObject({ nextStep: 1, state: "active", lastSendState: "sent", nextDueAt: "2026-10-21T15:00:00.000Z" });
    expect(afterSend?.lastSentAt).not.toBeNull();
    // Not due yet: no second send.
    expect(await store.dispatchEnrollment(id, accept, now)).toEqual({ status: "not_due" });

    // Unknown outcome is held and never retried, even when due again.
    const later = new Date("2026-10-22T15:00:00Z");
    const unknown = sender(() => { throw new Error("timeout"); });
    expect(await store.dispatchEnrollment(id, unknown, later)).toEqual({ status: "unknown" });
    expect(await store.getEnrollment(id)).toMatchObject({ nextStep: 1, nextDueAt: null, lastSendState: "unknown" });
    await client.$executeRaw`UPDATE email_enrollments SET next_due_at = ${later} WHERE id = ${id}::uuid`;
    expect(await store.dispatchEnrollment(id, accept, later)).toEqual({ status: "held", ledger: "unknown" });
    expect(sent).toHaveLength(2);
    expect(await client.$queryRaw`SELECT step, state FROM email_sends ORDER BY step`).toEqual([{ step: 0, state: "sent" }, { step: 1, state: "unknown" }]);

    // Bounce: stops the live enrollment and suppresses the address for new enrollments and resumes.
    expect(await store.recordStopEvent("bounce", "dana@seq.example")).toBe(1);
    expect(await store.getEnrollment(id)).toMatchObject({ state: "stopped", stopReason: "bounce", nextDueAt: null });
    expect(await store.enroll({ leadId: leadIds[1], recipient: "dana@seq.example", actorId: user.id, clientKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", now })).toEqual({ kind: "suppressed", reason: "bounce" });

    // Claim-time suppression: a due enrollment whose address became suppressed is stopped without a send.
    await client.$executeRaw`UPDATE leads SET email = 'lee@seq.example' WHERE id = ${leadIds[1]}`;
    const other = await store.enroll({ leadId: leadIds[1], recipient: "lee@seq.example", actorId: user.id, clientKey: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", now });
    const otherId = (other as { enrollment: { id: string } }).enrollment.id;
    await store.transition(otherId, "activate", user.id);
    await client.$executeRaw`INSERT INTO email_suppressions (recipient, reason) VALUES ('lee@seq.example', 'opt_out')`;
    expect(await store.dispatchEnrollment(otherId, accept, later)).toEqual({ status: "suppressed" });
    expect(await store.getEnrollment(otherId)).toMatchObject({ state: "stopped", stopReason: "opt_out" });
    expect(sent).toHaveLength(2);

    // Reply stops without suppressing; rejected send stops with send_rejected.
    await client.$executeRaw`UPDATE leads SET email = 'pat@seq.example' WHERE id = ${leadIds[1]}`;
    const third = await store.enroll({ leadId: leadIds[1], recipient: "pat@seq.example", actorId: user.id, clientKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", now });
    const thirdId = (third as { enrollment: { id: string } }).enrollment.id;
    await store.transition(thirdId, "activate", user.id);
    expect(await store.dispatchEnrollment(thirdId, sender(() => ({ kind: "rejected", code: "Invalid Address!" })), later)).toEqual({ status: "rejected" });
    expect(await store.getEnrollment(thirdId)).toMatchObject({ state: "stopped", stopReason: "send_rejected", lastSendState: "rejected" });
    expect(await client.$queryRaw`SELECT error_code FROM email_sends WHERE enrollment_id = ${thirdId}::uuid`).toEqual([{ error_code: "rejected" }]);
    expect(await store.transition(thirdId, "remove")).toMatchObject({ state: "removed" });
    const fourth = await store.enroll({ leadId: leadIds[1], recipient: "pat@seq.example", actorId: user.id, clientKey: "ffffffff-ffff-4fff-8fff-ffffffffffff", now });
    expect(fourth).toMatchObject({ kind: "created" });
    expect(await store.recordStopEvent("reply", "pat@seq.example")).toBe(1);
    expect(await client.$queryRaw`SELECT recipient FROM email_suppressions ORDER BY recipient`).toEqual([{ recipient: "dana@seq.example" }, { recipient: "lee@seq.example" }]);
    expect((await store.listEnrollments(leadIds)).map(e => e.state).sort()).toEqual(["stopped", "stopped", "stopped"]);

    // Admin versioning: new enrollments use the new version, old ones keep theirs.
    const v2 = await store.publishVersion([{ delayBusinessDays: 0, subject: "Only step", body: "Hi {{first_name}}, {{postal_address}}" }], user.id);
    expect(v2.version).toBe(2);
    expect(await store.getEnrollment(id)).toMatchObject({ version: 1, totalSteps: 3 });

    // Enrollment and delivery never touched the sales pipeline.
    expect(await client.$queryRaw`SELECT id, sdr_status, segment FROM leads WHERE id = ANY(${leadIds}) ORDER BY id`).toEqual(before);
  } finally {
    await client.$executeRawUnsafe(`DROP TABLE IF EXISTS ${[...tables].reverse().join(", ")}`);
    await client.$executeRawUnsafe(`DELETE FROM leads WHERE id IN ('${leadIds.join("','")}')`);
    await client.$disconnect();
  }
});
