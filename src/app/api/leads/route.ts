import { listQuery, scalarQuery } from "@/lib/leads/query";
import { organizerConstraints } from "@/lib/leads/selection";
import { salesLeadScope } from "@/lib/leads/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { getCurrentProfile } from "@/lib/auth";
import { buildLeadWhere } from "@/lib/leads/filters";
import { leadAttempts } from "@/lib/leads/attempt-history";
import { answerColumnsPresent, callEvidence, intentEvidence } from "@/lib/leads/answer-evidence";
import { decodeLeadCursor, encodeLeadCursor } from "@/lib/leads/list-cursor";
import { prisma } from "@/lib/prisma";

const createLeadSchema = z.object({
  businessName: z.string().min(1),
  contactName: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  website: z.string().optional(),
  revenue: z.string().optional(),
  location: z.string().optional(),
  industry: z.string().optional(),
  market: z.string().optional(),
  type: z.string().optional(),
  source: z.enum(["native", "csv", "ghl", "manual"]).optional(),
});

export type HistoryStatus = "ready" | "truncated" | "unavailable";

async function attemptMap(leadIds: string[]) {
  if (!leadIds.length) return new Map<string, { attempts: ReturnType<typeof leadAttempts>; status: HistoryStatus }>();
  const calls = await prisma.call.findMany({
    where: { leadId: { in: leadIds } },
    orderBy: { startedAt: "desc" },
    select: { id: true, leadId: true, status: true, startedAt: true, twilioCallSid: true, recordingUrl: true, durationSeconds: true },
  });
  const hasEvidence = await answerColumnsPresent();
  let providerIds = new Map<string, { providerCallId: string | null; answeredAt: Date | null; endedAt: Date | null }>();
  if (calls.length) {
    const evidence = callEvidence(hasEvidence);
    const rows = await prisma.$queryRaw<{ id: string; provider_call_id: string | null; answered_at: Date | null; ended_at: Date | null }[]>`
      SELECT id, provider_call_id, ${evidence.answeredAt} AS answered_at, ${evidence.endedAt} AS ended_at FROM calls WHERE id IN (${Prisma.join(calls.map(call => call.id))})`;
    providerIds = new Map(rows.map(row => [row.id, { providerCallId: row.provider_call_id, answeredAt: row.answered_at, endedAt: row.ended_at }]));
  }
  const intentEv = intentEvidence(hasEvidence);
  const intents = await prisma.$queryRaw<{ id: string; lead_id: string; state: string; created_at: Date; parent_call_sid: string | null; child_call_sid: string | null; telnyx_parent_call_control_id: string | null; telnyx_child_call_control_id: string | null; finished_at: Date | null; child_status: string | null; answered_at: Date | null; ended_at: Date | null }[]>`
    SELECT id, lead_id, state, created_at, parent_call_sid, child_call_sid, telnyx_parent_call_control_id, telnyx_child_call_control_id, finished_at,
      ${intentEv.childStatus} AS child_status, ${intentEv.answeredAt} AS answered_at, ${intentEv.endedAt} AS ended_at
    FROM call_intents
    WHERE lead_id IN (${Prisma.join(leadIds)})
    ORDER BY created_at DESC`;
  const byLead = new Map(leadIds.map(id => [id, { calls: [] as NonNullable<Parameters<typeof leadAttempts>[0]["calls"]>, callIntents: [] as NonNullable<Parameters<typeof leadAttempts>[0]["callIntents"]> }]));
  for (const call of calls) {
    byLead.get(call.leadId)?.calls.push({
      id: call.id, status: call.status, startedAt: call.startedAt,
      twilioCallSid: call.twilioCallSid, providerCallId: providerIds.get(call.id)?.providerCallId ?? null, recordingUrl: call.recordingUrl,
      durationSeconds: call.durationSeconds, providerAnsweredAt: providerIds.get(call.id)?.answeredAt ?? null, providerEndedAt: providerIds.get(call.id)?.endedAt ?? null,
    });
  }
  for (const intent of intents) {
    byLead.get(intent.lead_id)?.callIntents.push({
      id: intent.id, state: intent.state, createdAt: intent.created_at,
      parentCallSid: intent.parent_call_sid, childCallSid: intent.child_call_sid,
      telnyxParentCallControlId: intent.telnyx_parent_call_control_id,
      telnyxChildCallControlId: intent.telnyx_child_call_control_id, finishedAt: intent.finished_at,
      childStatus: intent.child_status, telnyxChildAnsweredAt: intent.answered_at, telnyxChildEndedAt: intent.ended_at,
    });
  }
  const ready = new Map(leadIds.map(id => {
    const attempts = leadAttempts(byLead.get(id) ?? {});
    return [id, { attempts: attempts.slice(0, 3), status: (attempts.length > 3 ? "truncated" : "ready") as HistoryStatus }] as const;
  }));
  return ready;
}

