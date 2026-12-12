import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { voiceProvider } from "@/lib/voice/provider";
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
function sameSite(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return json({ error: "Invalid intent" }, 400);
  await request.json().catch(() => null);
  if (voiceProvider() !== "telnyx" || process.env.TELNYX_SCHEMA_READY !== "true") return json({ error: "Hangup is not available" }, 409);
  try {
    const { hangupOwnedTelnyxIntent } = await import("@/lib/telnyx/call-lifecycle");
    const outcome = await hangupOwnedTelnyxIntent(profile.id, id);
    if (outcome === "absent") return json({ error: "Not found" }, 404);
    return json({ requested: outcome === "requested" }, 200);
  } catch { return json({ error: "Call state remains uncertain" }, 409); }
}
