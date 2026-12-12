import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { sendTestEmail } from "@/lib/sequences/delivery";
import { json, strictSameOrigin, unavailable } from "@/lib/sequences/view";

const body = z.object({ clientKey: z.string().uuid(), step: z.number().int().min(0).max(9) }).strict();

// Admin only. Recipient is always the verified sender mailbox; it is not accepted from the request.
export async function POST(request: Request) {
  if (!strictSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (profile.role !== "admin") return json({ error: "Forbidden" }, 403);
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid request" }, 400);
  try {
    const result = await sendTestEmail({ actorId: profile.id, ...parsed.data });
    const status = result.status === "sent" ? 200 : result.status === "invalid_step" ? 400 : result.status === "too_soon" ? 429 : result.status === "not_ready" ? 409 : 502;
    return json(result, status);
  } catch { return unavailable(); }
}