export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = salesLeadScope(profile);
  if (!scope) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = listQuery.safeParse(scalarQuery(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Invalid lead filters" }, { status: 400 });
  try {
    const { segment, q, myLeads, after, industry, sort, sdrStatus } = parsed.data;
    const organizers = await organizerConstraints(profile, parsed.data);
    if (!organizers) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
    const direction = sort === "name_desc" ? "desc" : "asc";
    const filters = [scope, ...organizers, buildLeadWhere({ segment, search: q, myLeadsOnly: myLeads === "true", industry, sdrStatus }, profile.id)];
    if (after) {
      const decoded = decodeLeadCursor(after);
      const cursor = decoded ?? await prisma.lead.findFirst({ where: { AND: [scope, { id: after }] }, select: { id: true, businessName: true } });
      if (!cursor) return NextResponse.json({ leads: [], nextCursor: null });
      filters.push({
        OR: direction === "asc"
          ? [{ businessName: { gt: cursor.businessName } }, { AND: [{ businessName: cursor.businessName }, { id: { gt: cursor.id } }] }]
          : [{ businessName: { lt: cursor.businessName } }, { AND: [{ businessName: cursor.businessName }, { id: { gt: cursor.id } }] }],
      });
    }
    const rows = await prisma.lead.findMany({
      where: { AND: filters },
      orderBy: [{ businessName: direction }, { id: "asc" }],
      take: 51,
      select: {
        id: true, businessName: true, contactName: true, phone: true, sdrStatus: true, source: true, industry: true,
        tags: { select: { tag: { select: { id: true, name: true } } } },
      },
    });
    const page = rows.slice(0, 50);
    let attempts: Awaited<ReturnType<typeof attemptMap>>;
    try { attempts = await attemptMap(page.map(row => row.id)); }
    catch { attempts = new Map(page.map(row => [row.id, { attempts: [], status: "unavailable" as HistoryStatus }])); }
    return NextResponse.json({
      leads: page.map(row => ({
        id: row.id, businessName: row.businessName, contactName: row.contactName, phone: row.phone,
        sdrStatus: row.sdrStatus, source: row.source, industry: row.industry,
        tags: Array.isArray(row.tags) ? row.tags.flatMap((entry: { tag?: { id: string; name: string } }) => entry?.tag?.id ? [entry.tag] : []) : [],
        attempts: attempts.get(row.id)?.attempts ?? [],
        historyStatus: attempts.get(row.id)?.status ?? "unavailable",
      })),
      nextCursor: rows.length > 50 ? encodeLeadCursor(page[page.length - 1].businessName, page[page.length - 1].id) : null,
    });
  } catch { return NextResponse.json({ error: "Could not load leads. Please retry." }, { status: 500 }); }
}

export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!salesLeadScope(profile)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = createLeadSchema.parse(await request.json());

  const lead = await prisma.lead.create({
    data: {
      businessName: body.businessName,
      contactName: body.contactName,
      phone: body.phone,
      email: body.email || null,
      website: body.website,
      revenue: body.revenue,
      location: body.location,
      industry: body.industry,
      market: body.market,
      type: body.type,
      source: body.source ?? "manual",
      setterId: profile.id,
    },
  });

  return NextResponse.json({ lead }, { status: 201 });
}
