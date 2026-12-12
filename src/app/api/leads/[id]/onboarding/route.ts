import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { json, strictSameOrigin } from "@/lib/sequences/view";
import { blockingErrors, onboardingSchema, stageOf, todayUtc, warnings, type OnboardingRecord } from "@/lib/onboarding/model";
import { dataOf, getOnboarding, saveOnboarding } from "@/lib/onboarding/store";

const unavailable = () => json({ error: "Onboarding records are not set up yet." }, 503);
const body = z.object({ expectedVersion: z.number().int().positive().nullable(), data: onboardingSchema }).strict();
const view = (record: OnboardingRecord) => { const d = dataOf(record); return { record, ...stageOf(d, todayUtc()), warnings: warnings(d) }; };

// Access follows the lead's current assignment, so a reassigned lead's record leaves the old owner's scope.
async function visibleLead(id: string): Promise<{ error: Response } | { profile: { id: string }; lead: { id: string } }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: json({ error: "Unauthorized" }, 401) };
  const scope = salesLeadScope(profile);
  if (!scope) return { error: json({ error: "Forbidden" }, 403) };
  const lead = await prisma.lead.findFirst({ where: { ...scope, id }, select: { id: true } });
  if (!lead) return { error: json({ error: "Not found" }, 404) };
  return { profile, lead };
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const visible = await visibleLead((await context.params).id);
  if ("error" in visible) return visible.error;
  const record = await getOnboarding(visible.lead.id);
  if (record === "unavailable") return unavailable();
  return json(record ? view(record) : { record: null }, 200);
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!strictSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const visible = await visibleLead((await context.params).id);
  if ("error" in visible) return visible.error;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] === "data" ? String(issue.path[1] ?? "") : String(issue.path[0] ?? "");
      if (issue.code === "unrecognized_keys") for (const k of issue.keys) fields[k] = "This field is not accepted.";
      else if (key && !fields[key]) fields[key] = issue.message;
    }
    return json({ error: "Some fields need attention.", fields }, 400);
  }
  const errors = blockingErrors(parsed.data.data);
  if (errors.length) return json({ error: "Not saved.", errors }, 422);
  const result = await saveOnboarding(visible.lead.id, visible.profile.id, parsed.data.data, parsed.data.expectedVersion);
  if (result.kind === "unavailable") return unavailable();
  if (result.kind === "conflict") return json({ error: "Someone else saved this record first.", current: result.current ? view(result.current) : null }, 409);
  return json({ ...view(result.record), replayed: result.replayed }, result.created ? 201 : 200);
}
