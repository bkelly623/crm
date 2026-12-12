import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Durable retain-or-delete retries. Not scheduled until the parent adds the
// Vercel cron entry and CRON_SECRET; webhooks settle most rows immediately.
export async function GET(request: Request) {
  if (!authorized(request)) return json({ error: "Unauthorized" }, 401);
  if (!recordingSchemaReady()) return json({ error: "Recording schema inactive" }, 409);
  try {
    const { sweepRecordings } = await import("@/lib/telnyx/recordings");
    return json(await sweepRecordings(), 200);
  } catch { return json({ error: "Sweep unavailable" }, 503); }
}
