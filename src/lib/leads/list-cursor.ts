const SEP = "\u001f";

/** Stable keyset cursor for businessName + id pagination. */
export function encodeLeadCursor(businessName: string, id: string) {
  return `${encodeURIComponent(businessName)}${SEP}${id}`;
}

export function decodeLeadCursor(after: string): { businessName: string; id: string } | null {
  const idx = after.indexOf(SEP);
  if (idx <= 0) return null;
  try {
    const businessName = decodeURIComponent(after.slice(0, idx));
    const id = after.slice(idx + SEP.length);
    if (!businessName || !id) return null;
    return { businessName, id };
  } catch {
    return null;
  }
}
