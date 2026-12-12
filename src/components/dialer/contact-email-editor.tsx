"use client";
import { useEffect, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";

const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ContactEmailEditor({ leadId, email, onDirty, onSaved, onSettled }: { leadId: string; email: string | null; onDirty: (dirty: boolean) => void; onSaved: (leadId: string, email: string | null) => void; onSettled: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(email ?? "");
  const [saved, setSaved] = useState(email ?? "");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(email ?? ""); setSaved(email ?? ""); setEditing(false); setError(""); setStatus(""); }, [leadId, email]);
  const dirty = editing && draft !== saved;
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  async function save() {
    const value = draft.trim();
    if (value.length > 254) { setError("Email must be at most 254 characters."); return; }
    if (value && !emailShape.test(value)) { setError("Enter a valid email or clear it."); return; }
    const target = leadId;
    setSaving(true); setError(""); setStatus("");
    try {
      const write = await fetch(`/api/leads/${encodeURIComponent(target)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: value || null }) });
      if (write.status === 401 || write.status === 403) throw new Error("You cannot change this email. Your draft is kept.");
      if (!write.ok) throw new Error("Could not confirm the email. Your draft is kept.");
      const read = await fetch(`/api/leads/${encodeURIComponent(target)}`, { cache: "no-store" });
      const body = await read.json().catch(() => null);
      if (!read.ok || body?.lead?.id !== target) throw new Error("The saved email was for a different lead. Your draft is kept.");
      const stored = body.lead.email ?? null;
      const expected = value || null;
      if (stored !== expected) throw new Error("The saved email did not match. Your draft is kept.");
      setSaved(stored ?? ""); setDraft(stored ?? ""); setEditing(false); setStatus(stored ? "Email saved." : "Email cleared.");
      onDirty(false); onSaved(target, stored); onSettled();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not confirm the email. Your draft is kept."); }
    finally { setSaving(false); }
  }
  function cancel() { setDraft(saved); setEditing(false); setError(""); setStatus("Email edit canceled."); onDirty(false); onSettled(); }
  return <div className="mt-3 space-y-2" aria-label="Contact email">
    <p className="text-sm font-medium">Email: {saved || "No email yet"}</p>
    {!editing && <button className={filterControl} onClick={() => { setEditing(true); setStatus(""); }}>{saved ? "Edit email" : "Add email"}</button>}
    {editing && <>
      <input aria-label="Contact email input" type="email" inputMode="email" autoComplete="email" className={filterControl} value={draft} maxLength={254} disabled={saving} onChange={event => { setDraft(event.target.value); setStatus(""); setError(""); }} />
      <div className="grid grid-cols-2 gap-2">
        <button className={filterControl} disabled={saving || draft === saved} onClick={() => void save()}>{saving ? "Saving email…" : "Save email"}</button>
        <button className={filterControl} disabled={saving} onClick={cancel}>Cancel email</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </div>;
}
