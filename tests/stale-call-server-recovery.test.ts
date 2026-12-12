import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Raw = { sql: string; values: unknown[] };
const m = vi.hoisted(() => {
  const state = {
    rows: [] as Array<Record<string, unknown>>,
    reads: [] as Raw[],
    writes: [] as Raw[],
    order: [] as string[],
    fetch: vi.fn(),
    profile: vi.fn(),
    lead: vi.fn(),
    lease: vi.fn(),
    raw: (label: "read" | "write") => async (strings: TemplateStringsArray, ...values: unknown[]) => {
      (label === "read" ? state.reads : state.writes).push({ sql: strings.join("?"), values });
      state.order.push(label);
      return label === "read" ? state.rows : 0;
    },
  };
  return state;
});
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: m.raw("read"),
    $executeRaw: m.raw("write"),
    $transaction: async (fn: (tx: unknown) => unknown) => fn({ $queryRaw: m.raw("read"), $executeRaw: m.raw("write") }),
    lead: { findFirst: m.lead },
    callIntentLease: { findFirst: async (...args: unknown[]) => { m.order.push("lease"); return m.lease(...args); } },
  },
}));
vi.mock("@/lib/telnyx/http", () => ({ telnyxFetch: m.fetch }));

import { reconcileTelnyxCallIntent, settleProvenTelnyxLeases } from "@/lib/telnyx/call-lifecycle";
import { telnyxLegState } from "@/lib/telnyx/commands";
import { GET as leadRoute } from "@/app/api/dialer/leads/[id]/route";

const intentId = "11111111-1111-4111-8111-111111111111";
const parent = "v3:ParentControlIdValue0001";
const child = "v3:ChildControlIdValue00001";
const session = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const bound = { id: intentId, userId: "rep", leadId: "lead-owned", state: "bound", callerNumber: "+16105550101", destination: "+12025550109", phoneNumberId: "6100000000000000001", parentControlId: parent, childControlId: child, sessionId: session, childSessionId: session, parentLegId: session, childLegId: session, dispatchState: "accepted", parentStatus: "in-progress", childStatus: "ringing", finishedAt: null };

function deps(states: Record<string, "alive" | "ended" | "unknown">, finishedOn: string | null = child) {
  const probes: string[] = [];
  const applied: Array<{ controlId: string; status: string }> = [];
  const hangups: string[] = [];
  return {
    probes, applied, hangups,
    overrides: {
      legState: async (id: string) => { probes.push(id); return states[id] ?? "unknown"; },
      apply: async (input: { controlId: string; status: string }) => {
        applied.push({ controlId: input.controlId, status: input.status });
        const other = input.controlId === parent ? child : parent;
        return { id: intentId, finished: input.controlId === finishedOn, hangupControlId: input.controlId === finishedOn ? null : other, parentStatus: null, childStatus: null };
      },
      hangup: async (id: string) => { hangups.push(id); },
    } as unknown as Parameters<typeof reconcileTelnyxCallIntent>[2],
  };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  m.rows = []; m.reads = []; m.writes = []; m.order = [];
  m.fetch.mockReset(); m.profile.mockReset(); m.lead.mockReset(); m.lease.mockReset();
  vi.stubEnv("VOICE_PROVIDER", "telnyx");
  vi.stubEnv("TELNYX_SCHEMA_READY", "true");
  vi.stubEnv("TELNYX_CALLING_ENABLED", "true");
  vi.stubEnv("TELNYX_CALL_PARKING_ENABLED", "true");
  vi.stubEnv("TELNYX_API_KEY", "synthetic-server-key");
  vi.stubEnv("TELNYX_PUBLIC_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("TELNYX_CONNECTION_ID", "1293384261075731499");
  vi.stubEnv("TELNYX_CALL_CONTROL_APP_ID", "2293384261075731401");
  vi.stubEnv("TELNYX_TELEPHONY_CREDENTIAL_ID", "cred-123");
  vi.stubEnv("TELNYX_PARK_SIP_URI", "sip:crm-park@sip.telnyx.com");
  vi.stubEnv("TELNYX_WEBHOOK_BASE_URL", "https://crm.example.test");
  vi.stubEnv("TELNYX_ATTEMPT_TIMEZONE", "America/New_York");
});

