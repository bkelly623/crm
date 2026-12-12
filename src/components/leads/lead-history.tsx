"use client";
import { useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import type { LeadAttempt } from "@/lib/leads/attempt-history";
import { ANSWER_NOTE, describeConnection, readAnswer, readTalkSeconds } from "@/lib/leads/attempt-display";

// Rows from before connection evidence existed have no answer fields and render as unknown.
export type HistoryAttempt = Omit<LeadAttempt, "answer" | "talkSeconds"> & Partial<Pick<LeadAttempt, "answer" | "talkSeconds">>;
export type HistoryPage = { attempts: HistoryAttempt[]; next: { at: string; id: string } | null };

function readPage(body: unknown): HistoryPage | null {
  const page = body as { attempts?: unknown; next?: unknown } | null;
  if (!page || !Array.isArray(page.attempts)) return null;
  const attempts = page.attempts.flatMap(raw => {
    const a = raw as Partial<LeadAttempt>;
    return typeof a.id === "string" && typeof a.at === "string" && typeof a.outcome === "string"
      ? [{ id: a.id, at: a.at, outcome: a.outcome, recording: a.recording === "not-authorized" ? "not-authorized" as const : "none" as const, answer: readAnswer(a.answer), talkSeconds: readTalkSeconds(a.talkSeconds) }]
      : [];
  });
  const next = page.next as { at?: unknown; id?: unknown } | null;
  return { attempts, next: next && typeof next.at === "string" && typeof next.id === "string" ? { at: next.at, id: next.id } : null };
}

// Every page, including the first, comes from leadHistoryPage; older pages only
// ever continue from the server's `next` cursor.
export function LeadHistory({ leadId, initial }: { leadId: string; initial: HistoryPage | null }) {
  const [attempts, setAttempts] = useState(initial?.attempts ?? []);
  const [next, setNext] = useState(initial?.next ?? null);
  const [loaded, setLoaded] = useState(initial !== null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function load(cursor: { at: string; id: string } | null) {
    setLoading(true); setError("");
    try {
      const qs = cursor ? `?beforeAt=${encodeURIComponent(cursor.at)}&beforeId=${encodeURIComponent(cursor.id)}` : "";
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/history${qs}`, { cache: "no-store" });
      const page = res.ok ? readPage(await res.json().catch(() => null)) : null;
      if (!page) throw new Error();
      setAttempts(current => {
        const base = cursor ? current : [];
        const seen = new Set(base.map(a => a.id));
        return [...base, ...page.attempts.filter(a => !seen.has(a.id))];
      });
      setNext(page.next); setLoaded(true);
    } catch { setError(cursor ? "Could not load older attempts." : "Call history is unavailable."); }
    finally { setLoading(false); }
  }
  return <section id="call-history" className="rounded-xl border border-border bg-white p-4 sm:p-6">
    <h2 className="font-semibold">Recent call history</h2>
    <p className="text-xs text-muted">{ANSWER_NOTE}</p>
    {!loaded ? <div className="mt-3 space-y-2">
      <p className="text-sm text-muted" role={error ? "alert" : undefined}>{error || "Call history is unavailable."}</p>
      <button type="button" className={filterControl} disabled={loading} onClick={() => void load(null)}>{loading ? "Loading history…" : "Retry loading history"}</button>
    </div> : attempts.length === 0 ? <p className="mt-3 text-sm text-muted">No call history yet.</p> : <div className="mt-3">
      <ul className="space-y-2 text-sm">
        {attempts.map(attempt => <li key={attempt.id} className="border-b border-border py-2 last:border-0">
          <p className="capitalize">{attempt.outcome.replace(/_/g, " ")}</p>
          <time className="text-muted" dateTime={attempt.at}>{attempt.at}</time>
          <p className="break-words">{describeConnection(attempt)}</p>
          {attempt.recording === "not-authorized" ? <p className="text-muted">Recording on file (playback not authorized)</p> : null}
        </li>)}
      </ul>
      {next ? <div className="mt-2 space-y-2">
        {error ? <p role="alert" className="text-sm">{error}</p> : null}
        <button type="button" className={filterControl} disabled={loading} onClick={() => void load(next)}>{loading ? "Loading older attempts…" : error ? "Retry loading older attempts" : "Load older attempts"}</button>
      </div> : <p className="mt-2 text-sm text-muted">End of call history.</p>}
    </div>}
  </section>;
}
