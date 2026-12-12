import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { readVoiceIntentStatus } from "@/lib/voice/intent-status";
import { reconcileCallIntent } from "@/lib/twilio/call-lifecycle";
import { voiceProvider } from "@/lib/voice/provider";
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return json({ error: "Invalid intent" }, 400);
  if (voiceProvider() === "invalid") return json({ error: "Voice provider misconfigured" }, 503);
  try {
    if (voiceProvider() === "telnyx" && process.env.TELNYX_SCHEMA_READY === "true") {
      const { reconcileTelnyxCallIntent } = await import("@/lib/telnyx/call-lifecycle");
      const outcome = await reconcileTelnyxCallIntent(profile.id, id);
      if (outcome !== "absent") return json({ intent: await readVoiceIntentStatus(profile.id, id) }, 200);
    }
    if (!await readVoiceIntentStatus(profile.id, id)) return json({ error: "Not found" }, 404);
    await reconcileCallIntent(profile.id, id);
    return json({ intent: await readVoiceIntentStatus(profile.id, id) }, 200);
  } catch { return json({ error: "Call state remains uncertain" }, 409); }
}
