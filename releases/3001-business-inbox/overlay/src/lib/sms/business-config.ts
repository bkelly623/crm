// Business line +16103003001 (Twilio). Server-only values: nothing here reaches the browser.
export const BUSINESS_NUMBER = "+16103003001";
export const BUSINESS_AUTOMATION_LABEL = "Automation off — manual only";
export const MAX_BODY_LENGTH = 1600;

export const e164 = /^\+[1-9][0-9]{7,14}$/;
const accountSid = /^AC[0-9a-fA-F]{32}$/;

export type BusinessSmsConfig = { accountSid: string; authToken: string; number: typeof BUSINESS_NUMBER };

// Credentials come only from these two env vars. The sender is the fixed constant above;
// there is no env, header, query or body input that can change it.
export function businessSmsConfig(env: NodeJS.ProcessEnv = process.env): BusinessSmsConfig | null {
  const sid = (env.BUSINESS_SMS_TWILIO_ACCOUNT_SID ?? "").trim();
  const token = env.BUSINESS_SMS_TWILIO_AUTH_TOKEN ?? "";
  if (!accountSid.test(sid) || token.trim().length < 16) return null;
  return { accountSid: sid, authToken: token.trim(), number: BUSINESS_NUMBER };
}

export type BusinessCapability = { enabled: boolean; reason?: string };
export function businessSendCapability(config: BusinessSmsConfig | null): BusinessCapability {
  return config ? { enabled: true } : { enabled: false, reason: "Sending is unavailable: business SMS provider credentials are not configured on the server." };
}

// Whole trimmed message equals a keyword (case-insensitive), the way carriers/Twilio match.
// The block list is deliberately wider than the minimum; the provider still enforces its own.
const OPT_OUT = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT"];
const OPT_IN = ["START", "YES", "UNSTOP"];
export function consentFromText(text: string): "opted_out" | "opted_in" | null {
  const word = text.trim().toUpperCase();
  if (OPT_OUT.includes(word)) return "opted_out";
  if (OPT_IN.includes(word)) return "opted_in";
  return null;
}

// Typed input from the "new message" field: digits only, assumed US when 10/11 digits.
export function normalizeRecipient(input: string): string | null {
  const raw = input.trim();
  if (!raw || /[^0-9+\-().\s]/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  const candidate = raw.startsWith("+") ? `+${digits}` : digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith("1") ? `+${digits}` : "";
  return e164.test(candidate) ? candidate : null;
}
