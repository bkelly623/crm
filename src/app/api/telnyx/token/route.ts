import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { voiceProvider } from "@/lib/voice/provider";
import { loadTelnyxConfig, TelnyxFlowError, telnyxMisconfiguredNames } from "@/lib/telnyx/config";
import { telnyxFetch } from "@/lib/telnyx/http";
import { prisma } from "@/lib/prisma";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  if (voiceProvider() !== "telnyx") return json({ error: "Telnyx calling unavailable", reason: "disabled" }, 503);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  try {
    const config = loadTelnyxConfig();
    const busy = await prisma.$queryRaw<{ userId: string }[]>`
      SELECT l.user_id AS "userId" FROM call_intent_leases l
      JOIN call_intents i ON i.id = l.intent_id
      WHERE i.provider = 'telnyx' AND l.user_id <> ${profile.id}::uuid
      LIMIT 1`;
    if (busy.length) return json({ error: "Shared telephony credential is in use" }, 409);
    const response = await telnyxFetch(`/telephony_credentials/${encodeURIComponent(config.credentialId)}/token`, { method: "POST" });
    if (!response.ok) return json({ error: "Telnyx calling unavailable", reason: "unavailable" }, 503);
    const text = (await response.text()).trim();
    const token = text.startsWith("{") ? (JSON.parse(text).data ?? JSON.parse(text).token) : text;
    if (typeof token !== "string" || token.split(".").length !== 3) return json({ error: "Telnyx calling unavailable", reason: "unavailable" }, 503);
    return json({ token, identity: profile.id, provider: "telnyx", parkDestination: config.parkSipUri }, 200);
  } catch (error) {
    const reason = error instanceof TelnyxFlowError ? error.code : "misconfigured";
    return json({ error: "Telnyx calling unavailable", reason, missing: telnyxMisconfiguredNames() }, 503);
  }
}
