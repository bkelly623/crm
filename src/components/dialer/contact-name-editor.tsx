"use client";
import { useEffect, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";

export function ContactNameEditor({ leadId, contactName, onDirty, onSaved, onSettled }: { leadId: string; contactName: string | null; onDirty: (dirty: boolean) => void; onSaved: (leadId: string, contactName: string | null) => void; onSettled: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(contactName ?? "");
  const [saved, setSaved] = useState(contactName ?? "");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(contactName ?? ""); setSaved(contactName ?? ""); setEditing(false); setError(""); setStatus(""); }, [leadId, contactName]);
  const dirty = editing && draft !== saved;
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  async function save() {
    const name = draft.trim();
    if (name.length > 300) { setError("Name must be at most 300 characters."); return; }
    const target = leadId;
    setSaving(true); setError(""); setStatus("");
    try {
      const write = await fetch(`/api/leads/${encodeURIComponent(target)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contactName: name || null }) });
      if (write.status === 401 || write.status === 403) throw new Error("You cannot change this name. Your draft is kept.");
      if (!write.ok) throw new Error("Could not confirm the name. Your draft is kept.");
      const read = await fetch(`/api/leads/${encodeURIComponent(target)}`, { cache: "no-store" });
      const body = await read.json().catch(() => null);
      if (!read.ok || body?.lead?.id !== target) throw new Error("The saved name was for a different lead. Your draft is kept.");
      const value = body.lead.contactName ?? null;
      const expected = name || null;
      if (value !== expected) throw new Error("The saved name did not match. Your draft is kept.");
      setSaved(value ?? ""); setDraft(value ?? ""); setEditing(false); setStatus(value ? "Name saved." : "Name cleared.");
      onDirty(false); onSaved(target, value); onSettled();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not confirm the name. Your draft is kept."); }
    finally { setSaving(false); }
  }
  function cancel() { setDraft(saved); setEditing(false); setError(""); setStatus("Name edit canceled."); onDirty(false); onSettled(); }
  return <div className="mt-3 space-y-2" aria-label="Contact name">
    <p className="text-sm font-medium">Name: {saved || "No name yet"}</p>
    {!editing && <button className={filterControl} onClick={() => { setEditing(true); setStatus(""); }}>{saved ? "Edit name" : "Add name"}</button>}
    {editing && <>
      <input aria-label="Contact name input" className={filterControl} value={draft} maxLength={300} disabled={saving} onChange={event => { setDraft(event.target.value); setStatus(""); setError(""); }} />
      <div className="grid grid-cols-2 gap-2">
        <button className={filterControl} disabled={saving || draft === saved} onClick={() => void save()}>{saving ? "Saving name…" : "Save name"}</button>
        <button className={filterControl} disabled={saving} onClick={cancel}>Cancel name</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </div>;
}
