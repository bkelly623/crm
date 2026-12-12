import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ profile: vi.fn(), lead: vi.fn(), calls: vi.fn(), lease: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.lead }, call: { count: m.calls }, callIntentLease: { findFirst: m.lease } } }));
import { GET } from "@/app/api/dialer/leads/[id]/route";

const owned = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", segment: "active", industry: null, location: null, website: null };
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const call = (id: string, search = "") => GET(new Request(`http://localhost/api/dialer/leads/${encodeURIComponent(id)}${search}`), context(id));

beforeEach(() => {
  vi.resetAllMocks();
  m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" });
  m.lead.mockResolvedValue(owned);
  m.calls.mockResolvedValue(0);
  m.lease.mockResolvedValue(null);
});

it("returns an owned lead that is not on a list", async () => {
  const body = await (await call("lead-owned")).json();
  expect(body.lead.id).toBe("lead-owned");
  expect(body.reason).toBeNull();
  expect(m.lead.mock.calls[0][0].where.AND).toContainEqual({ id: "lead-owned" });
  expect(JSON.stringify(m.lead.mock.calls[0][0].where)).not.toContain("listId");
});

it("denies a lead outside the actor scope", async () => {
  m.lead.mockResolvedValue(null);
  const res = await call("lead-other");
  expect(res.status).toBe(404);
  expect(m.lead.mock.calls[0][0].where.AND[0]).toEqual({ OR: [{ setterId: "rep" }, { closerId: "rep" }] });
  expect(m.calls).not.toHaveBeenCalled();
});

it("denies DNC without offering the lead as callable", async () => {
  m.lead.mockResolvedValue({ ...owned, sdrStatus: "dnc" });
  const body = await (await call("lead-owned")).json();
  expect(body.reason).toBe("dnc");
  expect(body.message).toMatch(/DNC/);
  expect(m.calls).not.toHaveBeenCalled();
});

it.each(["", " ", "x".repeat(201), " lead"])("rejects invalid id %j before a query", async (id) => {
  expect((await call(id)).status).toBe(400);
  expect(m.lead).not.toHaveBeenCalled();
});

it.each(["?leadId=other", "?drop=calls", "?id=lead-owned"])("rejects query injection %s before a query", async (search) => {
  expect((await call("lead-owned", search)).status).toBe(400);
  expect(m.lead).not.toHaveBeenCalled();
});

it.each(["failed", "busy", "no_answer", "canceled"])("allows a fresh manual retry after a recent %s call", async (status) => {
  m.calls.mockImplementation(async (args: { where?: { status?: { in?: string[] } } }) => (args?.where?.status?.in?.includes(status) ? 1 : 0));
  const res = await call("lead-owned");
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.reason).toBeNull();
  expect(body.lead.id).toBe("lead-owned");
  expect(body).not.toHaveProperty("cooldown");
  expect(m.calls).not.toHaveBeenCalled();
});

it("reports an existing lease instead of starting another call", async () => {
  m.lease.mockResolvedValue({ intentId: "intent-1" });
  const body = await (await call("lead-owned")).json();
  expect(body.reason).toBe("reserved");
  expect(body.numbers).toEqual([]);
});

it("keeps the reserved guard even when the lead has recent failed history", async () => {
  m.calls.mockResolvedValue(3);
  m.lease.mockResolvedValue({ intentId: "intent-1" });
  const body = await (await call("lead-owned")).json();
  expect(body.reason).toBe("reserved");
  expect(m.lease.mock.calls[0][0].where).toEqual({ OR: [{ userId: "rep" }, { leadId: "lead-owned" }] });
});

it("keeps DNC blocked even when the lead has recent failed history", async () => {
  m.calls.mockResolvedValue(3);
  m.lead.mockResolvedValue({ ...owned, sdrStatus: "dnc" });
  const body = await (await call("lead-owned")).json();
  expect(body.reason).toBe("dnc");
  expect(m.lease).not.toHaveBeenCalled();
});
