import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { salesLeadScope } from "@/lib/leads/access";
import { organizerConstraints } from "@/lib/leads/selection";
import { buildLeadWhere } from "@/lib/leads/filters";
import { DIALABLE_SDR_STATUSES } from "@/lib/leads/constants";
import { scalarQuery } from "@/lib/leads/query";
import { leadIdentifier, organizerIdentifier } from "@/lib/leads/organizer-validation";
import { REVIEW_SESSION_LIMIT } from "@/lib/leads/review";
import { ListPassUnavailable, nextNamedLead, resumeNamedList } from "@/lib/dialer/list-pass";
const query = z.object({ listId: organizerIdentifier.optional(), tagId: organizerIdentifier.optional(), smartViewId: organizerIdentifier.optional(), exclude: z.array(leadIdentifier).max(REVIEW_SESSION_LIMIT), pass: z.literal("server").optional() }).strict();
const savedFilters = z.object({ segment: z.enum(["active", "won", "trashed", "all"]).optional(), sdrStatus: z.string().max(100).optional(), myLeadsOnly: z.boolean().optional(), setterId: leadIdentifier.optional(), search: z.string().max(300).optional() }).strict();
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });
export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return error("Unauthorized", 401);
  const scope = salesLeadScope(profile);
  if (!scope) return error("Forbidden", 403);
  const params = new URL(request.url).searchParams;
  const exclude = params.getAll("exclude"); params.delete("exclude");
  const scalars = scalarQuery(params);
  const parsed = query.safeParse(scalars && { ...scalars, exclude });
  if (!parsed.success) return error("Invalid queue filters", 400);
  try {
    const organizers = await organizerConstraints(profile, parsed.data);
    if (!organizers) return error("Selection not found", 404);
    if (parsed.data.pass === "server") {
      if (!parsed.data.listId) return error("Invalid queue filters", 400);
      try {
        const pass = await resumeNamedList(profile, parsed.data.listId);
        const queue = await nextNamedLead(profile, parsed.data.listId, pass.id);
        return NextResponse.json({ ...queue, pass: { id: pass.id, version: Number(pass.version) } });
      } catch (cause) {
        if (cause instanceof ListPassUnavailable) return error("List progress is not available until the list-pass schema is installed.", 503);
        return error("Could not load queue. Please retry.", 500);
      }
    }
    let filters: z.infer<typeof savedFilters> = {};
    if (parsed.data.smartViewId) {
      const view = await prisma.smartView.findFirst({ where: { id: parsed.data.smartViewId, userId: profile.id } });
      if (!view) return error("Selection not found", 404);
      const valid = savedFilters.safeParse(view.filters);
      if (!valid.success) return error("Invalid saved view", 400);
      filters = valid.data;
    }
    // Explicit filters intersect eligibility and authorization, never replace them.
    const { setterId, myLeadsOnly, sdrStatus, ...rest } = filters;
    const lead = await prisma.lead.findFirst({
      where: { AND: [scope, ...organizers, buildLeadWhere(rest, profile.id),
        ...(setterId ? [{ setterId }] : []), ...(myLeadsOnly ? [{ setterId: profile.id }] : []), ...(sdrStatus ? [{ sdrStatus }] : []),
        { segment: "active", sdrStatus: { in: [...DIALABLE_SDR_STATUSES] }, phone: { not: null } },
        { phone: { not: "" } }, { id: { notIn: [...new Set(exclude)] } },
        // Persisted recipient outcomes survive refresh/new sessions and span
        // lists/reps. Review/detail and callback tasks remain untouched.
        { calls: { none: { status: { in: ["failed", "busy", "no_answer", "canceled"] }, startedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } } },
      ] }, orderBy: { id: "asc" },
    });
    return NextResponse.json({ lead });
  } catch { return error("Could not load queue. Please retry.", 500); }
}
