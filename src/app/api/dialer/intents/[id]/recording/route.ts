import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { leadIdentifier } from "@/lib/leads/organizer-validation";
import { voiceProvider } from "@/lib/voice/provider";
import { recordingCommandsEnabled } from "@/lib/voice/recording-policy";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const intentId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Only these keys are accepted. Provider ids, legs and URLs never come from the browser.
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), leadId: leadIdentifier, consentAcknowledged: z.literal(true) }).strict(),
  z.object({ action: z.literal("stop"), leadId: leadIdentifier }).strict(),
]);

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return request.headers.get("sec-fetch-site") === "same-origin";
  try { return new URL(origin).host === host; } catch { return false; }
}

async function actor() {
  const profile = await getCurrentProfile();
  if (!profile) return { error: json({ error: "Unauthorized" }, 401) };
  if (!salesLeadScope(profile)) return { error: json({ error: "Forbidden" }, 403) };
  if (voiceProvider() !== "telnyx" || !recordingCommandsEnabled()) return { error: json({ error: "Recording is not available" }, 409) };
  return { profile };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await actor();
  if (auth.error) return auth.error;
  const { id } = await context.params;
  const leadId = leadIdentifier.safeParse(new URL(request.url).searchParams.get("leadId"));
  if (!intentId.test(id) || !leadId.success) return json({ error: "Invalid request" }, 400);
  try {
    const { readOwnedRecording } = await import("@/lib/telnyx/recordings");
    const recording = await readOwnedRecording(auth.profile, id, leadId.data);
    return recording ? json({ recording }, 200) : json({ error: "Not found" }, 404);
  } catch { return json({ error: "Recording state unavailable" }, 503); }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await actor();
  if (auth.error) return auth.error;
  if (!sameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  const parsed = command.safeParse(await request.json().catch(() => null));
  if (!intentId.test(id) || !parsed.success) return json({ error: "Invalid request" }, 400);
  try {
    const { startOwnedRecording, stopOwnedRecording } = await import("@/lib/telnyx/recordings");
    if (parsed.data.action === "stop") {
      const recording = await stopOwnedRecording(auth.profile, id, parsed.data.leadId);
      return recording ? json({ recording }, 200) : json({ error: "Not found" }, 404);
    }
    const started = await startOwnedRecording(auth.profile, id, parsed.data.leadId);
    if (!started.ok) return started.reason === "absent" ? json({ error: "Not found" }, 404) : json({ error: "Recording can start only while the recipient is connected on your live call." }, 409);
    return json({ recording: started.view }, 200);
  } catch { return json({ error: "Recording state unavailable" }, 503); }
}
