import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

const seen: unknown[] = [];
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
const m = vi.hoisted(() => ({ profile: vi.fn(), find: vi.fn(), raw: vi.fn(async () => []) }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.find }, $queryRaw: m.raw } }));
vi.mock("@/components/leads/lead-workspace", () => ({
  LeadWorkspace: (props: { lead: object }) => {
    seen.push(props.lead);
    return <p>workspace</p>;
  },
}));
import Page from "@/app/dashboard/leads/[id]/page";

const lead = {
  id: "lead-1", businessName: "Fixture", contactName: null, phone: null, email: null, website: null,
  revenue: null, location: null, industry: null, sicCode: null, market: null, type: null,
  sdrStatus: "no_contact", segment: "active", notes: "note",
  tasks: [{ id: "task-1", userId: "rep", note: "n", status: "open", dueAt: new Date("2026-10-01T12:00:00.000Z") }],
  calls: [{ id: "call-1", recordingUrl: "https://provider.example/private", status: "no_answer", startedAt: new Date("2026-10-01T12:00:00.000Z"), twilioCallSid: "CAchild" }],
};

beforeEach(() => {
  seen.length = 0;
  m.profile.mockResolvedValue({ id: "rep", role: "admin" });
  m.find.mockResolvedValue(lead);
  m.raw.mockResolvedValue([]);
});

it("passes only workspace fields to the client and omits nested calls", async () => {
  renderToStaticMarkup(<AppRouterContext.Provider value={router}>{await Page({ params: Promise.resolve({ id: "lead-1" }) })}</AppRouterContext.Provider>);
  expect(seen).toHaveLength(1);
  expect(seen[0]).not.toHaveProperty("calls");
  expect(seen[0]).not.toHaveProperty("tasks");
  expect(JSON.stringify(seen[0])).not.toContain("recordingUrl");
  expect(JSON.stringify(seen[0])).not.toContain("provider.example");
});
