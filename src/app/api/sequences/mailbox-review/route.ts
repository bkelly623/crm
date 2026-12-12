import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { json, strictSameOrigin, unavailable } from "@/lib/sequences/view";

const body = z.object({ providerMessageId: z.string().regex(/^[0-9]{1,30}$/) }).strict();

// Admin marks an unattributed mailbox event (for example a bounce naming no enrolled address) as reviewed.
export async function POST(request: Request) {
  if (!strictSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (profile.role !== "admin") return json({ error: "Forbidden" }, 403);
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid request" }, 400);
  try {
    const n = await prisma.$executeRaw`UPDATE email_mailbox_events SET reviewed_at = now(), reviewed_by = ${profile.id}::uuid
      WHERE provider_message_id = ${parsed.data.providerMessageId} AND kind = 'needs_review' AND reviewed_at IS NULL`;
    return n ? json({ reviewed: true }, 200) : json({ error: "Not found" }, 404);
  } catch { return unavailable(); }
}
