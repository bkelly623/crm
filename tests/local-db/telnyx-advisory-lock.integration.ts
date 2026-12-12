import { afterAll, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertLocalUrl } from "./guard";

const db = new PrismaClient({ datasourceUrl: assertLocalUrl(process.env.POSTGRES_PRISMA_URL!) });
afterAll(async () => { await db.$disconnect(); });

it("locks with executeRaw and records the queryRaw void failure without writing", async () => {
  const digest = () => db.$queryRaw<{ intents: number; leases: number }[]>`
    SELECT (SELECT count(*)::int FROM call_intents) AS intents,
           (SELECT count(*)::int FROM call_intent_leases) AS leases`;
  const before = await digest();
  await expect(db.$transaction(async tx => {
    const affected = await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"telnyx:+10000000000"}, 0))`;
    expect(typeof affected).toBe("number");
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"telnyx:+10000000000"}, 0))`;
  })).rejects.toMatchObject({ code: "P2010" });
  expect(await digest()).toEqual(before);
});
