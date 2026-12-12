import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { leadHistoryPage, parseHistoryCursor } from "@/lib/leads/history-page";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = salesLeadScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  const url = new URL(request.url);
  const cursor = parseHistoryCursor(url.searchParams.get("beforeAt"), url.searchParams.get("beforeId"));
  if (cursor === "invalid") return json({ error: "Invalid cursor" }, 400);
  const lead = await prisma.lead.findFirst({ where: { ...scope, id }, select: { id: true } });
  if (!lead) return json({ error: "Not found" }, 404);
  try {
    return json(await leadHistoryPage(lead.id, cursor), 200);
  } catch { return json({ error: "Call history is unavailable." }, 503); }
}
