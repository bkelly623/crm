import { z } from "zod";

// Prewritten copy. Admins change it by publishing a new version; enrollments keep
// the version they started on. Copy is factual: no pricing, results or availability promises.
export const mergeFields = ["first_name", "business_name", "sender_name", "company_name", "postal_address", "website", "signature_phone", "sender_email", "demo_phone"] as const;
export type MergeField = (typeof mergeFields)[number];

export const stepSchema = z.object({
  // Business days after the previous step was sent (0 for the first step).
  delayBusinessDays: z.number().int().min(0).max(30),
  subject: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(5000),
}).strict();
export const stepsSchema = z.array(stepSchema).min(1).max(10);
export type SequenceStep = z.infer<typeof stepSchema>;

export const DEFAULT_SEQUENCE = { key: "requested-info", name: "Requested info: missed-call text-back and AI voice" } as const;

const footer = `
--
You're getting this because you asked for this information on a call with {{company_name}}. Reply "unsubscribe" and we won't email you again.
{{postal_address}}`;

export const DEFAULT_STEPS: SequenceStep[] = [
  {
    delayBusinessDays: 0,
    subject: "The info you asked for: missed-call text-back and AI voice",
    body: `Hi {{first_name}},

Thanks for taking my call. As promised, here's a short overview of the two tools we talked about for {{business_name}}.

Missed-call text-back: when a call to your business number goes unanswered, the caller automatically gets a text, so the conversation can continue by message instead of ending at voicemail.

AI voice: an AI receptionist answers calls, responds to common questions using information you provide and approve, and captures the caller's details for your team to follow up.

Both work with your existing business number and follow rules you set. If you have questions, just reply to this email.

{{sender_name}}
{{company_name}}
${footer}`,
  },
  {
    delayBusinessDays: 3,
    subject: "Re: missed-call text-back and AI voice",
    body: `Hi {{first_name}},

Following up on the overview I sent. A few questions people usually ask:

- What does the text-back message say? You choose the wording.
- What does the AI voice say to callers? It works from information you provide and review.
- Where do caller details go? To your team, so they can follow up.

If anything specific to {{business_name}} would help, reply and I'll answer it.

{{sender_name}}
{{company_name}}
${footer}`,
  },
  {
    delayBusinessDays: 5,
    subject: "Closing the loop",
    body: `Hi {{first_name}},

I don't want to crowd your inbox, so this is my last note about missed-call text-back and AI voice. If it becomes useful for {{business_name}} later, reply to this email and I'll pick it up from there.

{{sender_name}}
{{company_name}}
${footer}`,
  },
];

// Approved promotion copy (MCTB + AI voice, 30-day trial with card and automatic billing).
// Published only when an admin chooses it; earlier versions and enrollments keep their copy.
export const TRIAL_TERMS = "Both come with a 30-day free trial. There's no payment up front, but a card is required to start, and billing begins automatically when the trial ends unless you cancel before then. Missed-call text-back is $97/month after the trial. AI voice starts at $297/month; the actual price depends on your setup, and we confirm the exact price with you before you sign up.";

const signature = `{{sender_name}}
{{company_name}}
{{signature_phone}}
{{website}}
{{sender_email}}`;

const promotionFooter = `
--
You're getting this because you asked for this information on a call with {{company_name}}. Reply "unsubscribe" and we won't email you again.
{{postal_address}}`;

export const PROMOTION_STEPS: SequenceStep[] = [
  {
    delayBusinessDays: 0,
    subject: "The info you asked for: missed-call text-back and AI voice",
    body: `Hi {{first_name}},

Thanks for taking my call. Here's the overview I promised for {{business_name}}.

Missed-call text-back: when a call to your business number goes unanswered, the caller automatically gets a text, so the conversation can continue by message instead of ending at voicemail.

AI voice: an AI receptionist answers calls, responds to common questions using information you provide and approve, and captures the caller's details for your team to follow up.

${TRIAL_TERMS}
{{#demo_phone}}
Call {{demo_phone}} to try our AI voice demo.
{{/demo_phone}}
More details are at {{website}}. If you have questions, just reply to this email.

${signature}
${promotionFooter}`,
  },
  {
    delayBusinessDays: 3,
    subject: "Re: missed-call text-back and AI voice",
    body: `Hi {{first_name}},

Following up on the overview I sent. A few questions people usually ask:

- What does the text-back message say? You choose the wording.
- What does the AI voice say to callers? It works from information you provide and review.
- What does it cost? ${TRIAL_TERMS}

If anything specific to {{business_name}} would help, reply and I'll answer it.

${signature}
${promotionFooter}`,
  },
  {
    delayBusinessDays: 5,
    subject: "Closing the loop",
    body: `Hi {{first_name}},

I don't want to crowd your inbox, so this is my last note about missed-call text-back and AI voice for {{business_name}}.

As a reminder: ${TRIAL_TERMS}

If it becomes useful later, reply to this email or visit {{website}}.{{#demo_phone}} You can also call {{demo_phone}} to try our AI voice demo.{{/demo_phone}}

${signature}
${promotionFooter}`,
  },
];

// Fixed sender identity. Phone and postal address come from the admin-edited sender profile.
export const SENDER_NAME = "Brendan";
export const COMPANY_NAME = "247ROI";
export const WEBSITE = "https://www.get247roi.com";
// Listed on https://www.get247roi.com. Admins can override it in sender details.
export const DEFAULT_SIGNATURE_PHONE = "(610) 300-3001";
export const SAMPLE_LEAD = { first_name: "Alex", business_name: "Sample Plumbing Co" } as const;

export function normalizePhone(raw: string) {
  const digits = raw.replace(/[\s().-]/g, "").replace(/^\+?1(?=\d{10}$)/, "");
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return null;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export class MissingMergeField extends Error {
  constructor(public field: string) { super(`Missing merge field: ${field}`); }
}

// Renders with all-or-nothing merge values; a missing value never sends a broken email.
// Optional blocks {{#field}}...{{/field}} appear only when that field has a value (used for demo_phone).
export function renderStep(step: SequenceStep, values: Partial<Record<MergeField, string | null>>) {
  const blocks = (text: string) => text.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, name: string, inner: string) =>
    (mergeFields as readonly string[]).includes(name) && values[name as MergeField]?.trim() ? inner : "");
  const fill = (raw: string) => blocks(raw).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = (mergeFields as readonly string[]).includes(name) ? values[name as MergeField]?.trim() : undefined;
    if (!value) throw new MissingMergeField(name);
    return value;
  });
  return { subject: fill(step.subject), text: fill(step.body) };
}

export function firstName(contactName: string | null | undefined) {
  const first = contactName?.trim().split(/\s+/)[0];
  return first || "there";
}

export function canonicalEmail(raw: string | null | undefined) {
  const value = raw?.trim().toLowerCase() ?? "";
  return z.string().email().max(254).safeParse(value).success ? value : null;
}

// Calendar-agnostic business days in UTC (Mon–Fri). Holidays are not modeled.
export function addBusinessDays(from: Date, days: number) {
  const date = new Date(from.getTime());
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return date;
}
