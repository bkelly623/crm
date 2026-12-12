import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ profile: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), enroll: vi.fn(), list: vi.fn(), get: vi.fn(), transition: vi.fn(), current: vi.fn(), publish: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.findFirst, findMany: m.findMany, update: m.update, updateMany: m.update } } }));
vi.mock("@/lib/sequences/store", () => ({ enroll: m.enroll, listEnrollments: m.list, getEnrollment: m.get, transition: m.transition, currentVersion: m.current, publishVersion: m.publish }));
import { GET, POST } from "@/app/api/sequences/enrollments/route";
import { PATCH } from "@/app/api/sequences/enrollments/[id]/route";
import { POST as publish } from "@/app/api/sequences/versions/route";
import { DEFAULT_STEPS, renderStep, addBusinessDays, canonicalEmail, firstName, MissingMergeField, mergeFields } from "@/lib/sequences/templates";

const rep = { id: "11111111-1111-4111-8111-111111111111", role: "sales_rep" };
const key = "22222222-2222-4222-8222-222222222222";
const enrollmentId = "33333333-3333-4333-8333-333333333333";
const lead = { id: "lead-1", businessName: "Acme Plumbing", contactName: "Dana Lee", email: "  Dana@Acme.Example ", sdrStatus: "callback", segment: "active" };
const stored = { id: enrollmentId, leadId: "lead-1", recipient: "dana@acme.example", state: "active", stopReason: null, nextStep: 0, totalSteps: 3, version: 1, nextDueAt: "2026-10-16T00:00:00.000Z", lastSentAt: null, lastSendState: null, enrolledBy: rep.id, createdAt: "2026-10-16T00:00:00.000Z" };
const post = (body: unknown, headers: Record<string, string> = {}) => new Request("http://localhost/api/sequences/enrollments", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const patch = (action: unknown, id = enrollmentId) => PATCH(new Request(`http://localhost/api/sequences/enrollments/${id}`, { method: "PATCH", body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) });
beforeEach(() => {
  vi.clearAllMocks();
  m.profile.mockResolvedValue(rep);
  m.findFirst.mockResolvedValue(lead);
  m.findMany.mockResolvedValue([lead]);
});

it("enrolls the lead's saved, canonical email for the signed-in actor; delivery is pending setup and nothing is due", async () => {
  m.enroll.mockResolvedValue({ kind: "created", enrollment: stored });
  const res = await POST(post({ leadId: "lead-1", clientKey: key }));
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(m.enroll).toHaveBeenCalledWith({ leadId: "lead-1", recipient: "dana@acme.example", actorId: rep.id, clientKey: key });
  expect(m.findFirst.mock.calls[0][0].where).toEqual({ OR: [{ setterId: rep.id }, { closerId: rep.id }], id: "lead-1" });
  expect(body).toMatchObject({ senderConfigured: false, enrollment: { state: "active", delivery: "pending_setup", nextDueAt: null, lastSentAt: null, currentStep: 1, totalSteps: 3, email: "dana@acme.example" } });
  expect(m.update).not.toHaveBeenCalled();
  expect(JSON.stringify(body)).not.toMatch(/\bsent\b(?!.*yet)|interested|demo/i);
});

it("replays the same click as 200 and maps dedup/suppression/key reuse to 409", async () => {
  m.enroll.mockResolvedValueOnce({ kind: "replayed", enrollment: stored })
    .mockResolvedValueOnce({ kind: "already_enrolled" })
    .mockResolvedValueOnce({ kind: "suppressed", reason: "bounce" })
    .mockResolvedValueOnce({ kind: "suppressed", reason: "opt_out" })
    .mockResolvedValueOnce({ kind: "key_conflict" });
  expect((await POST(post({ leadId: "lead-1", clientKey: key }))).status).toBe(200);
  for (const text of ["already in an active or paused sequence", "bounced", "opted out", "key already used"]) {
    const res = await POST(post({ leadId: "lead-1", clientKey: key }));
    expect(res.status).toBe(409); expect((await res.json()).error).toContain(text);
  }
});

it("requires auth, a sales role, the lead in current assignment, same-site and a strict body", async () => {
  m.profile.mockResolvedValueOnce(null);
  expect((await POST(post({ leadId: "lead-1", clientKey: key }))).status).toBe(401);
  m.profile.mockResolvedValueOnce({ id: rep.id, role: "client" });
  expect((await POST(post({ leadId: "lead-1", clientKey: key }))).status).toBe(403);
  expect((await POST(post({ leadId: "lead-1", clientKey: key }, { origin: "https://evil.example", host: "crm.example" }))).status).toBe(403);
  for (const bad of [{ leadId: "lead-1" }, { leadId: "lead-1", clientKey: "x" }, { leadId: "lead-1", clientKey: key, email: "other@x.example" }, { leadId: "lead-1", clientKey: key, actorId: "someone" }])
    expect((await POST(post(bad))).status).toBe(400);
  m.findFirst.mockResolvedValueOnce(null);
  expect((await POST(post({ leadId: "reassigned", clientKey: key }))).status).toBe(404);
  expect(m.enroll).not.toHaveBeenCalled();
});

it.each([
  [{ sdrStatus: "dnc" }, 409, "DNC"],
  [{ segment: "trashed" }, 409, "trashed"],
  [{ email: null }, 422, "Save a valid email"],
  [{ email: "not-an-email" }, 422, "Save a valid email"],
])("refuses %o without enrolling", async (patchLead, status, text) => {
  m.findFirst.mockResolvedValueOnce({ ...lead, ...patchLead });
  const res = await POST(post({ leadId: "lead-1", clientKey: key }));
  expect(res.status).toBe(status); expect((await res.json()).error).toContain(text);
  expect(m.enroll).not.toHaveBeenCalled();
});

it("503s when the tables are not installed", async () => {
  m.enroll.mockRejectedValueOnce(new Error("relation does not exist"));
  expect((await POST(post({ leadId: "lead-1", clientKey: key }))).status).toBe(503);
  m.list.mockRejectedValueOnce(new Error("relation does not exist"));
  expect((await GET(new Request("http://localhost/api/sequences/enrollments"))).status).toBe(503);
});

it("GET lists only enrollments whose lead is in the caller's current scope", async () => {
  m.list.mockResolvedValue([stored, { ...stored, id: "44444444-4444-4444-8444-444444444444", leadId: "lead-gone" }]);
  m.findMany.mockResolvedValue([lead]);
  const res = await GET(new Request("http://localhost/api/sequences/enrollments?leadIds=lead-1,lead-gone"));
  const body = await res.json();
  expect(body.enrollments.map((e: { leadId: string }) => e.leadId)).toEqual(["lead-1"]);
  expect(m.list).toHaveBeenCalledWith(["lead-1", "lead-gone"]);
  expect(m.findMany.mock.calls[0][0].where).toEqual({ OR: [{ setterId: rep.id }, { closerId: rep.id }], id: { in: ["lead-1", "lead-gone"] } });
  expect((await GET(new Request(`http://localhost/api/sequences/enrollments?leadIds=${Array(51).fill("x").join(",")}`))).status).toBe(400);
});

it("pause/resume/remove are scoped, strict, and report invalid transitions", async () => {
  m.get.mockResolvedValue(stored);
  m.transition.mockResolvedValueOnce({ ...stored, state: "paused" }).mockResolvedValueOnce("invalid").mockResolvedValueOnce("suppressed");
  const paused = await patch("pause");
  expect(paused.status).toBe(200); expect((await paused.json()).enrollment).toMatchObject({ state: "paused", delivery: "not_scheduled", nextDueAt: null });
  expect((await patch("pause")).status).toBe(409);
  expect((await patch("resume")).status).toBe(409);
  expect((await patch("delete")).status).toBe(400);
  expect((await patch("pause", "not-a-uuid")).status).toBe(400);
  m.findFirst.mockResolvedValueOnce(null);
  expect((await patch("remove")).status).toBe(404);
  expect(m.transition).toHaveBeenCalledTimes(3);
});

it("only admins publish template versions, with strict steps", async () => {
  const req = (body: unknown) => new Request("http://localhost/api/sequences/versions", { method: "POST", body: JSON.stringify(body) });
  expect((await publish(req({ steps: DEFAULT_STEPS }))).status).toBe(403);
  m.profile.mockResolvedValue({ id: rep.id, role: "admin" });
  expect((await publish(req({ steps: [] }))).status).toBe(400);
  expect((await publish(req({ steps: [{ ...DEFAULT_STEPS[0], html: "<b>" }] }))).status).toBe(400);
  m.publish.mockResolvedValueOnce({ id: "v2", version: 2, steps: DEFAULT_STEPS });
  expect((await publish(req({ steps: DEFAULT_STEPS }))).status).toBe(201);
  expect(m.publish).toHaveBeenCalledWith(DEFAULT_STEPS, rep.id);
});

it("default copy: three requested-info emails at 0, +3 and +5 business days, factual, with opt-out, and never renders with a missing field", () => {
  expect(DEFAULT_STEPS.map(s => s.delayBusinessDays)).toEqual([0, 3, 5]);
  const values = Object.fromEntries(mergeFields.map(f => [f, `<${f}>`]));
  for (const step of DEFAULT_STEPS) {
    const { subject, text } = renderStep(step, values);
    expect(subject + text).not.toMatch(/\{\{|\$|%|guarantee|revenue|price|pricing|available (today|now)|24\/7|increase/i);
    expect(text).toContain('Reply "unsubscribe"'); expect(text).toContain("<postal_address>");
    expect(() => renderStep(step, { ...values, postal_address: " " })).toThrow(MissingMergeField);
  }
  expect(DEFAULT_STEPS[0].body).toMatch(/missed-call text-back/i); expect(DEFAULT_STEPS[0].body).toMatch(/AI voice/i);
  expect(addBusinessDays(new Date("2026-10-16T15:00:00Z"), 3).toISOString()).toBe("2026-10-21T15:00:00.000Z");
  expect(canonicalEmail("  A@B.Example ")).toBe("a@b.example"); expect(canonicalEmail("nope")).toBeNull();
  expect(firstName("  Dana Lee ")).toBe("Dana"); expect(firstName(null)).toBe("there");
});
