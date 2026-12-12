import "server-only";
import { getCurrentProfile } from "@/lib/auth";
import { json } from "@/lib/sequences/view";

// Business-line endpoints are admin-only. Other roles get 403 even if they can see the other inbox.
export async function requireBusinessAdmin(): Promise<{ error: Response } | { profile: { id: string; role: string } }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: json({ error: "Unauthorized" }, 401) };
  if (profile.role !== "admin") return { error: json({ error: "Forbidden" }, 403) };
  return { profile };
}

// Query strings are an allow-list; anything else (sender, account, url, from, to...) is a 400.
export function onlyParams(url: URL, allowed: string[]): boolean {
  return [...url.searchParams.keys()].every(key => allowed.includes(key)) && allowed.every(key => url.searchParams.getAll(key).length <= 1);
}
