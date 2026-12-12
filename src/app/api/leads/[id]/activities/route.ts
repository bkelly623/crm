import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { listLeadActivities, markEmailSentManually } from "@/lib/leads/activities";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const create = z.object({ kind: z.literal("email_sent_manual"), clientKey: z.string().uuid() }).strict();
const unavailable = () => json({ error: "Manual email marking is not available yet." }, 503);
function sameSite(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
// Visibility is the current assignment scope, so a reassigned lead is no longer
// readable or markable by its previous owner.
async function visibleLead(id: string): Promise<{ error: NextResponse } | { profile: { id: string }; lead: { id: string } }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: json({ error: "Unauthorized" }, 401) };
  const scope = salesLeadScope(profile);
  if (!scope) return { error: json({ error: "Forbidden" }, 403) };
  const lead = await prisma.lead.findFirst({ where: { ...scope, id }, select: { id: true } });
  if (!lead) return { error: json({ error: "Not found" }, 404) };
  return { profile, lead };
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const visible = await visibleLead(id);
  if ("error" in visible) return visible.error;
  const activities = await listLeadActivities(visible.lead.id, visible.profile.id);
  if (!activities) return unavailable();
  return json({ activities }, 200);
}

// Records a person's statement that they emailed this lead elsewhere. Sends nothing
// and never touches calls, call intents, sdr status or notes. The actor is always
// the signed-in profile.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  const visible = await visibleLead(id);
  if ("error" in visible) return visible.error;
  const parsed = create.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid activity" }, 400);
  const result = await markEmailSentManually(visible.lead.id, visible.profile.id, parsed.data.clientKey);
  if (result === null) return unavailable();
  if (result === "conflict") return json({ error: "Activity key already used" }, 409);
  return json({ activity: result.activity }, result.created ? 201 : 200);
}
