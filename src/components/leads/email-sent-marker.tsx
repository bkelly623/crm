"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import type { LeadActivity } from "@/lib/leads/activities";

const label = "Email sent elsewhere — marked manually (not sent by the CRM)";
const unavailable = "Manual email marking is not available yet.";

function readActivity(raw: unknown): LeadActivity | null {
  const a = raw as Partial<LeadActivity> | null;
  return a && typeof a.id === "string" && a.kind === "email_sent_manual" && typeof a.at === "string" ? { id: a.id, kind: a.kind, at: a.at, mine: a.mine === true } : null;
}

async function request(url: string, init?: RequestInit) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try { return await fetch(url, { ...init, cache: "no-store", signal: abort.signal }); }
  finally { clearTimeout(timer); }
}

// Records that a person emailed this lead outside the CRM. It has no call or
// queue callbacks, so it can never advance the dialer.
export function EmailSentMarker({ leadId, loadOnMount = true }: { leadId: string; loadOnMount?: boolean }) {
  const [activities, setActivities] = useState<LeadActivity[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  // Kept until the marker is read back, so a retry after a lost response replays the
  // same click. Bound to its lead: a different lead always gets a new key.
  const pending = useRef<{ leadId: string; key: string } | null>(null);
  const inFlight = useRef(false);
  // Results are applied only while still mounted and still showing the lead they were for.
  const shown = useRef<string | null>(leadId);
  const current = (target: string) => shown.current === target;
  useEffect(() => () => { shown.current = null; }, []);

  const list = useCallback(async (target: string) => {
    const res = await request(`/api/leads/${encodeURIComponent(target)}/activities`);
    if (res.status === 503) throw new Error(unavailable);
    const body = await res.json().catch(() => null) as { activities?: unknown[] } | null;
    if (!res.ok || !Array.isArray(body?.activities)) throw new Error("Could not load email activity.");
    return body.activities.map(readActivity).filter((a): a is LeadActivity => a !== null);
  }, []);
  const load = useCallback(async (target: string) => {
    setLoadError("");
    try { const rows = await list(target); if (current(target)) setActivities(rows); }
    catch (reason) { if (current(target)) setLoadError(reason instanceof Error && reason.message ? reason.message : "Could not load email activity."); }
  }, [list]);
  const [requested, setRequested] = useState(loadOnMount);
  useEffect(() => {
    shown.current = leadId;
    inFlight.current = false;
    setActivities(null); setLoadError(""); setError(""); setStatus(""); setSaving(false); setRequested(loadOnMount);
    if (loadOnMount) void load(leadId);
  }, [leadId, loadOnMount, load]);

  async function mark() {
    if (inFlight.current) return;
    inFlight.current = true;
    const target = leadId;
    if (pending.current?.leadId !== target) pending.current = { leadId: target, key: crypto.randomUUID() };
    const clientKey = pending.current.key;
    const forget = () => { if (pending.current?.key === clientKey) pending.current = null; };
    setSaving(true); setError(""); setStatus("");
    try {
      let res: Response;
      try { res = await request(`/api/leads/${encodeURIComponent(target)}/activities`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "email_sent_manual", clientKey }) }); }
      catch { throw new Error("Could not confirm the marker. Retrying will not add a duplicate."); }
      if (res.status === 409) { forget(); throw new Error("That marker could not be saved. Try again."); }
      if (res.status === 503) throw new Error(unavailable);
      if (res.status === 401 || res.status === 403 || res.status === 404) { forget(); throw new Error("You cannot mark email for this lead."); }
      const saved = readActivity((await res.json().catch(() => null) as { activity?: unknown } | null)?.activity ?? null);
      if (!res.ok || !saved) throw new Error("Could not confirm the marker. Retrying will not add a duplicate.");
      let rows: LeadActivity[];
      try { rows = await list(target); } catch { throw new Error("Could not read the marker back. Retrying will not add a duplicate."); }
      if (!rows.some(row => row.id === saved.id)) throw new Error("Could not read the marker back. Retrying will not add a duplicate.");
      forget();
      if (!current(target)) return;
      setActivities(rows); setLoadError("");
      setStatus("Marked: you emailed this lead outside the CRM.");
    } catch (reason) { if (current(target)) setError(reason instanceof Error ? reason.message : "Could not confirm the marker."); }
    finally { if (current(target)) { inFlight.current = false; setSaving(false); } }
  }

  const retrying = pending.current?.leadId === leadId && error !== "";
  return <div className="mt-3 space-y-2" aria-label="Manual email activity">
    <button type="button" className={filterControl} disabled={saving || loadError === unavailable} onClick={event => { event.stopPropagation(); void mark(); }}>
      {saving ? "Saving marker…" : retrying ? "Retry marking email sent" : "Mark email sent (manually)"}
    </button>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {status && <p role="status" className="text-sm">{status}</p>}
    {loadError ? <div className="space-y-2">
      <p className="text-sm text-muted">{loadError}</p>
      {loadError !== unavailable && <button type="button" className={filterControl} onClick={() => void load(leadId)}>Retry loading email activity</button>}
    </div> : activities === null && !requested ? <button type="button" className={filterControl} onClick={() => { setRequested(true); void load(leadId); }}>Show email activity</button> : activities === null ? <p className="text-sm text-muted">Loading email activity…</p> : activities.length === 0 ? <p className="text-sm text-muted">No manual email markers yet.</p> : <ul className="space-y-1 text-sm">
      {activities.map(activity => <li key={activity.id}>{label}{activity.mine ? " by you" : ""} · <time className="text-muted" dateTime={activity.at}>{activity.at}</time></li>)}
    </ul>}
  </div>;
}
