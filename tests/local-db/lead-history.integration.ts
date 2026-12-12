import { expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertLocalUrl } from "./guard";
import { leadAttempts } from "@/lib/leads/attempt-history";

const canon = (a: { at: string; id: string }, b: { at: string; id: string }) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const hex = (n: number) => n.toString(16).padStart(32, "0");

it("real SQL keyset pages >200 same-millisecond rows with microsecond spread across calls and intents", async () => {
  const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
  const { leadHistoryPage, parseHistoryCursor } = await import("@/lib/leads/history-page");
  const [lead] = await db.$queryRaw<{ id: string }[]>`SELECT id FROM leads ORDER BY id LIMIT 1`;
  const [user] = await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles ORDER BY id LIMIT 1`;
  const tie = "2001-01-01 00:00:10.007";
  // Local staging may predate the Telnyx review draft; add only missing read columns, then drop exactly those.
  const needed: [string, string][] = [["calls", "provider_call_id"], ["call_intents", "telnyx_parent_call_control_id"], ["call_intents", "telnyx_child_call_control_id"]];
  const added: [string, string][] = [];
  try {
    for (const [table, column] of needed) {
      const [{ present }] = await db.$queryRaw<{ present: boolean }[]>`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}) AS present`;
      if (!present) { await db.$executeRawUnsafe(`ALTER TABLE ${table} ADD COLUMN ${column} text`); added.push([table, column]); }
    }
    // 230 calls and 210 intents inside one millisecond, microseconds varying; every 7th
    // intent is the same attempt as a stored call row, so it must not appear.
    await db.$executeRaw`
      INSERT INTO calls (id, lead_id, user_id, status, started_at, twilio_call_sid)
      SELECT 'histtest-' || lpad(g::text, 3, '0'), ${lead.id}, ${user.id}::uuid, 'completed', (${tie} || lpad(((g * 37) % 1000)::text, 3, '0') || '+00')::timestamptz,
             'CA' || lpad(to_hex(900000 + g), 32, '0')
      FROM generate_series(0, 229) g`;
    await db.$executeRaw`
      INSERT INTO calls (id, lead_id, user_id, status, started_at) VALUES ('histtest-older', ${lead.id}, ${user.id}::uuid, 'no_answer', '2001-01-01 00:00:09+00')`;
    await db.$executeRaw`
      INSERT INTO call_intents (id, user_id, lead_id, account_sid, caller_id_sid, caller_number, destination, state, created_at, expires_at, parent_call_sid, child_call_sid)
      SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, ${user.id}::uuid, ${lead.id}, 'AC' || ${hex(1)}, 'PN' || ${hex(2)}, '+15555550100', '+15555550101', CASE WHEN g % 7 = 0 THEN 'bound' ELSE 'expired' END,
             (${tie} || lpad(((g * 53) % 1000)::text, 3, '0') || '+00')::timestamptz, '2001-01-01 01:00:00+00',
             CASE WHEN g % 7 = 0 THEN 'CA' || lpad(to_hex(700000 + g), 32, '0') END,
             CASE WHEN g % 7 = 0 THEN 'CA' || lpad(to_hex(900000 + g), 32, '0') END
      FROM generate_series(0, 209) g`;
    const calls = await db.$queryRaw<{ id: string; status: string; started_at: Date; twilio_call_sid: string | null }[]>`SELECT id, status::text AS status, started_at, twilio_call_sid FROM calls WHERE id LIKE 'histtest-%'`;
    const intents = await db.$queryRaw<{ id: string; state: string; created_at: Date; child_call_sid: string | null }[]>`SELECT id::text AS id, state, created_at, child_call_sid FROM call_intents WHERE id::text LIKE '00000000-0000-4000-8000-%'`;
    const expected = leadAttempts({
      calls: calls.map(c => ({ id: c.id, status: c.status, startedAt: c.started_at, twilioCallSid: c.twilio_call_sid })),
      callIntents: intents.map(i => ({ id: i.id, state: i.state, createdAt: i.created_at, childCallSid: i.child_call_sid })),
    }).sort(canon).map(a => a.id);
    expect(expected).toHaveLength(231 + 210 - 30);

    const mine = (id: string) => id.startsWith("call:histtest-") || id.startsWith("intent:00000000-0000-4000-8000-");
    const seen: string[] = [];
    let cursor: { at: string; id: string } | null = { at: "2001-01-01T00:00:10.008Z", id: "call:start" };
    for (let guard = 0; cursor && guard < 100; guard++) {
      // Every next cursor must survive the strict route parser unchanged.
      expect(parseHistoryCursor(cursor.at, cursor.id)).toEqual(cursor);
      const page: Awaited<ReturnType<typeof leadHistoryPage>> = await leadHistoryPage(lead.id, cursor, 25);
      expect(JSON.stringify(page)).not.toContain("recording_url");
      seen.push(...page.attempts.map(a => a.id));
      cursor = page.next && page.next.at >= "2001-01-01T00:00:09.000Z" ? page.next : null;
    }
    expect(seen.filter(mine)).toEqual(expected);
    expect(new Set(seen).size).toBe(seen.length);
  } finally {
    await db.$executeRaw`DELETE FROM call_intents WHERE id::text LIKE '00000000-0000-4000-8000-%' AND lead_id = ${lead.id}`;
    await db.$executeRaw`DELETE FROM calls WHERE id LIKE 'histtest-%'`;
    for (const [table, column] of added) await db.$executeRawUnsafe(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    await db.$disconnect();
  }
});
