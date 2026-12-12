"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { SDR_STATUSES } from "@/lib/leads/constants";
import { OrganizerSelect, filterControl } from "./organizer-select";
import { CallLeadLink } from "./call-lead-link";
import { EnrollInEmail, readEnrollment } from "@/components/sequences/enrollment-controls";
import type { EnrollmentView } from "@/lib/sequences/view";
import { describeConnection } from "@/lib/leads/attempt-display";
type Filters = {
  q?: string;
  segment: "active" | "won" | "trashed" | "all";
  listId?: string;
  tagId?: string;
  industry?: string;
  sdrStatus?: string;
  sort?: "name_asc" | "name_desc";
  myLeads?: "true" | "false";
  after?: string;
};
type Attempt = { id: string; at: string; outcome: string; recording: "none" | "not-authorized"; answer?: "answered" | "not-answered" | "unknown"; talkSeconds?: number | null };
type Lead = {
  id: string; businessName: string; contactName: string | null; phone: string | null; sdrStatus: string; source: string;
  industry?: string | null; tags?: { id: string; name: string }[]; attempts?: Attempt[];
  historyStatus?: "ready" | "truncated" | "unavailable";
};
type SortOrder = "name_asc" | "name_desc";
function sortOrder(value: string | undefined): SortOrder {
  return value === "name_desc" ? "name_desc" : "name_asc";
}
function queryString(filters: Filters) {
  return new URLSearchParams(Object.entries(filters).filter((entry): entry is [string, string] => !!entry[1])).toString();
}
function outcomeLabel(value: string) {
  return value.replace(/_/g, " ");
}
function dispositionLabel(value: string) {
  return SDR_STATUSES.find(status => status.value === value)?.label ?? outcomeLabel(value);
}
// One status read per page, so enrollment shown on cards survives reloads.
async function loadEnrollments(leadIds: string[]) {
  try {
    const res = await fetch(`/api/sequences/enrollments?leadIds=${encodeURIComponent(leadIds.join(","))}`, { cache: "no-store" });
    const data = await res.json().catch(() => null) as { enrollments?: unknown[] } | null;
    if (!res.ok || !Array.isArray(data?.enrollments)) return new Map<string, EnrollmentView>();
    return new Map(data.enrollments.map(readEnrollment).filter((e): e is EnrollmentView => e !== null).map(e => [e.leadId, e]));
  } catch { return new Map<string, EnrollmentView>(); }
}

