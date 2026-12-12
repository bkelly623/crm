import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertLocalUrl } from "./guard";

vi.mock("server-only", () => ({}));
const draft = "docs/schema-drafts/sms-inbox.sql";
const tables = ["sms_conversations", "sms_messages", "sms_provider_events", "sms_consent"];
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

// Synthetic keys only; never production credentials.
const keys = generateKeyPairSync("ed25519");
const otherKeys = generateKeyPairSync("ed25519");
const PROFILE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OWNED = "+13125550100";
const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL ?? "") });
const leadIds = ["smstest-l1", "smstest-l2", "smstest-l3", "smstest-l4"];
let users: string[] = [];

function signed(body: unknown, opts: { key?: typeof keys.privateKey; timestamp?: number } = {}) {
  const raw = JSON.stringify(body);
  const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = sign(null, Buffer.from(`${timestamp}|${raw}`), opts.key ?? keys.privateKey).toString("base64");
  return new Request("https://crm.example.test/api/telnyx/messaging", { method: "POST", headers: { "content-type": "application/json", "telnyx-timestamp": timestamp, "telnyx-signature-ed25519": signature }, body: raw });
}
let seq = 0;
function received(from: string, text: string, opts: { eventId?: string; messageId?: string; receivedAt?: string; profile?: string; to?: string; type?: string } = {}) {
  seq++;
  return {
    data: {
      event_type: opts.type ?? "message.received", id: opts.eventId ?? `evt-${seq}`, occurred_at: opts.receivedAt ?? new Date(Date.UTC(2026, 9, 16, 12, 0, seq)).toISOString(), record_type: "event",
      payload: {
        direction: "inbound", record_type: "message", id: opts.messageId ?? `msg-${seq}`, messaging_profile_id: opts.profile ?? PROFILE,
        from: { phone_number: from, carrier: "Synthetic" }, to: [{ phone_number: opts.to ?? OWNED, status: "webhook_delivered" }],
        text, media: [], received_at: opts.receivedAt ?? new Date(Date.UTC(2026, 9, 16, 12, 0, seq)).toISOString(), type: "SMS",
      },
    },
    meta: { attempt: 1 },
  };
}

