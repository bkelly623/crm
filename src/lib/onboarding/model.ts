import { z } from "zod";

// Shared by the API (authoritative validation) and the editor (labels, stage, readiness hints).
// Nothing here bills, calls, texts, or changes phone routing.

export const SERVICES = [
  { id: "mctb", label: "Missed-call text-back" },
  { id: "ai_voice", label: "AI voice" },
  { id: "webform", label: "Website form" },
  { id: "reviews", label: "Reviews" },
  { id: "custom", label: "Custom" },
] as const;
export const PHONE_TYPES = [
  { id: "landline", label: "Landline" }, { id: "voip", label: "VoIP / hosted PBX" },
  { id: "cellular", label: "Cellular" }, { id: "unknown", label: "Not sure yet" },
] as const;
export const ROUTE_PLANS = [
  { id: "existing_hosted_sms", label: "Keep existing number, host SMS on it" },
  { id: "forward_to_dedicated", label: "Keep existing number, forward unanswered calls to a dedicated number" },
  { id: "new_advertised", label: "New advertised number" },
  { id: "port_later", label: "Port the existing number later" },
] as const;
export const WEBSITE_ACCESS = [
  { id: "not_needed", label: "Not needed" }, { id: "requested", label: "Invitation requested" },
  { id: "invited", label: "Invitation sent by client" }, { id: "accepted", label: "Access accepted" },
  { id: "removed", label: "Access removed" },
] as const;
export const REGISTRATION = [
  { id: "not_started", label: "Not started" }, { id: "brand_submitted", label: "Brand submitted" },
  { id: "campaign_submitted", label: "Campaign submitted" }, { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" }, { id: "not_required", label: "Not required (no texting)" },
] as const;
export const GO_LIVE = [
  { id: "not_live", label: "Not live" }, { id: "live", label: "Live" }, { id: "paused", label: "Paused" },
] as const;
export const TESTS = [
  { id: "caller_id", label: "Forwarded test call from an outside phone shows the caller's own number, not the business number" },
  { id: "voicemail_order", label: "Unanswered call forwards before the carrier or desk voicemail answers" },
  { id: "missed_call_text", label: "A missed test call receives the approved text" },
  { id: "reply_routing", label: "A reply to that text reaches the inbox recipient" },
  { id: "opt_out", label: "Replying STOP stops further texts" },
  { id: "ai_answer", label: "AI voice answers a test call with approved information" },
  { id: "webform", label: "A test website form submission arrives" },
  { id: "reviews", label: "A test review request is delivered" },
] as const;
export const STAGES = [
  { id: "intake", label: "Intake" }, { id: "setup", label: "Setup" }, { id: "registration", label: "Registration" },
  { id: "testing", label: "Testing" }, { id: "live", label: "Live" }, { id: "trial_ended", label: "Trial ended" },
] as const;

type Ids<T extends readonly { id: string }[]> = T[number]["id"];
const ids = <T extends readonly { id: string }[]>(list: T) => list.map(x => x.id) as [Ids<T>, ...Ids<T>[]];
export type ServiceId = Ids<typeof SERVICES>;
export type TestId = Ids<typeof TESTS>;
export type Stage = Ids<typeof STAGES>;

// Free text must not carry credentials, card numbers or a full EIN.
function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
export function sensitiveReason(text: string) {
  for (const m of text.matchAll(/\d(?:[ -]?\d){12,18}/g)) if (luhn(m[0].replace(/\D/g, ""))) return "looks like a card number";
  if (/\b\d{2}-?\d{7}\b/.test(text)) return "looks like a full EIN";
  if (/\b(pass(word|code|phrase)?|pwd|pin)\s*[:=]/i.test(text)) return "looks like a password";
  return null;
}
const text = (max: number) => z.string().trim().max(max).transform(v => v || null).nullable()
  .refine(v => v === null || !sensitiveReason(v), { message: "Remove passwords, card numbers or full EIN. Record access status only." });
export function normalizeUsPhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(ten) ? `+1${ten}` : null;
}
const phone = z.string().trim().nullable().transform((v, ctx) => {
  if (!v) return null;
  const n = normalizeUsPhone(v);
  if (!n) { ctx.addIssue({ code: "custom", message: "Enter a 10-digit US phone number." }); return z.NEVER; }
  return n;
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Enter a valid date.").nullable();
const timezones = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);

export const onboardingSchema = z.object({
  legalName: text(200), publicName: text(200), postalAddress: text(300),
  timezone: z.string().trim().nullable().transform(v => v || null).refine(v => v === null || timezones.has(v), "Choose a time zone from the list."),
  website: z.string().trim().max(300).nullable().transform(v => v || null).refine(v => v === null || /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v), "Enter the full website address, starting with https://."),
  ownerName: text(120), ownerPhone: phone,
  ownerEmail: z.string().trim().max(254).nullable().transform(v => v || null).refine(v => v === null || z.string().email().safeParse(v).success, "Enter a valid email address."),
  existingPhone: phone, phoneProvider: text(120),
  phoneType: z.enum(ids(PHONE_TYPES)).nullable(), routePlan: z.enum(ids(ROUTE_PLANS)).nullable(),
  responseNumber: phone, voicemailSetup: text(1000), businessHours: text(1000), inboxRecipient: text(200),
  replyCopy: text(1000), replyCopyApproved: z.boolean(),
  services: z.array(z.enum(ids(SERVICES))).max(5).transform(v => SERVICES.map(s => s.id).filter(id => v.includes(id))),
  customService: text(500), websitePlatform: text(120),
  websiteAccess: z.enum(ids(WEBSITE_ACCESS)), registrationStatus: z.enum(ids(REGISTRATION)),
  registrationReference: z.string().trim().nullable().transform(v => v || null).refine(v => v === null || /^[A-Za-z0-9_-]{1,64}$/.test(v), "Use the provider's reference ID (letters, numbers, - or _).")
    .refine(v => v === null || !sensitiveReason(v), "That looks like an EIN. Record the provider's reference ID only."),
  setupMeetingAt: z.string().nullable().transform((v, ctx) => {
    if (!v) return null;
    const t = Date.parse(v);
    if (Number.isNaN(t)) { ctx.addIssue({ code: "custom", message: "Enter a valid date and time." }); return z.NEVER; }
    return new Date(t).toISOString();
  }),
  testsPassed: z.array(z.enum(ids(TESTS))).max(8).transform(v => TESTS.map(t => t.id).filter(id => v.includes(id))),
  goLiveStatus: z.enum(ids(GO_LIVE)), wentLiveOn: day, trialStart: day, trialEnd: day,
}).strict();
export type OnboardingData = z.output<typeof onboardingSchema>;
export type OnboardingRecord = OnboardingData & { leadId: string; version: number; updatedAt: string };

