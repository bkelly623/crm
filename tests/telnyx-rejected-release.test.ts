import { generateKeyPairSync } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({
  leases: 1,
  fetches: 0,
  intent: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: async (strings: TemplateStringsArray) => query(strings.join(" ")),
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => execute(strings.join(" "), values),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $queryRaw: async (strings: TemplateStringsArray) => query(strings.join(" ")),
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => execute(strings.join(" "), values),
    }),
  },
}));

function query(sql: string) {
  if (sql.includes("FROM call_intents")) return db.intent ? [db.intent] : [];
  return [];
}
function execute(sql: string, values: unknown[]) {
  if (sql.includes("DELETE FROM call_intent_leases") && sql.includes("telnyx_dispatch_state = 'rejected'") && db.intent?.dispatchState === "rejected" && db.intent.childControlId == null && db.intent.childStatus == null && db.intent.finishedAt == null && ["completed", "busy", "no-answer", "failed", "canceled"].includes(String(db.intent.parentStatus))) {
    db.leases = 0;
    return 1;
  }
  if (sql.includes("parent_status") && db.intent) {
    db.intent.parentStatus = values[0];
    db.intent.childStatus = values[1];
    db.intent.finishedAt = values.find(value => value instanceof Date) ?? db.intent.finishedAt;
  }
  if (sql.includes("telnyx_dispatch_state = ") && db.intent && sql.includes("telnyx_dispatch_state = 'claimed'")) return [];
  if (sql.includes("SET telnyx_dispatch_state") && db.intent) db.intent.dispatchState = values[0];
  return 1;
}

import { applyTelnyxLeg, reconcileTelnyxCallIntent } from "@/lib/telnyx/call-lifecycle";
import { readTelnyxIntentStatus } from "@/lib/telnyx/intent-status";

const intentId = "87d1f44c-149b-4880-89fb-c9f4a1676a9d";
const userId = "11111111-1111-4111-8111-111111111111";
const parentId = "v3:ParentControlIdValue0001";
const sessionId = "2dc1b3c8-f9e0-11ea-bc5a-02420a0f7768";

function liveRow(patch: Record<string, unknown> = {}) {
  db.leases = 1;
  db.fetches = 0;
  db.intent = {
    id: intentId, userId, leadId: "lead-1", state: "bound", callerNumber: "+12025550101", destination: "+12025550199",
    phoneNumberId: "1293384261075731499", parentControlId: parentId, childControlId: null, sessionId,
    childSessionId: null, parentLegId: "2dc6fc34-f9e0-11ea-b68e-02420a0f7768", childLegId: null,
    dispatchState: "rejected", parentStatus: "completed", childStatus: null, finishedAt: null, ...patch,
  };
}

beforeEach(() => {
  liveRow();
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_PUBLIC_KEY", Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"));
  vi.stubEnv("TELNYX_CONNECTION_ID", "1293384261075731499");
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "2293384261075731401");
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
  vi.stubGlobal("fetch", vi.fn(async () => {
    db.fetches += 1;
    return Response.json({ data: [], meta: {} });
  }));
});

it("releases the live rejected no-child row on reconcile without a provider call or a fabricated child", async () => {
  const outcome = await reconcileTelnyxCallIntent(userId, intentId);
  expect(outcome).toBe("settled");
  expect(db.leases).toBe(0);
  expect(db.intent).toMatchObject({ childControlId: null, finishedAt: null, dispatchState: "rejected", state: "bound" });
  expect(db.fetches).toBe(0);
});

it("keeps a claimed or uncertain call with no child", async () => {
  liveRow({ dispatchState: "claimed", parentStatus: "completed" });
  await expect(reconcileTelnyxCallIntent(userId, intentId)).resolves.toBe("held");
  expect(db.leases).toBe(1);
  expect(db.fetches).toBeGreaterThan(0);
  liveRow({ dispatchState: "uncertain", parentStatus: "in-progress" });
  await expect(reconcileTelnyxCallIntent(userId, intentId)).resolves.toBe("held");
  expect(db.leases).toBe(1);
});
