import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { enroll, listEnrollments } from "@/lib/sequences/store";
import { canonicalEmail } from "@/lib/sequences/templates";
import { deliveryReleased } from "@/lib/sequences/delivery";
import { enrollmentView, json, sameSite, unavailable } from "@/lib/sequences/view";

const create = z.object({ leadId: z.string().min(1).max(64), clientKey: z.string().uuid() }).strict();
const leadIdsParam = z.string().max(64 * 50 + 49).transform(value => value.split(",").filter(Boolean)).pipe(z.array(z.string().min(1).max(64)).max(50));
const leadSelect = { id: true, businessName: true, contactName: true } as const;

// Only enrollments for leads in the caller's current assignment scope are listed.
export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const raw = new URL(request.url).searchParams.get("leadIds");
  const leadIds = raw === null ? undefined : leadIdsParam.safeParse(raw);
  if (leadIds && !leadIds.success) return json({ error: "Invalid lead ids" }, 400);
  try {
    const rows = await listEnrollments(leadIds?.data);
    const leads = rows.length ? await prisma.lead.findMany({ where: { ...scope, id: { in: [...new Set(rows.map(r => r.leadId))] } }, select: leadSelect }) : [];
    const byId = new Map(leads.map(l => [l.id, l]));
    const senderConfigured = await deliveryReleased();
    return json({ enrollments: rows.flatMap(r => { const lead = byId.get(r.leadId); return lead ? [enrollmentView(r, lead, senderConfigured)] : []; }), senderConfigured }, 200);
  } catch { return unavailable(); }
}

// Enrolls the lead's saved email. The recipient never comes from the request body.
export async function POST(request: Request) {
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const parsed = create.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid enrollment" }, 400);
  const lead = await prisma.lead.findFirst({ where: { ...scope, id: parsed.data.leadId }, select: { ...leadSelect, email: true, sdrStatus: true, segment: true } });
  if (!lead) return json({ error: "Not found" }, 404);
  if (lead.sdrStatus === "dnc") return json({ error: "This lead is marked DNC." }, 409);
  if (lead.segment === "trashed") return json({ error: "This lead is trashed." }, 409);
  const recipient = canonicalEmail(lead.email);
  if (!recipient) return json({ error: "Save a valid email on this lead first." }, 422);
  try {
    const result = await enroll({ leadId: lead.id, recipient, actorId: profile.id, clientKey: parsed.data.clientKey });
    const senderConfigured = await deliveryReleased();
    if (result.kind === "created" || result.kind === "replayed") return json({ enrollment: enrollmentView(result.enrollment, lead, senderConfigured), senderConfigured }, result.kind === "created" ? 201 : 200);
    if (result.kind === "suppressed") return json({ error: result.reason === "bounce" ? "This address bounced and is suppressed." : result.reason === "opt_out" ? "This address opted out and is suppressed." : "This address is suppressed." }, 409);
    if (result.kind === "already_enrolled") return json({ error: "This email address is already in an active or paused sequence." }, 409);
    return json({ error: "Enrollment key already used" }, 409);
  } catch { return unavailable(); }
}