export const EMPTY: OnboardingData = {
  legalName: null, publicName: null, postalAddress: null, timezone: null, website: null, ownerName: null, ownerPhone: null,
  ownerEmail: null, existingPhone: null, phoneProvider: null, phoneType: null, routePlan: null, responseNumber: null,
  voicemailSetup: null, businessHours: null, inboxRecipient: null, replyCopy: null, replyCopyApproved: false, services: [],
  customService: null, websitePlatform: null, websiteAccess: "not_needed", registrationStatus: "not_started",
  registrationReference: null, setupMeetingAt: null, testsPassed: [], goLiveStatus: "not_live", wentLiveOn: null,
  trialStart: null, trialEnd: null,
};

// Tests that must pass before a record can be marked live, from what was actually selected.
export function requiredTests(d: Pick<OnboardingData, "services" | "routePlan">): TestId[] {
  const out = new Set<TestId>();
  const voice = d.services.includes("mctb") || d.services.includes("ai_voice");
  if (voice && (d.routePlan === "forward_to_dedicated" || d.routePlan === "existing_hosted_sms")) { out.add("caller_id"); out.add("voicemail_order"); }
  if (d.services.includes("mctb")) { out.add("missed_call_text"); out.add("reply_routing"); out.add("opt_out"); }
  if (d.services.includes("ai_voice")) out.add("ai_answer");
  if (d.services.includes("webform")) out.add("webform");
  if (d.services.includes("reviews")) out.add("reviews");
  return TESTS.map(t => t.id).filter(id => out.has(id));
}

export function intakeMissing(d: OnboardingData) {
  const missing: string[] = [];
  if (!d.legalName && !d.publicName) missing.push("business name");
  if (!d.timezone) missing.push("time zone");
  if (!d.ownerName) missing.push("owner name");
  if (!d.ownerPhone && !d.ownerEmail) missing.push("owner phone or email");
  if (!d.services.length) missing.push("services");
  if (!d.routePlan && d.services.some(s => s === "mctb" || s === "ai_voice")) missing.push("route plan");
  if (!d.existingPhone && d.routePlan !== "new_advertised" && d.services.some(s => s === "mctb" || s === "ai_voice")) missing.push("existing business phone");
  return missing;
}

