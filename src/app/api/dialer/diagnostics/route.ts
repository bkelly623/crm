import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { dialerDiagnosticSchema as diagnostic } from "@/lib/dialer/diagnostic-schema";
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
function sameSite(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}
export async function POST(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const parsed = diagnostic.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid diagnostic" }, 400);
  console.info(JSON.stringify({ event: "dialer_diagnostic", userId: profile.id, ...parsed.data }));
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}
