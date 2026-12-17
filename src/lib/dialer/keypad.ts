import { z } from "zod";

// US numbers only: 10 digits, or 11 starting with 1. Returns E.164 or null.
export function keypadE164(raw: string) {
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(ten) ? `+1${ten}` : null;
}

// Display formatting while typing: (610) 300-3001.
export function formatKeypad(raw: string) {
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  d = d.slice(0, 10);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

const optionalText = z.string().trim().max(200).optional().transform(v => v || undefined);

export const keypadInput = z.object({
  phone: z.string().max(40).transform((v, ctx) => {
    const n = keypadE164(v);
    if (!n) { ctx.addIssue({ code: "custom", message: "Enter a 10-digit US phone number." }); return z.NEVER; }
    return n;
  }),
  contactName: optionalText,
  businessName: optionalText,
}).strict();

export const KEYPAD_SOURCE = "keypad";

export function keypadLeadName(input: { contactName?: string; businessName?: string }, e164: string) {
  return input.businessName ?? input.contactName ?? `Keypad call ${formatKeypad(e164)}`;
}
