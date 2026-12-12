import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { salesLeadScope } from "@/lib/leads/access";
import { leadIdentifier } from "@/lib/leads/organizer-validation";
import { individualCallMessages, individualCallReason, type IndividualCallReason } from "@/lib/dialer/individual-lead";
import { chooseOwnedCaller } from "@/lib/dialer/caller-choice";
import { voiceProvider } from "@/lib/voice/provider";

const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

async function ownedNumbers() {
  try {
    const provider = voiceProvider();
    if (provider === "telnyx") {
      const { ownedTelnyxNumbers } = await import("@/lib/telnyx/numbers");
      return (await ownedTelnyxNumbers(0)).numbers;
    }
    if (provider !== "twilio") return [];
    const { ownedVoiceNumbers } = await import("@/lib/twilio/number-inventory");
    return (await ownedVoiceNumbers(0)).numbers;
  } catch {
    return [];
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!leadIdentifier.safeParse(id).success || new URL(request.url).search.length) return error("Invalid lead.", 400);
  const profile = await getCurrentProfile();
  if (!profile) return error("Unauthorized", 401);
  const scope = salesLeadScope(profile);
  if (!scope) return error("Forbidden", 403);
  try {
    const lead = await prisma.lead.findFirst({
      where: { AND: [scope, { id }] },
      select: { id: true, businessName: true, contactName: true, phone: true, sdrStatus: true, segment: true, industry: true, location: true, market: true, website: true },
    });
    if (!lead) return error("This lead is not available to you.", 404);
    let reason: IndividualCallReason | null = individualCallReason(lead);
    if (!reason) {
      if (voiceProvider() === "telnyx" && process.env.TELNYX_SCHEMA_READY === "true") {
        try {
          const { releaseRejectedTelnyxLeases, settleProvenTelnyxLeases } = await import("@/lib/telnyx/call-lifecycle");
          await releaseRejectedTelnyxLeases(profile.id);
          await settleProvenTelnyxLeases(profile.id, lead.id);
        } catch { /* a failed sweep leaves any lease in place and reported */ }
      }
      const lease = await prisma.callIntentLease.findFirst({ where: { OR: [{ userId: profile.id }, { leadId: lead.id }] }, select: { intentId: true } });
      if (lease) reason = "reserved";
    }
    const visible = { id: lead.id, businessName: lead.businessName, contactName: lead.contactName, phone: lead.phone, sdrStatus: lead.sdrStatus, industry: lead.industry, location: lead.location, website: lead.website };
    if (reason) return NextResponse.json({ lead: visible, reason, message: individualCallMessages[reason], numbers: [], caller: null });
    const numbers = await ownedNumbers();
    let priorSid: string | null = null;
    try {
      const rows = await prisma.$queryRaw<{ sid: string | null }[]>`
        SELECT COALESCE(telnyx_phone_number_id, caller_id_sid) AS sid
        FROM call_intents
        WHERE lead_id = ${lead.id} AND user_id = ${profile.id}::uuid
          AND (parent_call_sid IS NOT NULL OR telnyx_parent_call_control_id IS NOT NULL)
        ORDER BY created_at DESC
        LIMIT 1`;
      priorSid = rows[0]?.sid ?? null;
    } catch { priorSid = null; }
    const caller = chooseOwnedCaller(numbers, { priorSid, location: lead.location, market: lead.market });
    return NextResponse.json({
      lead: visible,
      reason: null,
      message: caller ? null : "No owned caller number is available.",
      numbers,
      caller,
    });
  } catch {
    return error("Could not load this lead. Please retry.", 500);
  }
}
