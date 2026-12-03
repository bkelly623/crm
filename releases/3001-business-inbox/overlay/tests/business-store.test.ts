import { expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ calls: [] as string[], results: [] as unknown[][], exec: vi.fn() }));
const sqlText = (strings: TemplateStringsArray) => strings.join("?").replace(/\s+/g, " ").trim();
vi.mock("@/lib/prisma", () => {
  const tx = { $queryRaw: async (strings: TemplateStringsArray) => { m.calls.push(sqlText(strings)); return m.results.shift() ?? []; } };
  return { prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx), $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => m.exec(sqlText(strings), values) } };
});
import { prismaSendStore } from "@/lib/sms/business-store";

const input = { requestId: "33333333-3333-4333-8333-333333333333", actorId: "11111111-1111-4111-8111-111111111111", recipient: "+12025550123", body: "hi" };

it("claims with advisory lock then INSERT ... ON CONFLICT DO NOTHING, and returns the winner's row to losers", async () => {
  m.calls.length = 0; m.results = [[], [], [], [{ request_id: input.requestId }]];
  expect(await prismaSendStore.claim(input)).toEqual({ kind: "claimed" });
  expect(m.calls[0]).toContain("pg_advisory_xact_lock");
  expect(m.calls.join("\n")).toMatch(/INSERT INTO business_sms_sends .* ON CONFLICT \(request_id\) DO NOTHING RETURNING/);
  m.calls.length = 0;
  const row = { request_id: input.requestId, actor_id: input.actorId, recipient: input.recipient, body: "hi", status: "sent", provider_sid: "SM" + "0".repeat(32), provider_error: null };
  m.results = [[], [], [], [], [row]];
  expect(await prismaSendStore.claim(input)).toMatchObject({ kind: "existing", row: { status: "sent", requestId: input.requestId } });
  m.results = [[], [row]];
  expect(await prismaSendStore.claim(input)).toMatchObject({ kind: "existing" });
  m.results = [[], [], [{ request_id: "other" }]];
  expect(await prismaSendStore.claim(input)).toEqual({ kind: "blocked" });
});

it("finish only resolves a pending row", async () => {
  await prismaSendStore.finish(input.requestId, "unknown", { error: "x".repeat(900) });
  const [sql, values] = m.exec.mock.calls[0] as [string, unknown[]];
  expect(sql).toContain("WHERE request_id = ?::uuid AND status = 'pending'");
  expect((values[2] as string).length).toBe(500);
});