export function LeadsBoard({ initial }: { initial: Filters }) {
  const [draft, setDraft] = useState<Filters & { sort: SortOrder }>({ ...initial, sort: sortOrder(initial.sort) });
  const [query, setQuery] = useState(queryString({ ...initial, sort: sortOrder(initial.sort) }));
  const [history, setHistory] = useState<string[]>([]);
  const [rows, setRows] = useState<Lead[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [enrollments, setEnrollments] = useState<Map<string, EnrollmentView>>(new Map());
  useEffect(() => {
    let current = true;
    setBusy(true); setError(""); setRows([]); setCursor(null);
    (async () => {
      try {
        const res = await fetch(`/api/leads?${query}`);
        const data = await res.json();
        if (!res.ok) throw new Error(res.status === 404 ? "Selected list or tag is no longer available. Clear it or choose another, then apply filters." : "Could not load leads. Please retry.");
        if (current) { setRows(data.leads); setCursor(data.nextCursor); }
        const ids = Array.isArray(data.leads) ? data.leads.map((lead: Lead) => lead.id) : [];
        if (current) setEnrollments(new Map());
        if (current && ids.length) void loadEnrollments(ids).then(map => { if (current) setEnrollments(map); });
      } catch (e) { if (current) setError(e instanceof Error ? e.message : "Could not load leads. Please retry."); }
      finally { if (current) setBusy(false); }
    })();
    return () => { current = false; };
  // A fresh server prop object also invalidates results after router.refresh().
  }, [query, retry, initial]);
  return <div className="min-w-0">
    <form className="mt-6 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); setHistory([]); setQuery(queryString({ ...draft, after: undefined })); setRetry(n => n + 1); }}>
      <label>Search leads<input className={filterControl} maxLength={300} value={draft.q ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, q: e.target.value })} placeholder="Business, contact, phone…" /></label>
      <label>Segment<select className={filterControl} value={draft.segment} disabled={busy} onChange={e => setDraft({ ...draft, segment: e.target.value as Filters["segment"] })}>{["active", "won", "trashed", "all"].map(segment => <option key={segment} value={segment}>{segment}</option>)}</select></label>
      <OrganizerSelect kind="lists" value={draft.listId ?? ""} disabled={busy} onChange={listId => setDraft({ ...draft, listId })} />
      <OrganizerSelect kind="tags" value={draft.tagId ?? ""} disabled={busy} onChange={tagId => setDraft({ ...draft, tagId })} />
      <label>Industry<input className={filterControl} maxLength={120} value={draft.industry ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, industry: e.target.value || undefined })} placeholder="Exact industry already stored on the lead" /></label>
      <label>Disposition<select className={filterControl} value={draft.sdrStatus ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, sdrStatus: e.target.value || undefined })}>
        <option value="">Any disposition</option>
        {SDR_STATUSES.map(status => <option key={status.value} value={status.value}>{status.label}</option>)}
      </select></label>
      <label>Sort<select className={filterControl} value={draft.sort} disabled={busy} onChange={e => setDraft({ ...draft, sort: sortOrder(e.target.value) })}>
        <option value="name_asc">Name A–Z</option>
        <option value="name_desc">Name Z–A</option>
      </select></label>
      <button className={filterControl} disabled={busy}>Apply filters</button>
      <p className="text-sm text-muted">Results reflect applied filters. Lists, tags, and industry intersect your authorized leads. Sorted by business name before pagination.</p>
    </form>
    {busy && <p role="status" className="mt-6">Loading leads…</p>}
    {error && <div role="alert" className="mt-6"><p>{error}</p><button className={filterControl} onClick={() => setRetry(n => n + 1)}>Retry</button></div>}
    {!busy && !error && <section className="mt-6 min-w-0 space-y-3" aria-label="Lead results">
      <p className="text-sm text-muted">{rows.length} shown on this page</p>
      {!rows.length && <p>No leads in this view</p>}
      {rows.map(lead => <article key={lead.id} className="min-w-0 break-words rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link href={`/dashboard/leads/${lead.id}`} className="inline-flex min-h-11 items-center font-medium text-primary">{lead.businessName}</Link>
          <CallLeadLink id={lead.id} name={lead.businessName} />
        </div>
        <p>{lead.contactName ?? "—"} · {lead.phone ?? "No phone"}</p>
        <p className="text-sm text-muted">{dispositionLabel(lead.sdrStatus)} · {lead.source}{lead.industry ? ` · ${lead.industry}` : ""}{(lead.tags?.length ? ` · ${lead.tags.map(tag => tag.name).join(", ")}` : "")}</p>
        <EnrollInEmail leadId={lead.id} businessName={lead.businessName} initial={enrollments.get(lead.id) ?? null} />
        <section aria-label={`Call history for ${lead.businessName}`} className="mt-3 text-sm">
          {lead.historyStatus === "unavailable" ? <p className="text-muted">Call history is unavailable.</p> : !lead.attempts?.length ? <p className="text-muted">No call history yet.</p> : <ul className="space-y-1">
            {lead.attempts.map(attempt => <li key={attempt.id}>
              <time dateTime={attempt.at}>{new Date(attempt.at).toLocaleString()}</time>
              {" · "}
              <span className="capitalize">{outcomeLabel(attempt.outcome)}</span>
              {" · "}
              <span>{describeConnection(attempt)}</span>
              {attempt.recording === "not-authorized" ? " · Recording on file (playback not authorized)" : ""}
            </li>)}
          </ul>}
          {lead.historyStatus === "truncated" ? <p className="text-muted">Latest attempts only. Older attempts are not listed on this card.</p> : null}
          <Link href={`/dashboard/leads/${lead.id}#call-history`} className="mt-2 inline-flex min-h-11 items-center text-primary">Recent call history</Link>
        </section>
      </article>)}
      <nav aria-label="Lead pages" className="flex flex-wrap gap-3">
        <button className={filterControl + " sm:w-auto"} disabled={!history.length} onClick={() => { setQuery(history[history.length - 1]); setHistory(history.slice(0, -1)); }}>Previous page</button>
        <button className={filterControl + " sm:w-auto"} disabled={!cursor} onClick={() => { if (!cursor) return; const next = new URLSearchParams(query); next.set("after", cursor); setHistory([...history, query]); setQuery(next.toString()); }}>Next page</button>
      </nav>
    </section>}
  </div>;
}
