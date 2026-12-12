import { timingSafeEqual } from "node:crypto";
import { runDueDispatch } from "@/lib/sequences/delivery";
import { json } from "@/lib/sequences/view";

export const dynamic = "force-dynamic";

// Scheduler only: Authorization: Bearer <EMAIL_DISPATCH_SECRET> (at least 32 characters).
function authorized(request: Request) {
  const secret = process.env.EMAIL_DISPATCH_SECRET;
  if (!secret || secret.length < 32 || /\s/.test(secret)) return null;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function handle(request: Request) {
  const auth = authorized(request);
  if (auth === null) return json({ error: "Scheduler is not configured." }, 503);
  if (!auth) return json({ error: "Unauthorized" }, 401);
  try {
    const run = await runDueDispatch();
    return json(run.status === "held"
      ? { status: "held", reason: run.reason }
      : { status: "ran", processedMailbox: run.sync.ok ? run.sync.processed : 0, results: run.results.map(r => ({ id: r.id, status: r.result.status })) }, 200);
  } catch {
    console.error("Email dispatch run failed");
    return json({ error: "Dispatch failed; nothing further was sent." }, 503);
  }
}

export const GET = handle;
export const POST = handle;
