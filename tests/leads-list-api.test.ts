import { beforeEach, expect, it, vi } from "vitest";
import { encodeLeadCursor } from "@/lib/leads/list-cursor";
import { matches } from "./support/lead-query-fixture";

const m = vi.hoisted(() => ({ profile: vi.fn(), many: vi.fn(), first: vi.fn(), calls: vi.fn(), raw: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    lead: { findMany: m.many, findFirst: m.first },
    call: { findMany: m.calls },
    $queryRaw: m.raw,
  },
}));
vi.mock("@/lib/leads/selection", () => ({ organizerConstraints: vi.fn(async () => []) }));

import { GET } from "@/app/api/leads/route";

beforeEach(() => {
  vi.resetAllMocks();
  m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" });
  m.many.mockResolvedValue([]);
  m.first.mockResolvedValue(null);
  m.calls.mockResolvedValue([]);
  m.raw.mockResolvedValue([]);
});

it("orders by business name ascending before pagination", async () => {
  m.many.mockResolvedValue([
    { id: "b", businessName: "Alpha", contactName: null, phone: null, sdrStatus: "no_contact", source: "manual", industry: "Plumbing", tags: [] },
    { id: "a", businessName: "Beta", contactName: null, phone: null, sdrStatus: "no_contact", source: "manual", industry: null, tags: [] },
  ]);
  const res = await GET(new Request("http://localhost/api/leads?sort=name_asc"));
  const body = await res.json();
  expect(body.leads.map((row: { businessName: string }) => row.businessName)).toEqual(["Alpha", "Beta"]);
  expect(m.many.mock.calls[0][0].orderBy).toEqual([{ businessName: "asc" }, { id: "asc" }]);
});

it("pages duplicate names with a name+id compound cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    id: `id-${String(i).padStart(2, "0")}`, businessName: "Same", contactName: null, phone: null, sdrStatus: "no_contact", source: "manual",
    industry: null, tags: [], segment: "active", setterId: "rep", closerId: null,
  }));
  m.many.mockImplementation(async (query: { where: object; take: number }) => {
    const filtered = rows.filter(row => matches(row, query.where));
    filtered.sort((a, b) => a.businessName.localeCompare(b.businessName) || a.id.localeCompare(b.id));
    return filtered.slice(0, query.take);
  });
  const first = await GET(new Request("http://localhost/api/leads?sort=name_asc"));
  const page = await first.json();
  expect(page.leads).toHaveLength(50);
  expect(page.nextCursor).toBe(encodeLeadCursor("Same", "id-49"));
  const second = await (await GET(new Request(`http://localhost/api/leads?sort=name_asc&after=${encodeURIComponent(page.nextCursor)}`))).json();
  expect(second.leads.map((row: { id: string }) => row.id)).toEqual(["id-50"]);
  const predicate = m.many.mock.calls.at(-1)?.[0].where.AND;
  expect(predicate).toEqual(expect.arrayContaining([
    expect.objectContaining({
      OR: [
        { businessName: { gt: "Same" } },
        { AND: [{ businessName: "Same" }, { id: { gt: "id-49" } }] },
      ],
    }),
  ]));
});

it("filters by exact stored industry and keeps unauthorized history empty", async () => {
  m.many.mockResolvedValue([
    { id: "p", businessName: "Pipes", contactName: null, phone: null, sdrStatus: "no_contact", source: "manual", industry: "Plumbing", tags: [] },
  ]);
  const body = await (await GET(new Request("http://localhost/api/leads?industry=Plumbing"))).json();
  expect(m.many.mock.calls[0][0].where.AND).toEqual(expect.arrayContaining([expect.objectContaining({ industry: "Plumbing" })]));
  expect(body.leads[0].attempts).toEqual([]);
  expect(body.leads[0].historyStatus).toBe("ready");
  expect(JSON.stringify(body)).not.toContain("http");
});

it("does not describe a history query failure as an empty call history", async () => {
  m.many.mockResolvedValue([
    { id: "p", businessName: "Pipes", contactName: null, phone: null, sdrStatus: "no_contact", source: "manual", industry: "Plumbing", tags: [] },
  ]);
  m.calls.mockRejectedValue(new Error("history unavailable"));
  const body = await (await GET(new Request("http://localhost/api/leads"))).json();
  expect(body.leads[0].historyStatus).toBe("unavailable");
  expect(body.leads[0].attempts).toEqual([]);
});
