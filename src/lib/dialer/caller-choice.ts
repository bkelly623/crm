const npaToState: Record<string, string> = {
  "206": "WA", "253": "WA", "360": "WA", "425": "WA", "509": "WA", "564": "WA",
  "215": "PA", "223": "PA", "267": "PA", "272": "PA", "412": "PA", "445": "PA", "484": "PA", "570": "PA", "582": "PA", "610": "PA", "717": "PA", "724": "PA", "814": "PA", "878": "PA",
};

const stateNames: [string, string][] = [
  ["PA", "Pennsylvania"],
  ["WA", "Washington"],
];

export type OwnedCaller = { sid: string; phoneNumber: string };

export function inventoryRegion(phoneNumber: string) {
  const match = /^\+1([2-9][0-9]{2})[0-9]{7}$/.exec(phoneNumber);
  return match ? npaToState[match[1]] ?? null : null;
}

// Location text only. A lead phone number is not evidence of where the business is.
export function leadRegion(location: string | null | undefined, market: string | null | undefined = null) {
  const text = `${location ?? ""} ${market ?? ""}`;
  if (/\b(district of columbia|washington,?\s*d\.?c\.?)\b/i.test(text)) return "DC";
  for (const [code, name] of stateNames) {
    if (new RegExp(`\\b${name}\\b`, "i").test(text) || new RegExp(`\\b${code}\\b`).test(text)) return code;
  }
  return null;
}

export function chooseOwnedCaller(numbers: OwnedCaller[], input: { priorSid?: string | null; location?: string | null; market?: string | null }) {
  const ordered = [...numbers].filter(number => /^\+[1-9][0-9]{1,14}$/.test(number.phoneNumber) && number.sid.trim() === number.sid && number.sid.length > 0)
    .sort((a, b) => a.phoneNumber.localeCompare(b.phoneNumber) || a.sid.localeCompare(b.sid));
  if (!ordered.length) return null;
  const prior = input.priorSid ? ordered.find(number => number.sid === input.priorSid) : undefined;
  if (prior) return { ...prior, source: "prior" as const };
  const region = leadRegion(input.location, input.market);
  const local = region ? ordered.find(number => inventoryRegion(number.phoneNumber) === region) : undefined;
  if (local) return { ...local, source: "locality" as const };
  return { ...ordered[0], source: "default" as const };
}
