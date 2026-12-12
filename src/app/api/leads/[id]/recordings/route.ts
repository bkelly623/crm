import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  if (!recordingSchemaReady()) return json({ leadId: id, recordings: [] }, 200);
  try {
    const { listLeadRecordings } = await import("@/lib/telnyx/recordings");
    const recordings = await listLeadRecordings(profile, id);
    return recordings ? json({ leadId: id, recordings }, 200) : json({ error: "Not found" }, 404);
  } catch { return json({ error: "Recordings are unavailable." }, 503); }
}
