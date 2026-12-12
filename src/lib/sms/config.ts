const e164 = /^\+[1-9][0-9]{7,14}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const keyword = /^[A-Z]{1,20}$/;

// Common CTIA keywords. Overridable, matched only when the whole trimmed message equals one.
const DEFAULT_OPT_OUT = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];
const DEFAULT_OPT_IN = ["START", "UNSTOP"];

export type SmsInboxConfig = { messagingProfileId: string; numbers: string[]; optOut: string[]; optIn: string[] };

function keywords(raw: string | undefined, fallback: string[]) {
  if (raw === undefined) return fallback;
  const list = [...new Set(raw.split(",").map(value => value.trim()).filter(Boolean))];
  return list.length && list.every(value => keyword.test(value)) ? list : null;
}

// Receiving is off unless explicitly enabled with the messaging profile and the owned
// numbers assigned to it. Numbers come only from server config, never from a client.
export function smsInboxConfig(env: NodeJS.ProcessEnv = process.env): SmsInboxConfig | null {
  if (env.TELNYX_SMS_INBOX_ENABLED !== "true") return null;
  const messagingProfileId = env.TELNYX_MESSAGING_PROFILE_ID ?? "";
  const numbers = [...new Set((env.TELNYX_SMS_NUMBERS ?? "").split(",").map(value => value.trim()).filter(Boolean))];
  const optOut = keywords(env.TELNYX_SMS_OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT);
  const optIn = keywords(env.TELNYX_SMS_OPT_IN_KEYWORDS, DEFAULT_OPT_IN);
  if (!uuid.test(messagingProfileId) || !numbers.length || numbers.some(n => !e164.test(n)) || !optOut || !optIn || optOut.some(k => optIn.includes(k))) return null;
  return { messagingProfileId, numbers, optOut, optIn };
}

export function consentKeyword(text: string, config: Pick<SmsInboxConfig, "optOut" | "optIn">): { state: "opted_out" | "opted_in"; keyword: string } | null {
  const word = text.trim().toUpperCase();
  if (config.optOut.includes(word)) return { state: "opted_out", keyword: word };
  if (config.optIn.includes(word)) return { state: "opted_in", keyword: word };
  return null;
}

// Replies stay blocked until outbound messaging, number registration and STOP handling
// are verified by the parent. Nothing in this build sends a text.
export function smsReplyCapability(): { enabled: false; reason: string } {
  return { enabled: false, reason: "Replies are not enabled yet: outbound messaging and number registration have not been verified." };
}