it("keeps a real call: both legs alive is held with no write or hangup", async () => {
  m.rows = [bound];
  const d = deps({ [parent]: "alive", [child]: "alive" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("held");
  expect(d.applied).toEqual([]);
  expect(d.hangups).toEqual([]);
  expect(m.writes).toEqual([]);
});

it("keeps the exact lease when the provider status is unknown", async () => {
  m.rows = [bound];
  const d = deps({ [parent]: "unknown", [child]: "ended" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("held");
  expect(d.probes).toEqual([parent]);
  expect(d.applied).toEqual([]);
  expect(d.hangups).toEqual([]);
});

it("settles a lost-webhook call only after both stored legs are proven ended", async () => {
  m.rows = [bound];
  const d = deps({ [parent]: "ended", [child]: "ended" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("settled");
  expect(d.applied).toEqual([{ controlId: parent, status: "completed" }, { controlId: child, status: "failed" }]);
  expect(d.hangups).toEqual([]);
});

it("records an answered recipient leg proven ended as completed", async () => {
  m.rows = [{ ...bound, parentStatus: "completed", childStatus: "in-progress" }];
  const d = deps({ [child]: "ended" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("settled");
  expect(d.probes).toEqual([child]);
  expect(d.applied).toEqual([{ controlId: child, status: "completed" }]);
});

it("hangs up a live orphan recipient leg once the browser leg is ended, without releasing", async () => {
  m.rows = [{ ...bound, parentStatus: "completed", childStatus: "in-progress" }];
  const d = deps({ [child]: "alive" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("held");
  expect(d.hangups).toEqual([child]);
  expect(d.applied).toEqual([]);
});

it("hangs up a lingering browser leg when the recipient leg is proven ended", async () => {
  m.rows = [bound];
  const d = deps({ [parent]: "alive", [child]: "ended" }, null);
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("held");
  expect(d.applied).toEqual([{ controlId: child, status: "failed" }]);
  expect(d.hangups).toEqual([parent]);
});

it("keeps an uncertain no-child dispatch held and never probes or hangs up", async () => {
  m.rows = [{ ...bound, dispatchState: "uncertain", childControlId: null, childStatus: null, parentStatus: "completed" }];
  m.fetch.mockResolvedValue(Response.json({ data: [], meta: {} }));
  const d = deps({ [parent]: "ended" });
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("held");
  expect(d.probes).toEqual([]);
  expect(d.applied).toEqual([]);
  expect(d.hangups).toEqual([]);
});

it("releases a lease left behind on an already finished intent, scoped to the owner", async () => {
  m.rows = [{ ...bound, parentStatus: "completed", childStatus: "completed", finishedAt: new Date() }];
  const d = deps({});
  expect(await reconcileTelnyxCallIntent("rep", intentId, d.overrides)).toBe("settled");
  expect(d.probes).toEqual([]);
  expect(m.writes).toHaveLength(1);
  expect(m.writes[0].sql).toMatch(/DELETE FROM call_intent_leases/);
  expect(m.writes[0].values).toEqual([intentId, "rep"]);
});

it("returns absent for another owner's or unknown intent without any provider read", async () => {
  m.rows = [];
  const d = deps({ [parent]: "ended", [child]: "ended" });
  expect(await reconcileTelnyxCallIntent("other-rep", intentId, d.overrides)).toBe("absent");
  expect(m.reads[0].sql).toMatch(/user_id = \?::uuid/);
  expect(m.reads[0].values).toContain("other-rep");
  expect(d.probes).toEqual([]);
  expect(m.writes).toEqual([]);
});

it("treats only a matching is_alive=false record as ended", async () => {
  m.fetch.mockResolvedValueOnce(Response.json({ data: { call_control_id: parent, is_alive: false } }));
  expect(await telnyxLegState(parent)).toBe("ended");
  m.fetch.mockResolvedValueOnce(Response.json({ data: { call_control_id: parent, is_alive: true } }));
  expect(await telnyxLegState(parent)).toBe("alive");
  m.fetch.mockResolvedValueOnce(Response.json({ data: { call_control_id: child, is_alive: false } }));
  expect(await telnyxLegState(parent)).toBe("unknown");
  m.fetch.mockResolvedValueOnce(Response.json({ errors: [{ code: "90015" }] }, { status: 404 }));
  expect(await telnyxLegState(parent)).toBe("unknown");
  m.fetch.mockResolvedValueOnce(Response.json({ data: { call_control_id: parent } }));
  expect(await telnyxLegState(parent)).toBe("unknown");
  m.fetch.mockRejectedValueOnce(new Error("network"));
  expect(await telnyxLegState(parent)).toBe("unknown");
  expect(await telnyxLegState("not a control id")).toBe("unknown");
  expect(m.fetch.mock.calls.map(([path]) => path)).toEqual(Array(6).fill(`/calls/${encodeURIComponent(parent)}`));
});

it("expires only unbound issued intents past expiry, never a bound or dispatched one", async () => {
  await settleProvenTelnyxLeases("rep");
  await settleProvenTelnyxLeases("rep", "lead-owned");
  const [own, lead, release] = [m.writes[0], m.writes[2], m.writes[3]];
  for (const write of [own, lead]) {
    expect(write.sql).toMatch(/state = 'issued'/);
    expect(write.sql).toMatch(/telnyx_parent_call_control_id IS NULL AND telnyx_dispatch_state IS NULL/);
    expect(write.sql).toMatch(/expires_at <= clock_timestamp\(\)/);
  }
  expect(own.values).toEqual(["rep"]);
  expect(lead.values).toEqual(["rep", "lead-owned"]);
  expect(release.sql).toMatch(/i\.user_id = \?::uuid/);
  expect(release.sql).toMatch(/finished_at IS NOT NULL/);
  expect(release.values).toEqual(["rep"]);
});

it("sweeps proven leftovers before the lead route reports reserved", async () => {
  m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" });
  m.lead.mockResolvedValue({ id: "lead-owned", businessName: "JB Towing fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", segment: "active", industry: null, location: null, market: null, website: null });
  m.lease.mockResolvedValue({ intentId });
  const body = await (await leadRoute(new Request("http://localhost/api/dialer/leads/lead-owned"), { params: Promise.resolve({ id: "lead-owned" }) })).json();
  expect(body.reason).toBe("reserved");
  const firstLease = m.order.indexOf("lease");
  expect(m.order.slice(0, firstLease).filter(step => step === "write").length).toBeGreaterThanOrEqual(3);
  expect(m.writes.some(write => write.values.includes("lead-owned"))).toBe(true);
});
