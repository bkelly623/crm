"use client";
import { useEffect, useState } from "react";

type Recording = { id: string; at: string; connectedSeconds: number };

function parse(body: unknown, leadId: string): Recording[] | null {
  const page = body as { leadId?: unknown; recordings?: unknown } | null;
  if (!page || page.leadId !== leadId || !Array.isArray(page.recordings)) return null;
  return page.recordings.flatMap(raw => {
    const row = raw as Partial<Recording>;
    return typeof row.id === "string" && typeof row.at === "string" && typeof row.connectedSeconds === "number" ? [{ id: row.id, at: row.at, connectedSeconds: row.connectedSeconds }] : [];
  });
}

const minutes = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// Audio is served only through the authenticated same-origin route, which
// rechecks lead access on every request. Renders nothing when none exist.
export function LeadRecordings({ leadId }: { leadId: string }) {
  const [items, setItems] = useState<Recording[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 12000);
    setItems(null); setError(false);
    fetch(`/api/leads/${encodeURIComponent(leadId)}/recordings`, { cache: "no-store", credentials: "same-origin", signal: abort.signal })
      .then(async response => {
        const parsed = response.ok ? parse(await response.json().catch(() => null), leadId) : null;
        if (!parsed) throw new Error();
        if (active) setItems(parsed);
      })
      .catch(() => { if (active) setError(true); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; abort.abort(); clearTimeout(timer); };
  }, [leadId]);
  if (error) return <p className="text-sm text-muted">Call recordings are unavailable.</p>;
  if (!items?.length) return null;
  return <section aria-label="Call recordings" className="min-w-0 space-y-2 rounded-xl border border-border bg-surface p-4">
    <h3 className="font-semibold">Call recordings</h3>
    <ul className="space-y-3 text-sm">
      {items.map(item => <li key={item.id} className="space-y-1">
        <p><time dateTime={item.at}>{item.at}</time> · {minutes(item.connectedSeconds)} connected</p>
        <audio controls preload="none" className="w-full" aria-label={`Call recording from ${item.at}`} src={`/api/recordings/${encodeURIComponent(item.id)}/audio`} />
      </li>)}
    </ul>
  </section>;
}
