"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { LeadWorkspace, type WorkspaceLead, type WorkspaceTask } from "@/components/leads/lead-workspace";

// Separate from voice state: editing never mounts or invokes a call controller.
export function IndividualLeadWorkspace({ leadId, currentUserId, onSaved }: {
  leadId: string; currentUserId: string; onSaved: () => void;
}) {
  const [data, setData] = useState<{ lead: WorkspaceLead; tasks: WorkspaceTask[] } | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let active = true;
    const timer = setTimeout(() => abort.abort(), 12000);
    setError(false);
    fetch(`/api/leads/${encodeURIComponent(leadId)}`, { cache: "no-store", signal: abort.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || body?.lead?.id !== leadId || !Array.isArray(body.lead.tasks)) throw new Error("Invalid lead");
        if (active) setData({ lead: body.lead, tasks: body.lead.tasks });
      }).catch(() => { if (active) setError(true); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); abort.abort(); };
  }, [leadId, attempt]);
  return <div className="min-w-0 space-y-3">
    <Link className="inline-flex min-h-11 items-center text-primary" href={`/dashboard/leads/${encodeURIComponent(leadId)}`}>Full lead details and history</Link>
    {error ? <div role="alert">Could not load contact details and follow-ups. <button className="min-h-11 underline" onClick={() => setAttempt(n => n + 1)}>Retry contact details</button></div>
      : !data ? <p role="status">Loading contact details and follow-ups…</p>
      : <LeadWorkspace key={leadId} lead={data.lead} initialTasks={data.tasks} currentUserId={currentUserId} embedded onSaved={onSaved} />}
  </div>;
}
