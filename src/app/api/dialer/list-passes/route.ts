import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { organizerConstraints } from "@/lib/leads/selection";
import { organizerIdentifier, leadIdentifier } from "@/lib/leads/organizer-validation";
import { ListPassUnavailable, restartNamedList, skipNamedLead } from "@/lib/dialer/list-pass";

const body = z.object({
  action: z.enum(["skip", "restart"]),
  listId: organizerIdentifier,
  passId: z.string().uuid(),
  version: z.number().int().positive(),
  leadId: leadIdentifier.optional(),
  confirm: z.boolean().optional(),
}).strict();

export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!salesLeadScope(profile)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid list pass request" }, { status: 400 });
  if (!await organizerConstraints(profile, { listId: parsed.data.listId })) return NextResponse.json({ error: "Selection not found" }, { status: 404 });
  try {
    if (parsed.data.action === "skip") {
      if (!parsed.data.leadId) return NextResponse.json({ error: "Invalid list pass request" }, { status: 400 });
      return NextResponse.json(await skipNamedLead(profile, { listId: parsed.data.listId, passId: parsed.data.passId, version: parsed.data.version, leadId: parsed.data.leadId }));
    }
    return NextResponse.json(await restartNamedList(profile, { listId: parsed.data.listId, passId: parsed.data.passId, version: parsed.data.version, confirm: parsed.data.confirm === true }));
  } catch (error) {
    if (error instanceof ListPassUnavailable) return NextResponse.json({ error: "List progress is not available until the list-pass schema is installed." }, { status: 503 });
    if (error instanceof Error && error.name === "ListPassRejected") return NextResponse.json({ error: error.message === "conflict" ? "The list pass changed. Reload before continuing." : "That lead is not on this list." }, { status: 409 });
    const reason = error instanceof Error ? error.message : "";
    if (reason === "confirm") return NextResponse.json({ error: "Restart list requires confirmation." }, { status: 409 });
    if (reason === "lease") return NextResponse.json({ error: "Finish the current call before restarting the list." }, { status: 409 });
    if (reason === "not-exhausted") return NextResponse.json({ error: "This list still has numbers that were not visited. Restart is not available." }, { status: 409 });
    if (reason === "conflict") return NextResponse.json({ error: "The list pass changed. Reload before restarting." }, { status: 409 });
    return NextResponse.json({ error: "Could not update list progress. Please retry." }, { status: 500 });
  }
}
