import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { getEnrollment, transition } from "@/lib/sequences/store";
import { deliveryReleased } from "@/lib/sequences/delivery";
import { enrollmentView, json, sameSite, unavailable } from "@/lib/sequences/view";

const body = z.object({ action: z.enum(["pause", "resume", "remove", "activate"]) }).strict();
const uuid = z.string().uuid();

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!uuid.safeParse(id).success || !parsed.success) return json({ error: "Invalid request" }, 400);
  try {
    const current = await getEnrollment(id);
    const lead = current ? await prisma.lead.findFirst({ where: { ...scope, id: current.leadId }, select: { id: true, businessName: true, contactName: true } }) : null;
    if (!current || !lead) return json({ error: "Not found" }, 404);
    if (parsed.data.action === "activate" && profile.role !== "admin") return json({ error: "Only an admin can activate delivery." }, 403);
    const result = await transition(id, parsed.data.action, profile.id);
    if (result === "invalid") return json({ error: `Cannot ${parsed.data.action} a ${current.state} enrollment.` }, 409);
    if (result === "suppressed") return json({ error: "This address is suppressed and cannot resume." }, 409);
    if (result === "already_enrolled") return json({ error: "This email address is already in another live sequence." }, 409);
    return json({ enrollment: enrollmentView(result, lead, await deliveryReleased()) }, 200);
  } catch { return unavailable(); }
}