beforeAll(async () => {
  vi.stubEnv("TELNYX_PUBLIC_KEY", Buffer.from(keys.publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"));
  vi.stubEnv("TELNYX_SMS_INBOX_ENABLED", "true");
  vi.stubEnv("TELNYX_MESSAGING_PROFILE_ID", PROFILE);
  vi.stubEnv("TELNYX_SMS_NUMBERS", `${OWNED},+13125550101`);
  expect((await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY(${tables}) AND relnamespace = 'public'::regnamespace`)[0].n).toBe(0);
  users = (await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM profiles ORDER BY id LIMIT 2`).map(r => r.id);
});
afterAll(async () => {
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${[...tables].reverse().join(", ")}`);
  await db.$executeRawUnsafe(`DELETE FROM leads WHERE id IN ('${leadIds.join("','")}')`);
  await db.$disconnect();
  vi.unstubAllEnvs();
});

it("schema is server-only: RLS on, no policies, no client grants; rolls back fully", async () => {
  const stop = new Error("rollback fixture");
  await expect(db.$transaction(async tx => {
    const roles = (await tx.$queryRaw<{ rolname: string }[]>`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map(r => r.rolname);
    if (roles.length) await tx.$executeRawUnsafe(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${roles.join(", ")}`);
    await tx.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC");
    for (const statement of statements(draft)) await tx.$executeRawUnsafe(statement);
    const info = await tx.$queryRaw<{ name: string; rls: boolean; policies: number; foreign: number }[]>`
      SELECT c.relname AS name, c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies,
             (SELECT count(*)::int FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee <> c.relowner) AS foreign
      FROM pg_class c WHERE c.relname = ANY(${tables}) AND c.relnamespace = 'public'::regnamespace ORDER BY 1`;
    expect(info).toEqual([...tables].sort().map(name => ({ name, rls: true, policies: 0, foreign: 0 })));
    throw stop;
  })).rejects.toBe(stop);
  expect((await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY(${tables}) AND relnamespace = 'public'::regnamespace`)[0].n).toBe(0);
});

it("signed webhooks persist exactly once, link leads safely, track STOP/START by event order, and send nothing", async () => {
  const { handleTelnyxMessagingWebhook: hook } = await import("@/lib/sms/inbound");
  const { GET: list } = await import("@/app/api/inbox/conversations/route");
  const { GET: thread, POST: act } = await import("@/app/api/inbox/conversations/[id]/route");
  const { getCurrentProfile } = await import("@/lib/auth");
  const as = (role: string, id = users[0]) => vi.mocked(getCurrentProfile).mockResolvedValue({ id, role } as never);
  const outbound = vi.fn(() => { throw new Error("no outbound network"); });
  vi.stubGlobal("fetch", outbound);

  // Not configured: fails closed before reading the request.
  vi.stubEnv("TELNYX_SMS_INBOX_ENABLED", "false");
  expect((await hook(signed(received("+12025550101", "hi")))).status).toBe(503);
  vi.stubEnv("TELNYX_SMS_INBOX_ENABLED", "true");

  for (const statement of statements(draft)) await db.$executeRawUnsafe(statement);
  await db.$executeRawUnsafe(`INSERT INTO leads (id, business_name, contact_name, phone, setter_id, updated_at) VALUES
    ('smstest-l1', 'Mine Co', 'Dana', '+1 (202) 555-0101', '${users[0]}', now()),
    ('smstest-l2', 'Dup One', NULL, '+1 202 555 0102', '${users[0]}', now()),
    ('smstest-l4', 'No Country Code', NULL, '(202) 555-0103', NULL, now()),
    ('smstest-l3', 'Dup Two', NULL, '+1-202-555-0102', ${users[1] ? `'${users[1]}'` : "NULL"}, now())`);

  const first = received("+12025550101", "Is this the plumbing line?");
  const firstRequest = () => signed(first);
  const ok = await hook(firstRequest());
  expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ received: true, duplicate: false });
  // Exact signed replay and a redelivery of the same message under a new event id are no-ops.
  expect(await (await hook(firstRequest())).json()).toEqual({ received: true, duplicate: true });
  expect(await (await hook(signed({ ...first, data: { ...first.data, id: "evt-redelivered" } }))).json()).toEqual({ received: true, duplicate: true });
  expect(await db.$queryRaw`SELECT count(*)::int AS n FROM sms_messages`).toEqual([{ n: 1 }]);

  // Rejections store nothing.
  const before = await db.$queryRaw`SELECT count(*)::int AS n FROM sms_provider_events`;
  expect((await hook(signed(received("+12025550101", "x", { profile: "11111111-1111-4111-8111-111111111111" })))).status).toBe(403);
  expect((await hook(signed(received("+12025550101", "x", { to: "+13125559999" })))).status).toBe(403);
  expect((await hook(signed(received("+12025550101", "x"), { key: otherKeys.privateKey }))).status).toBe(403);
  expect((await hook(signed(received("+12025550101", "x"), { timestamp: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(403);
  expect((await hook(signed(received("not-a-phone", "x")))).status).toBe(400);
  expect((await hook(signed(received("+12025550101", "x", { type: "message.finalized" })))).status).toBe(200);
  expect(await db.$queryRaw`SELECT count(*)::int AS n FROM sms_provider_events`).toEqual(before);

  // Ambiguous and unknown senders stay unlinked.
  expect((await hook(signed(received("+12025550102", "who is this")))).status).toBe(200);
  expect((await hook(signed(received("+12025550103", "wrong number?")))).status).toBe(200);
  expect(await db.$queryRaw`SELECT remote_number, link_state, lead_id FROM sms_conversations ORDER BY remote_number`).toEqual([
    { remote_number: "+12025550101", link_state: "linked", lead_id: "smstest-l1" },
    { remote_number: "+12025550102", link_state: "ambiguous", lead_id: null },
    { remote_number: "+12025550103", link_state: "unlinked", lead_id: null },
  ]);

  // STOP, then an older START delivered late: still opted out. Generic text never changes consent.
  expect((await hook(signed(received("+12025550101", " stop ", { receivedAt: "2026-10-16T13:00:00.000Z" })))).status).toBe(200);
  expect((await hook(signed(received("+12025550101", "START", { receivedAt: "2026-10-16T12:59:00.000Z" })))).status).toBe(200);
  expect((await hook(signed(received("+12025550101", "please stop calling me", { receivedAt: "2026-10-16T13:05:00.000Z" })))).status).toBe(200);
  expect(await db.$queryRaw`SELECT state, keyword FROM sms_consent`).toEqual([{ state: "opted_out", keyword: "STOP" }]);
  // Out-of-order arrival never moves last_message_at backwards.
  expect(await db.$queryRaw`SELECT last_message_at FROM sms_conversations WHERE remote_number = '+12025550101'`).toEqual([{ last_message_at: new Date("2026-10-16T13:05:00.000Z") }]);

  // Scope: rep sees only their linked lead; manager sees linked only; admin sees all.
  as("sales_rep");
  const repList = await (await list(new Request("http://localhost/api/inbox/conversations"))).json();
  expect(repList.conversations.map((c: { remoteNumber: string }) => c.remoteNumber)).toEqual(["+12025550101"]);
  expect(repList).toMatchObject({ receiving: true, unread: 4, reply: { enabled: false } });
  as("sales_manager");
  expect((await (await list(new Request("http://localhost/api/inbox/conversations"))).json()).conversations).toHaveLength(1);
  as("admin");
  const adminList = await (await list(new Request("http://localhost/api/inbox/conversations"))).json();
  expect(adminList.conversations.map((c: { linkState: string }) => c.linkState).sort()).toEqual(["ambiguous", "linked", "unlinked"]);
  const ambiguous = adminList.conversations.find((c: { linkState: string }) => c.linkState === "ambiguous");
  as("client");
  expect((await list(new Request("http://localhost/api/inbox/conversations"))).status).toBe(403);
  as("sales_rep");
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  expect((await thread(new Request("http://localhost"), ctx(ambiguous.id))).status).toBe(404);
  if (users[1]) { as("sales_rep", users[1]); expect((await (await list(new Request("http://localhost/api/inbox/conversations"))).json()).conversations).toEqual([]); as("sales_rep"); }

  // Thread: actual persisted content, newest first, read is idempotent.
  const mine = repList.conversations[0];
  const page = await (await thread(new Request("http://localhost"), ctx(mine.id))).json();
  expect(page.messages.map((m: { body: string }) => m.body)).toEqual(["please stop calling me", " stop ", "START", "Is this the plumbing line?"]);
  expect(page.conversation.consent).toBe("opted_out");
  const read = (upTo: string) => act(new Request("http://localhost", { method: "POST", body: JSON.stringify({ action: "read", upTo }) }), ctx(mine.id));
  expect(await (await read(page.messages[1].receivedAt)).json()).toEqual({ marked: 3 });
  expect(await (await read(page.messages[1].receivedAt)).json()).toEqual({ marked: 0 });
  expect(await (await read(page.messages[0].receivedAt)).json()).toEqual({ marked: 1 });
  expect((await (await list(new Request("http://localhost/api/inbox/conversations"))).json()).unread).toBe(0);

  // Replies are refused with the reason; nothing is sent.
  const reply = await act(new Request("http://localhost", { method: "POST", body: JSON.stringify({ action: "reply", text: "hello" }) }), ctx(mine.id));
  expect(reply.status).toBe(409); expect((await reply.json()).error).toContain("STOP");
  as("admin");
  const blocked = await act(new Request("http://localhost", { method: "POST", body: JSON.stringify({ action: "reply", text: "hello" }) }), ctx(ambiguous.id));
  expect(blocked.status).toBe(409); expect((await blocked.json()).error).toContain("not enabled");

  // Pagination follows the server cursor without gaps.
  const { listMessages, listConversations, conversationScope } = await import("@/lib/sms/inbox");
  const seen: string[] = []; let cursor: { at: string; id: string } | null = null;
  do { const p = await listMessages(mine.id, cursor, 1); seen.push(...p.messages.map(m => m.body)); cursor = p.next; } while (cursor);
  expect(seen).toEqual(page.messages.map((m: { body: string }) => m.body));
  const convs: string[] = []; let c2: { at: string; id: string } | null = null;
  do { const p = await listConversations(conversationScope({ id: users[0], role: "admin" })!, c2, 1); convs.push(...p.conversations.map(c => c.remoteNumber)); c2 = p.next; } while (c2);
  expect(convs).toEqual(adminList.conversations.map((c: { remoteNumber: string }) => c.remoteNumber));

  expect(outbound).not.toHaveBeenCalled();
});
