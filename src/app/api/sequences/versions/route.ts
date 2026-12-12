import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope, isSalesManager } from "@/lib/leads/access";
import { currentVersion, publishVersion } from "@/lib/sequences/store";
import { stepsSchema } from "@/lib/sequences/templates";
import { json, sameSite, unavailable } from "@/lib/sequences/view";

const publish = z.object({ steps: stepsSchema }).strict();

export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!salesLeadScope(profile)) return json({ error: "Forbidden" }, 403);
  try { return json({ version: await currentVersion() }, 200); } catch { return unavailable(); }
}

// Admin-only. Publishes a new immutable version; existing enrollments keep theirs.
export async function POST(request: Request) {
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  if (!isSalesManager(profile) || profile.role !== "admin") return json({ error: "Forbidden" }, 403);
  const parsed = publish.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid template steps" }, 400);
  try { return json({ version: await publishVersion(parsed.data.steps, profile.id) }, 201); } catch { return unavailable(); }
}