const texting = (d: OnboardingData) => d.services.includes("mctb") || d.services.includes("reviews");

// Hard rules checked on save (422). Live means actually ready, not hoped-for.
export function blockingErrors(d: OnboardingData): string[] {
  const errors: string[] = [];
  if (d.services.includes("custom") && !d.customService) errors.push("Describe the custom service.");
  if (d.trialEnd && !d.trialStart) errors.push("Enter the trial start date before the end date.");
  if (d.trialStart && d.trialEnd && d.trialEnd < d.trialStart) errors.push("Trial end must be on or after trial start.");
  if (d.replyCopyApproved && !d.replyCopy) errors.push("Enter the reply copy before marking it approved.");
  if (d.goLiveStatus === "live") {
    if (!d.wentLiveOn) errors.push("Enter the date it went live.");
    const missing = intakeMissing(d);
    if (missing.length) errors.push(`Finish intake before going live: ${missing.join(", ")}.`);
    if (texting(d) && d.registrationStatus !== "approved") errors.push("Texting services need an approved registration before going live.");
    if (d.services.includes("mctb") && !d.replyCopyApproved) errors.push("The client must approve the reply copy before going live.");
    const untested = requiredTests(d).filter(t => !d.testsPassed.includes(t));
    if (untested.length) errors.push(`Pass every required test before going live (${untested.length} remaining).`);
  }
  return errors;
}

// Advisory notes shown with the record; they never block a save.
export function warnings(d: OnboardingData): string[] {
  const out: string[] = [];
  if (d.routePlan === "existing_hosted_sms" && d.phoneType === "cellular") out.push("Existing cellular numbers are generally not eligible for SMS hosting. Confirm with the provider or choose another route plan.");
  if (d.routePlan === "existing_hosted_sms" && d.services.includes("mctb")) out.push("Hosted SMS does not detect missed voice calls. Unanswered calls still need to be forwarded to a number that can detect them.");
  if (d.routePlan === "port_later") out.push("Do not promise a port date or zero downtime. The losing carrier controls timing.");
  if (d.goLiveStatus !== "live" && d.trialStart) out.push("The trial start is recorded but the service is not live. Recommended: start the 30 days at confirmed, usable go-live.");
  if (d.wentLiveOn && d.trialStart && d.trialStart < d.wentLiveOn) out.push("The trial starts before go-live. Recommended: start the 30 days at confirmed, usable go-live.");
  if (d.services.includes("webform") && d.services.includes("mctb")) out.push("A website inquiry form alone does not give consent to text every missed caller.");
  return out;
}

// Derived only from the saved record.
export function stageOf(d: OnboardingData, today: string): { stage: Stage; next: string[] } {
  if (d.trialEnd && d.trialEnd < today) return { stage: "trial_ended", next: [] };
  if (d.goLiveStatus === "live") return { stage: "live", next: d.trialStart ? [] : ["record the trial start if a trial applies"] };
  const missing = intakeMissing(d);
  if (missing.length) return { stage: "intake", next: missing };
  const registered = d.registrationStatus === "approved" || (d.registrationStatus === "not_required" && !texting(d));
  if (registered) {
    const untested = requiredTests(d).filter(t => !d.testsPassed.includes(t));
    return { stage: "testing", next: untested.length ? [`${untested.length} required test(s)`] : ["mark live with the go-live date"] };
  }
  const meetingHeld = d.setupMeetingAt !== null && d.setupMeetingAt <= new Date(`${today}T23:59:59Z`).toISOString();
  if (meetingHeld || d.registrationStatus !== "not_started") {
    return { stage: "registration", next: [d.registrationStatus === "rejected" ? "fix and resubmit the registration" : texting(d) ? "registration approval" : "set registration to approved or not required"] };
  }
  return { stage: "setup", next: [d.setupMeetingAt ? "hold the setup meeting" : "schedule the setup meeting"] };
}

export const todayUtc = () => new Date().toISOString().slice(0, 10);
export const labelOf = (list: readonly { id: string; label: string }[], id: string | null) => list.find(x => x.id === id)?.label ?? "—";
