import { DIALABLE_SDR_STATUSES } from "@/lib/leads/constants";

const eligible = new Set<string>(DIALABLE_SDR_STATUSES);

export const individualCallMessages = {
  dnc: "This lead is marked DNC. It cannot be called.",
  status: "This lead's status does not allow a call. Eligible statuses are No Contact, Follow-Up Needed, Callback Scheduled, and Voicemail.",
  inactive: "This lead is not in the active segment, so it cannot be called.",
  phone: "This phone cannot be called. It must start with + and the country code, for example +1, with only spaces or dashes besides the digits.",
  reserved: "A call is already in progress for you or this lead. Finish it before starting another.",
} as const;

export type IndividualCallReason = keyof typeof individualCallMessages;

export function dialablePhone(phone: string | null) {
  if (!phone || !/^\+[0-9 ()-]+$/.test(phone)) return null;
  const normalized = phone.replace(/[ ()-]/g, "");
  return /^\+[1-9][0-9]{7,14}$/.test(normalized) ? normalized : null;
}

export function individualCallReason(lead: { segment: string; sdrStatus: string; phone: string | null }): IndividualCallReason | null {
  if (lead.segment !== "active") return "inactive";
  if (lead.sdrStatus === "dnc") return "dnc";
  if (!eligible.has(lead.sdrStatus)) return "status";
  if (!dialablePhone(lead.phone)) return "phone";
  return null;
}
