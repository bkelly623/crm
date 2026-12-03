import "server-only";
import { prisma } from "@/lib/prisma";
import type { ClaimInput, SendRow, SendStore, SendStatus } from "./business-send";

type Row = { request_id: string; actor_id: string; recipient: string; body: string; status: SendStatus; provider_sid: string | null; provider_error: string | null };
const toRow = (r: Row): SendRow => ({ requestId: r.request_id, actorId: r.actor_id, recipient: r.recipient, body: r.body, status: r.status, providerSid: r.provider_sid, error: r.provider_error });

// Claim is one transaction. An advisory lock serializes claims for the same recipient+text, then
// INSERT ... ON CONFLICT (request_id) DO NOTHING decides who owns the provider POST. Exactly one
// caller ever receives "claimed" for a request_id.
export const prismaSendStore: SendStore = {
  async claim(input: ClaimInput) {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`${input.recipient}\u0001${input.body}`}))`;
      const [existing] = await tx.$queryRaw<Row[]>`SELECT request_id::text, actor_id::text, recipient, body, status, provider_sid, provider_error FROM business_sms_sends WHERE request_id = ${input.requestId}::uuid`;
      if (existing) return { kind: "existing" as const, row: toRow(existing) };
      const [blocker] = await tx.$queryRaw<{ request_id: string }[]>`SELECT request_id::text FROM business_sms_sends WHERE recipient = ${input.recipient} AND body = ${input.body} AND status IN ('pending', 'unknown') LIMIT 1`;
      if (blocker) return { kind: "blocked" as const };
      const inserted = await tx.$queryRaw<{ request_id: string }[]>`
        INSERT INTO business_sms_sends (request_id, actor_id, recipient, body, status)
        VALUES (${input.requestId}::uuid, ${input.actorId}::uuid, ${input.recipient}, ${input.body}, 'pending')
        ON CONFLICT (request_id) DO NOTHING RETURNING request_id::text`;
      if (inserted.length) return { kind: "claimed" as const };
      const [row] = await tx.$queryRaw<Row[]>`SELECT request_id::text, actor_id::text, recipient, body, status, provider_sid, provider_error FROM business_sms_sends WHERE request_id = ${input.requestId}::uuid`;
      return { kind: "existing" as const, row: toRow(row) };
    });
  },
  // Only a pending row can be resolved, so a finished row is never rewritten.
  async finish(requestId, status, detail) {
    await prisma.$executeRaw`
      UPDATE business_sms_sends SET status = ${status}, provider_sid = ${detail.sid ?? null}, provider_error = ${detail.error ? detail.error.slice(0, 500) : null}, updated_at = now()
      WHERE request_id = ${requestId}::uuid AND status = 'pending'`;
  },
};
