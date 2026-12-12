export function canonicalPhone(phone: string | null | undefined) {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (!/^[1-9][0-9]{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}

export function classifyQueue(nextLead: unknown, unvisited: number, unvisitedEligible: number) {
  if (nextLead) return { exhausted: false, heldBack: false } as const;
  if (unvisited <= 0) return { exhausted: true, heldBack: false } as const;
  if (unvisitedEligible <= 0) return { exhausted: false, heldBack: true } as const;
  return { exhausted: false, heldBack: false } as const;
}

export function restartDecision(input: { confirm: boolean; lease: boolean; exhausted: boolean; expectedPassId: string; expectedVersion: number; openPassId: string | null; openVersion: number | null; closed: boolean; successorVersion: number | null }) {
  if (!input.confirm) return "confirm" as const;
  if (input.lease) return "lease" as const;
  if (input.closed && input.successorVersion === input.expectedVersion + 1) return "already" as const;
  if (!input.exhausted) return "not-exhausted" as const;
  if (!input.openPassId || input.openPassId !== input.expectedPassId || input.openVersion !== input.expectedVersion) return "conflict" as const;
  return "ok" as const;
}
