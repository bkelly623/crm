"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import type { EnrollmentView } from "@/lib/sequences/view";
import { EnrollmentActions, EnrollmentSummary, readEnrollment } from "./enrollment-controls";

export function SequencesList() {
  const [rows, setRows] = useState<EnrollmentView[] | null>(null);
  const [senderConfigured, setSenderConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/sequences/enrollments", { cache: "no-store" });
      const data = await res.json().catch(() => null) as { enrollments?: unknown[]; senderConfigured?: boolean; error?: string } | null;
      if (!res.ok || !Array.isArray(data?.enrollments)) throw new Error(data?.error ?? "Could not load sequences.");
      setRows(data.enrollments.map(readEnrollment).filter((e): e is EnrollmentView => e !== null));
      setSenderConfigured(data.senderConfigured === true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load sequences."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const replace = (id: string, next: EnrollmentView | null) => setRows(current => current?.flatMap(row => row.id !== id ? [row] : next ? [next] : []) ?? null);
  return <div className="mt-6 min-w-0 space-y-3">
    {senderConfigured === false && <p role="note" className="rounded-xl border border-border bg-surface p-3 text-sm">No email sender is connected. Enrollments are saved, but no email is sent until delivery is set up.</p>}
    {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={filterControl + " sm:w-auto"} onClick={() => void load()}>Retry</button></div>}
    {!error && rows === null && <p role="status">Loading sequences…</p>}
    {rows?.length === 0 && <p>No leads are enrolled. Use “Enroll in email” on a lead card.</p>}
    {rows?.map(row => <article key={row.id} className="min-w-0 break-words rounded-xl border border-border bg-surface p-4">
      <Link href={`/dashboard/leads/${row.leadId}`} className="inline-flex min-h-11 items-center font-medium text-primary">{row.businessName}</Link>
      <p>{row.contactName ?? "—"} · {row.email}</p>
      <EnrollmentSummary enrollment={row} />
      <div className="mt-2"><EnrollmentActions enrollment={row} onChange={next => replace(row.id, next)} /></div>
    </article>)}
  </div>;
}
