import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { saveSenderProfile, senderProfile, setRelease } from "@/lib/sequences/delivery";
import { normalizePhone } from "@/lib/sequences/templates";
import { json, strictSameOrigin, unavailable } from "@/lib/sequences/view";

const save = z.object({ action: z.literal("save"), signaturePhone: z.string().max(40), demoPhone: z.string().max(40), postalAddress: z.string().max(200) }).strict();
const release = z.object({ action: z.enum(["release", "hold"]) }).strict();

// Admin only. Phones are validated and normalized. Blank signature phone = the website number; blank demo phone = no demo line.
export async function POST(request: Request) {
  if (!strictSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (profile.role !== "admin") return json({ error: "Forbidden" }, 403);
  const raw = await request.json().catch(() => null);
  const saving = save.safeParse(raw);
  const releasing = release.safeParse(raw);
  if (!saving.success && !releasing.success) return json({ error: "Invalid request" }, 400);
  try {
    if (saving.success) {
      const phoneInput = saving.data.signaturePhone.trim();
      const phone = phoneInput ? normalizePhone(phoneInput) : null;
      if (phoneInput && !phone) return json({ error: "Enter a 10-digit US phone number." }, 400);
      const demoInput = saving.data.demoPhone.trim();
      const demo = demoInput ? normalizePhone(demoInput) : null;
      if (demoInput && !demo) return json({ error: "Enter a 10-digit US demo phone number, or leave it blank." }, 400);
      const address = saving.data.postalAddress.trim().replace(/\s+/g, " ");
      if (address && (address.length < 10 || address.length > 200)) return json({ error: "Enter the full postal address." }, 400);
      await saveSenderProfile({ signaturePhone: phone, demoPhone: demo, postalAddress: address || null }, profile.id);
      return json({ profile: await senderProfile() }, 200);
    }
    const result = await setRelease(releasing.data!.action === "release", profile.id);
    if (result === "profile_incomplete") return json({ error: "Add the postal address first." }, 409);
    if (result === "not_connected") return json({ error: "The Zoho mailbox is not connected and verified." }, 409);
    if (typeof result === "object") return json({ error: result.mailbox === "folder_scope_missing"
      ? "Automatic delivery needs mailbox folder access so replies and bounces are seen. Reconnect Zoho Mail to grant it."
      : result.mailbox === "needs_review" ? "Review the flagged mailbox messages first."
      : `The mailbox check did not complete (${result.mailbox.replace(/_/g, " ")}). Delivery stays on hold.` }, 409);
    return json({ profile: await senderProfile() }, 200);
  } catch { return unavailable(); }
}
