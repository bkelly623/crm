import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

const noStore = { "Cache-Control": "private, no-store" };
const deny = (status: number) => NextResponse.json({ error: status === 404 ? "Not found" : "Forbidden" }, { status, headers: noStore });
const unavailable = () => NextResponse.json({ error: "Recording unavailable" }, { status: 502, headers: noStore });
// Each response stays below the 4.5 MB function body limit; the audio element
// requests the remaining ranges itself.
const MAX_CHUNK = 4_000_000;
const UPSTREAM_TIMEOUT_MS = 20_000;

// Only a single "bytes=start-[end]" range; no header means from the start.
function requestedRange(header: string | null) {
  if (header === null) return { start: 0, end: MAX_CHUNK - 1 };
  const match = /^bytes=(\d{1,12})-(\d{0,12})$/.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : Number.POSITIVE_INFINITY;
  if (end < start) return null;
  return { start, end: Math.min(end, start + MAX_CHUNK - 1) };
}

// Reads at most `limit` bytes; null if the body is longer.
async function readBounded(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
  return out;
}

function audio(bytes: Uint8Array, status: 200 | 206, contentRange?: string) {
  const headers = new Headers({
    ...noStore,
    "Content-Type": "audio/mpeg",
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Length": String(bytes.byteLength),
  });
  if (contentRange) headers.set("Content-Range", contentRange);
  return new NextResponse(bytes as BodyInit, { status, headers });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) return deny(401);
  if (!salesLeadScope(profile)) return deny(403);
  if (!recordingSchemaReady()) return deny(404);
  const { id } = await context.params;
  const range = requestedRange(request.headers.get("range"));
  if (!range) return new NextResponse(null, { status: 416, headers: noStore });
  try {
    const { playableRecording, telnyxRecordingProvider } = await import("@/lib/telnyx/recordings");
    const recording = await playableRecording(profile, id);
    if (!recording) return deny(404);
    const source = await telnyxRecordingProvider.mediaUrl(recording.providerId);
    if (!source) return unavailable();
    const upstream = await fetch(source, {
      headers: { Range: `bytes=${range.start}-${range.end}` }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (upstream.status === 416) { await upstream.body?.cancel().catch(() => {}); return new NextResponse(null, { status: 416, headers: noStore }); }
    if (!upstream.body || (upstream.status !== 200 && upstream.status !== 206)) { await upstream.body?.cancel().catch(() => {}); return unavailable(); }
    console.info(JSON.stringify({ event: "call_recording_playback", recordingId: id, userId: profile.id }));
    if (upstream.status === 206) {
      // The provider must return exactly the requested window, never more.
      const match = /^bytes (\d{1,12})-(\d{1,12})\/(\d{1,12}|\*)$/.exec(upstream.headers.get("content-range") ?? "");
      const first = match ? Number(match[1]) : -1;
      const last = match ? Number(match[2]) : -1;
      if (!match || first !== range.start || last < first || last > range.end || (match[3] !== "*" && last >= Number(match[3]))) {
        await upstream.body.cancel().catch(() => {});
        return unavailable();
      }
      const bytes = await readBounded(upstream.body, last - first + 1);
      if (!bytes || bytes.byteLength !== last - first + 1) return unavailable();
      return audio(bytes, 206, `bytes ${first}-${last}/${match[3]}`);
    }
    // 200 ignored the range: only a whole file that fits one bounded response is served.
    const declared = upstream.headers.get("content-length");
    if (range.start !== 0 || (declared !== null && !(/^\d{1,12}$/.test(declared) && Number(declared) <= MAX_CHUNK))) {
      await upstream.body.cancel().catch(() => {});
      return unavailable();
    }
    const bytes = await readBounded(upstream.body, MAX_CHUNK);
    if (!bytes || (declared !== null && bytes.byteLength !== Number(declared))) return unavailable();
    return audio(bytes, 200);
  } catch {
    return unavailable();
  }
}
