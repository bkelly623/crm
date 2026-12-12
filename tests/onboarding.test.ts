import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ profile: vi.fn(), find: vi.fn(), get: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentProfile: m.profile }));
vi.mock("@/lib/prisma", () => ({ prisma: { lead: { findFirst: m.find } } }));
vi.mock("@/lib/onboarding/store", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/onboarding/store")>(), getOnboarding: m.get, saveOnboarding: m.save }));
import { GET, PUT } from "@/app/api/leads/[id]/onboarding/route";
import { EMPTY, blockingErrors, onboardingSchema, requiredTests, sensitiveReason, stageOf, warnings, type OnboardingData } from "@/lib/onboarding/model";
import { getNavForRole } from "@/lib/nav";

const rep = { id: "11111111-1111-4111-8111-111111111111", role: "sales_rep" };
const ctx = (id = "lead-1") => ({ params: Promise.resolve({ id }) });
const put = (body: unknown, origin: string | null = "http://localhost") => new Request("http://localhost/api/leads/lead-1/onboarding", {
  method: "PUT", headers: { "Content-Type": "application/json", host: "localhost", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
const ready: OnboardingData = {
  ...EMPTY, publicName: "Sample Plumbing", timezone: "America/New_York", ownerName: "Alex Owner", ownerPhone: "+12155550142",
  existingPhone: "+12155550100", phoneType: "landline", routePlan: "forward_to_dedicated", services: ["mctb"],
  replyCopy: "Sorry we missed you. How can we help?", replyCopyApproved: true, registrationStatus: "approved",
};
const record = (d: OnboardingData, version = 1) => ({ ...d, leadId: "lead-1", version, updatedAt: "2026-10-21T15:00:00.000Z" });

beforeEach(() => {
  vi.clearAllMocks();
  m.profile.mockResolvedValue(rep);
  m.find.mockResolvedValue({ id: "lead-1" });
});

describe("validation", () => {
  it("normalizes phones, orders lists, and rejects unknown keys such as passwords or EIN", () => {
    const ok = onboardingSchema.parse({ ...EMPTY, ownerPhone: "(215) 555-0142", services: ["webform", "mctb"], website: "https://example.test" });
    expect(ok).toMatchObject({ ownerPhone: "+12155550142", services: ["mctb", "webform"] });
    for (const bad of [{ password: "x" }, { ein: "12-3456789" }, { cardNumber: "4111" }]) expect(onboardingSchema.safeParse({ ...EMPTY, ...bad }).success).toBe(false);
    for (const [key, value] of [["ownerPhone", "555-1234"], ["website", "example"], ["ownerEmail", "nope"], ["timezone", "Mars/Base"], ["routePlan", "magic"],
      ["services", ["sms_blast"]], ["trialStart", "2026-02-30"], ["registrationReference", "12-3456789"], ["registrationReference", "has space"]] as const) {
      expect(onboardingSchema.safeParse({ ...EMPTY, [key]: value }).success, key).toBe(false);
    }
  });
  it("free text cannot hold card numbers, full EIN or passwords; ordinary phone numbers pass", () => {
    expect(sensitiveReason("Card 4111 1111 1111 1111")).toMatch(/card/);
    expect(sensitiveReason("EIN 12-3456789")).toMatch(/EIN/);
    expect(sensitiveReason("wp admin password: hunter2")).toMatch(/password/);
    expect(sensitiveReason("Voicemail picks up after 4 rings; call 610-300-3001 or 215-555-0100")).toBeNull();
    expect(onboardingSchema.safeParse({ ...EMPTY, voicemailSetup: "login pwd=abc" }).success).toBe(false);
  });
});

describe("readiness", () => {
  it("live requires approved registration, approved copy, every required test and a go-live date", () => {
    expect(requiredTests(ready)).toEqual(["caller_id", "voicemail_order", "missed_call_text", "reply_routing", "opt_out"]);
    const errors = blockingErrors({ ...ready, goLiveStatus: "live", registrationStatus: "brand_submitted", replyCopyApproved: false });
    expect(errors.join(" ")).toMatch(/went live.*approved registration.*approve the reply copy.*5 remaining/);
    expect(blockingErrors({ ...ready, goLiveStatus: "live", wentLiveOn: "2026-10-20", testsPassed: requiredTests(ready) })).toEqual([]);
    expect(blockingErrors({ ...ready, trialStart: "2026-11-01", trialEnd: "2026-10-01" })).toEqual(["Trial end must be on or after trial start."]);
    expect(blockingErrors({ ...ready, trialEnd: "2026-10-01" })).toEqual(["Enter the trial start date before the end date."]);
    expect(blockingErrors({ ...ready, services: ["custom"] })).toContain("Describe the custom service.");
  });
  it("stage follows the saved record only", () => {
    const today = "2026-10-21";
    expect(stageOf(EMPTY, today)).toMatchObject({ stage: "intake" });
    expect(stageOf({ ...ready, registrationStatus: "not_started" }, today)).toEqual({ stage: "setup", next: ["schedule the setup meeting"] });
    expect(stageOf({ ...ready, registrationStatus: "not_started", setupMeetingAt: "2026-10-20T15:00:00.000Z" }, today)).toMatchObject({ stage: "registration" });
    expect(stageOf({ ...ready, registrationStatus: "not_required" }, today)).toMatchObject({ stage: "registration" });
    expect(stageOf(ready, today)).toEqual({ stage: "testing", next: ["5 required test(s)"] });
    expect(stageOf({ ...ready, goLiveStatus: "live", wentLiveOn: "2026-10-20" }, today)).toMatchObject({ stage: "live" });
    expect(stageOf({ ...ready, goLiveStatus: "live", wentLiveOn: "2026-09-01", trialStart: "2026-09-01", trialEnd: "2026-10-01" }, today)).toMatchObject({ stage: "trial_ended" });
  });
  it("warns about hosted SMS limits, cellular hosting, porting promises and trial timing", () => {
    const w = warnings({ ...ready, routePlan: "existing_hosted_sms", phoneType: "cellular", trialStart: "2026-10-01" }).join(" ");
    expect(w).toMatch(/cellular numbers are generally not eligible/); expect(w).toMatch(/does not detect missed voice calls/); expect(w).toMatch(/confirmed, usable go-live/);
    expect(warnings({ ...ready, routePlan: "port_later" }).join(" ")).toMatch(/Do not promise a port date or zero downtime/);
    expect(warnings({ ...ready, services: ["mctb", "webform"] }).join(" ")).toMatch(/inquiry form alone does not give consent/);
  });
});

describe("route", () => {
  it("is in the sales nav only", () => {
    expect(getNavForRole("sales_rep").map(i => i.href)).toContain("/dashboard/onboarding");
    expect(getNavForRole("client").map(i => i.href)).not.toContain("/dashboard/onboarding");
  });
  it("requires a sales profile and the lead in its current scope (reassigned lead is not found)", async () => {
    m.profile.mockResolvedValueOnce(null);
    expect((await GET(new Request("http://localhost"), ctx())).status).toBe(401);
    m.profile.mockResolvedValueOnce({ id: rep.id, role: "client" });
    expect((await GET(new Request("http://localhost"), ctx())).status).toBe(403);
    m.find.mockResolvedValue(null);
    expect((await GET(new Request("http://localhost"), ctx("lead-other"))).status).toBe(404);
    expect((await PUT(put({ expectedVersion: null, data: ready }), ctx("lead-other"))).status).toBe(404);
    expect(m.find).toHaveBeenCalledWith({ where: { OR: [{ setterId: rep.id }, { closerId: rep.id }], id: "lead-other" }, select: { id: true } });
    expect(m.save).not.toHaveBeenCalled();
  });
  it("rejects cross-site writes, unknown fields and bad values with per-field messages; 422 for readiness", async () => {
    expect((await PUT(put({ expectedVersion: null, data: ready }, "https://evil.example"), ctx())).status).toBe(403);
    expect((await PUT(put({ expectedVersion: null, data: ready }, null), ctx())).status).toBe(403);
    const bad = await PUT(put({ expectedVersion: null, data: { ...ready, ownerPhone: "123", password: "x" } }), ctx());
    expect(bad.status).toBe(400);
    expect((await bad.json()).fields).toEqual({ ownerPhone: "Enter a 10-digit US phone number.", password: "This field is not accepted." });
    const notReady = await PUT(put({ expectedVersion: null, data: { ...ready, goLiveStatus: "live" } }), ctx());
    expect(notReady.status).toBe(422);
    expect((await notReady.json()).errors.length).toBeGreaterThan(0);
    expect(m.save).not.toHaveBeenCalled();
  });
  it("creates, updates with the expected version, replays, and reports conflicts with the current record", async () => {
    m.save.mockResolvedValueOnce({ kind: "saved", record: record(ready), created: true, replayed: false });
    const created = await PUT(put({ expectedVersion: null, data: ready }), ctx());
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ record: { version: 1 }, stage: "testing", replayed: false });
    expect(m.save).toHaveBeenCalledWith("lead-1", rep.id, ready, null);
    m.save.mockResolvedValueOnce({ kind: "saved", record: record(ready), created: false, replayed: true });
    expect(await (await PUT(put({ expectedVersion: null, data: ready }), ctx())).json()).toMatchObject({ replayed: true });
    m.save.mockResolvedValueOnce({ kind: "conflict", current: record(ready, 3) });
    const conflict = await PUT(put({ expectedVersion: 1, data: { ...ready, businessHours: "9-5" } }), ctx());
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).current.record.version).toBe(3);
    m.save.mockResolvedValueOnce({ kind: "unavailable" });
    expect((await PUT(put({ expectedVersion: 1, data: ready }), ctx())).status).toBe(503);
    m.get.mockResolvedValueOnce(null);
    expect(await (await GET(new Request("http://localhost"), ctx())).json()).toEqual({ record: null });
  });
});
