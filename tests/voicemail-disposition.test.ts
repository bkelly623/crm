import { beforeEach, expect, it, vi } from "vitest";
import { DIALABLE_SDR_STATUSES, SDR_STATUSES } from "@/lib/leads/constants";
import { leadUpdateSchema } from "@/lib/leads/validation";
import { individualCallReason, individualCallMessages } from "@/lib/dialer/individual-lead";
import { listQuery } from "@/lib/leads/query";
import { buildLeadWhere } from "@/lib/leads/filters";

const m = vi.hoisted(() => ({ profile: vi.fn(), find: vi.fn(), update: vi.fn(), many: vi.fn(), raw: vi.fn(), calls: vi.fn(), list: vi.fn(), tag: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  lead: { findFirst: m.find, findUnique: m.find, findMany: m.many, update: m.update },
  leadList: { findFirst: m.list },
  tag: { findFirst: m.tag },
  call: { findMany: m.calls },
  $queryRaw: m.raw,
} }));

import { PATCH } from "@/app/api/leads/[id]/route";
import { GET as listLeads } from "@/app/api/leads/route";

const params = { params: Promise.resolve({ id: "lead-1" }) };
const patch = (body: unknown) => PATCH(new Request("http://localhost/api/leads/lead-1", { method: "PATCH", body: JSON.stringify(body) }), params);

beforeEach(() => {
  vi.resetAllMocks();
  m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" });
  m.find.mockResolvedValue({ id: "lead-1" });
  m.update.mockResolvedValue({ id: "lead-1" });
  m.many.mockResolvedValue([]);
  m.calls.mockResolvedValue([]);
  m.raw.mockResolvedValue([]);
});

it("exposes Voicemail in the shared disposition contract", () => {
  expect(SDR_STATUSES.some(s => s.value === "voicemail" && s.label === "Voicemail")).toBe(true);
  expect(leadUpdateSchema.parse({ sdrStatus: "voicemail" })).toEqual({ sdrStatus: "voicemail" });
  expect(DIALABLE_SDR_STATUSES).toContain("voicemail");
  expect(DIALABLE_SDR_STATUSES).not.toContain("dnc");
  expect(DIALABLE_SDR_STATUSES).not.toContain("appointment_booked");
});

it("persists voicemail through the scoped lead PATCH", async () => {
  expect((await patch({ sdrStatus: "voicemail" })).status).toBe(200);
  expect(m.update).toHaveBeenCalledWith({
    where: { id: "lead-1", OR: [{ setterId: "rep" }, { closerId: "rep" }] },
    data: { sdrStatus: "voicemail" },
  });
});

it("keeps voicemail dialable for future manual calls while DNC stays blocked", () => {
  expect(individualCallReason({ segment: "active", sdrStatus: "voicemail", phone: "+12025550109" })).toBeNull();
  expect(individualCallReason({ segment: "active", sdrStatus: "dnc", phone: "+12025550109" })).toBe("dnc");
  expect(individualCallMessages.status).toMatch(/Voicemail/);
});

it("filters the leads list by voicemail disposition", async () => {
  expect(listQuery.parse({ segment: "active", sdrStatus: "voicemail" }).sdrStatus).toBe("voicemail");
  expect(buildLeadWhere({ sdrStatus: "voicemail" }, "rep")).toMatchObject({ sdrStatus: "voicemail" });
  m.many.mockResolvedValue([{
    id: "lead-vm", businessName: "Voicemail Corp", contactName: null, phone: "+12025550109",
    sdrStatus: "voicemail", source: "manual", industry: null, tags: [],
  }]);
  const res = await listLeads(new Request("http://localhost/api/leads?segment=active&sdrStatus=voicemail"));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.leads).toHaveLength(1);
  expect(body.leads[0].sdrStatus).toBe("voicemail");
  const where = m.many.mock.calls[0][0].where.AND;
  expect(where).toEqual(expect.arrayContaining([expect.objectContaining({ sdrStatus: "voicemail" })]));
});
