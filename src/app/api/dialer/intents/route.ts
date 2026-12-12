import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { issueCallIntent } from "@/lib/twilio/call-intents";
import { readVoiceIntentStatus } from "@/lib/voice/intent-status";
import { voiceProvider } from "@/lib/voice/provider";
import { organizerIdentifier } from "@/lib/leads/organizer-validation";
const leadId = z.string().min(1).max(200).refine(v => v === v.trim());
const passFields = { listId: organizerIdentifier.optional(), passId: z.string().uuid().optional(), passVersion: z.number().int().positive().optional() };
const passTogether = (value: { listId?: string; passId?: string; passVersion?: number }) => [value.listId, value.passId, value.passVersion].every(item => item === undefined) || [value.listId, value.passId, value.passVersion].every(item => item !== undefined);
const twilioInput = z.object({ leadId, callerIdSid: z.string().regex(/^PN[0-9a-fA-F]{32}$/), ...passFields }).strict().refine(passTogether);
const telnyxInput = z.object({ leadId, callerIdSid: z.string().regex(/^[0-9]{8,32}$/), ...passFields }).strict().refine(passTogether);
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
function telnyxFailure(error: unknown): error is { code: string } {
  return error instanceof Error && error.name === "TelnyxFlowError" && "code" in error && typeof error.code === "string";
}
// These codes are thrown before the intent insert commits. A generic 409 is not this signal.
const notIssuedReason = new Set(["forbidden", "invalid_caller", "unavailable", "disabled", "misconfigured", "schema_inactive", "parking_required"]);
export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  try { return json({ intent: await readVoiceIntentStatus(profile.id) }, 200); }
  catch { return json({ error: "Call state unavailable" }, 503); }
}
export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  const provider = voiceProvider();
  if (provider === "invalid") return json({ error: "Voice provider misconfigured" }, 503);
  const body = await request.json().catch(() => null);
  if (provider === "telnyx") {
    const parsed = telnyxInput.safeParse(body);
    if (!parsed.success) return json({ error: "Invalid intent request" }, 400);
    try {
      const { issueTelnyxCallIntent } = await import("@/lib/telnyx/call-intents");
      const intent = await issueTelnyxCallIntent(profile.id, parsed.data);
      return json({ intent, callingAvailable: true, recording: "do-not-record" }, 201);
    } catch (error) {
      if (telnyxFailure(error) && error.code === "reserved") {
        try {
          const intent = await readVoiceIntentStatus(profile.id);
          if (intent) return json({ issued: false, reason: "reserved", intent }, 409);
        } catch { /* reading the lease failed; do not claim the reservation was absent */ }
        return json({ error: "Call reservation unavailable" }, 503);
      }
      if (telnyxFailure(error) && notIssuedReason.has(error.code)) {
        return json({ issued: false, reason: error.code }, 409);
      }
      return json({ error: "Call reservation unavailable" }, 503);
    }
  }
  if (process.env.TWILIO_CALLING_ENABLED !== "true") return json({ error: "Outbound calling disabled" }, 503);
  const parsed = twilioInput.safeParse(body);
  if (!parsed.success) return json({ error: "Invalid intent request" }, 400);
  try {
    const intent = await issueCallIntent(profile.id, parsed.data);
    return json({ intent, callingAvailable: true, recording: "do-not-record" }, 201);
  } catch {
    // Includes conflict, revoked access, eligibility/config/provider/DB failures.
    // Never leak lead existence, provider diagnostics or credentials.
    return json({ error: "Call reservation unavailable" }, 409);
  }
}
