"use client";
import { useRef, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import type { EnrollmentView } from "@/lib/sequences/view";

const deliveryText: Record<EnrollmentView["delivery"], string> = {
  pending_setup: "Delivery pending setup: email delivery has not been released, so nothing has been sent.",
  awaiting_activation: "Awaiting activation: enrolled before delivery was released. Nothing is sent until an admin activates it.",
  scheduled: "Scheduled",
  held_unknown_outcome: "Held: the last send's outcome is unknown. It will not be retried automatically.",
  not_scheduled: "Not scheduled",
};
const stateText: Record<EnrollmentView["state"], string> = { active: "Active", paused: "Paused", stopped: "Stopped", completed: "Completed", removed: "Removed" };
const stopText: Record<string, string> = { reply: "replied", bounce: "bounced", opt_out: "opted out", complaint: "complaint", send_rejected: "send rejected" };

export function readEnrollment(raw: unknown): EnrollmentView | null {
  const e = raw as Partial<EnrollmentView> | null;
  return e && typeof e.id === "string" && typeof e.leadId === "string" && typeof e.state === "string" && typeof e.delivery === "string" ? e as EnrollmentView : null;
}

async function send(url: string, body: unknown) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const res = await fetch(url, { method: url.endsWith("/enrollments") ? "POST" : "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: abort.signal });
    const data = await res.json().catch(() => null) as { enrollment?: unknown; error?: string } | null;
    return { res, data };
  } finally { clearTimeout(timer); }
}

export function EnrollmentSummary({ enrollment }: { enrollment: EnrollmentView }) {
  return <div className="space-y-1 text-sm">
    <p>Email sequence: {stateText[enrollment.state]}{enrollment.stopReason ? ` (${stopText[enrollment.stopReason] ?? enrollment.stopReason})` : ""} · Step {enrollment.currentStep} of {enrollment.totalSteps} · v{enrollment.version}</p>
    <p className="text-muted">Last sent: {enrollment.lastSentAt ? <time dateTime={enrollment.lastSentAt}>{new Date(enrollment.lastSentAt).toLocaleString()}</time> : "nothing sent yet"}</p>
    {enrollment.nextDueAt ? <p className="text-muted">Next due: <time dateTime={enrollment.nextDueAt}>{new Date(enrollment.nextDueAt).toLocaleString()}</time></p> : null}
    {enrollment.state === "active" ? <p className="text-muted">{deliveryText[enrollment.delivery]}</p> : null}
  </div>;
}

// Pause, resume and remove. Results are applied only from the server's persisted row.
export function EnrollmentActions({ enrollment, onChange }: { enrollment: EnrollmentView; onChange: (next: EnrollmentView | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  async function act(action: "pause" | "resume" | "remove" | "activate") {
    setBusy(true); setError("");
    try {
      const { res, data } = await send(`/api/sequences/enrollments/${encodeURIComponent(enrollment.id)}`, { action });
      const next = readEnrollment(data?.enrollment);
      if (!res.ok || !next || next.id !== enrollment.id) throw new Error(data?.error ?? "Could not update the sequence. Try again.");
      setConfirmRemove(false);
      onChange(next.state === "removed" ? null : next);
    } catch (reason) { setError(reason instanceof Error && reason.message !== "signal is aborted without reason" ? reason.message : "Could not update the sequence. Try again."); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap gap-2">
    {enrollment.state === "active" && enrollment.delivery === "awaiting_activation" && <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void act("activate")}>Activate delivery (admin)</button>}
    {enrollment.state === "active" && <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void act("pause")}>Pause sequence</button>}
    {enrollment.state === "paused" && <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void act("resume")}>Resume sequence</button>}
    {!confirmRemove && <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setConfirmRemove(true)}>Remove from sequence</button>}
    {confirmRemove && <>
      <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void act("remove")}>Confirm remove</button>
      <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setConfirmRemove(false)}>Keep enrolled</button>
    </>}
    {error && <p role="alert" className="w-full text-sm">{error}</p>}
  </div>;
}

// Lead card control. Enrollment uses the lead's saved email; a retry after a lost
// response replays the same key so it cannot enroll twice.
export function EnrollInEmail({ leadId, businessName, initial }: { leadId: string; businessName: string; initial: EnrollmentView | null }) {
  const [enrollment, setEnrollment] = useState(initial);
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) { setSeen(initial); setEnrollment(initial); }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pendingKey = useRef<string | null>(null);
  async function enroll() {
    if (busy) return;
    const clientKey = pendingKey.current ??= crypto.randomUUID();
    setBusy(true); setError("");
    try {
      let result: Awaited<ReturnType<typeof send>>;
      try { result = await send("/api/sequences/enrollments", { leadId, clientKey }); }
      catch { throw new Error("Could not confirm enrollment. Retrying will not enroll twice."); }
      const next = readEnrollment(result.data?.enrollment);
      if (result.res.ok && next && next.leadId === leadId) { pendingKey.current = null; setEnrollment(next); return; }
      if (result.res.status < 500) pendingKey.current = null;
      throw new Error(result.data?.error ?? "Could not confirm enrollment. Retrying will not enroll twice.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not confirm enrollment."); }
    finally { setBusy(false); }
  }
  const live = enrollment && enrollment.state !== "removed";
  return <section aria-label={`Email sequence for ${businessName}`} className="mt-3 space-y-2">
    {live ? <>
      <EnrollmentSummary enrollment={enrollment} />
      <EnrollmentActions enrollment={enrollment} onChange={setEnrollment} />
    </> : <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void enroll()}>{busy ? "Enrolling…" : error && pendingKey.current ? "Retry enroll in email" : "Enroll in email"}</button>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
