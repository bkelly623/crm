import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
const m = vi.hoisted(() => ({ profile: vi.fn(), find: vi.fn(), raw: vi.fn(), calls: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.find, findUnique: m.find }, $queryRaw: m.raw } }));
import Page from "@/app/dashboard/leads/[id]/page";
const params = { params: Promise.resolve({ id: "lead-1" }) };
const lead = { id: "lead-1", businessName: "Fixture", sdrStatus: "no_contact", segment: "active", notes: "Actual existing note", tasks: [], calls: [{ id: "call-1", status: "no_answer", startedAt: new Date("2026-10-01T12:00:00.000Z"), twilioCallSid: "CA1", recordingUrl: "https://provider.example/private" }] };
beforeEach(() => { vi.resetAllMocks(); m.profile.mockResolvedValue({ id: "rep", role: "sales_rep" }); m.find.mockResolvedValue(lead); m.calls.mockImplementation(async () => (await m.find.mock.results[0]?.value)?.calls ?? []); m.raw.mockImplementation(async (strings: TemplateStringsArray) => strings.join("?").includes("FROM calls WHERE lead_id") ? (await m.calls()).map((c: { id: string; status: string; startedAt: Date; twilioCallSid: string | null; recordingUrl: string | null }) => ({ ...c, providerCallId: null })) : []); });
it.each(["client", "hiring_manager", "project_manager", "unknown"])("server render denies %s without querying leads", async role => {
  m.profile.mockResolvedValue({ id: "rep", role });
  await expect(Page(params)).rejects.toThrow(); expect(m.find).not.toHaveBeenCalled();
});
it("server render denies unauthenticated users", async () => {
  m.profile.mockResolvedValue(null); await expect(Page(params)).rejects.toThrow(); expect(m.find).not.toHaveBeenCalled();
});
it("server render enforces assignment and hides missing or inaccessible records", async () => {
  m.find.mockResolvedValue(null); await expect(Page(params)).rejects.toThrow();
  expect(m.find.mock.calls[0][0].where).toEqual({ id: "lead-1", OR: [{ setterId: "rep" }, { closerId: "rep" }] });
});
it.each(["sales_rep", "admin", "sales_manager"])("renders editable workspace for authorized %s without inert calling buttons", async role => {
  m.profile.mockResolvedValue({ id: "rep", role });
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}>{await Page(params)}</AppRouterContext.Provider>);
  expect(html).not.toContain("Actual existing note"); expect(html).toContain("Save lead"); expect(html).toContain("Add follow-up");
  expect(html).toContain("Recent call history"); expect(html).toContain("no answer"); expect(html).toContain("playback not authorized");
  expect(html).not.toContain("provider.example");
  expect(html).toContain('aria-label="Call Fixture"'); expect(html).toContain(">Call<");
  expect(html).not.toContain("Book Appointment"); expect(html).not.toContain('href="tel:');
  expect(m.find.mock.calls[0][0].where).toEqual(role === "sales_rep" ? { id: "lead-1", OR: [{ setterId: "rep" }, { closerId: "rep" }] } : { id: "lead-1" });
});
it("says history is unavailable when the intent read fails instead of a partial timeline", async () => {
  m.raw.mockRejectedValue(new Error("intent read failed"));
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}>{await Page(params)}</AppRouterContext.Provider>);
  expect(html).toContain("Call history is unavailable");
  expect(html).not.toContain("no answer");
  expect(html).not.toContain("provider.example");
});
it("renders the shared first history page and offers older attempts from its cursor", async () => {
  const calls = Array.from({ length: 50 }, (_, i) => ({ id: `call-${i}`, status: "no_answer", startedAt: new Date("2026-10-01T12:00:00.000Z"), twilioCallSid: `CAchild${i}`, recordingUrl: null }));
  m.find.mockResolvedValue({ ...lead, calls });
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}>{await Page(params)}</AppRouterContext.Provider>);
  expect(html).toContain("Recent call history");
  expect(html).toContain("Load older attempts");
  expect(html.match(/no answer/g)).toHaveLength(25);
  const callQuery = m.raw.mock.calls.find(c => (c[0] as TemplateStringsArray).join("?").includes("FROM calls WHERE lead_id"));
  expect(callQuery).toContain(26);
});
