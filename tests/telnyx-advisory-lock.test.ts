import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("does not read the void advisory lock with queryRaw", () => {
  const source = readFileSync(new URL("../src/lib/telnyx/call-intents.ts", import.meta.url), "utf8");
  expect(source.includes("$queryRaw`SELECT pg_advisory_xact_lock")).toBe(false);
  expect(source.includes("$executeRaw`SELECT pg_advisory_xact_lock")).toBe(true);
});
