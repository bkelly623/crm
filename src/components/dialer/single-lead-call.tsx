"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useBrowserDialer } from "./use-browser-dialer";
import { BrowserCallControls } from "./browser-call-controls";
import { filterControl } from "@/components/leads/organizer-select";
import { leadEditSchema } from "@/lib/leads/validation";
import { VoiceNoteButton, type VoiceNoteResult } from "@/components/voice/voice-note-button";
import { CallRecordingControl } from "./call-recording-control";
import { IndividualLeadWorkspace } from "./individual-lead-workspace";
import { LeadRecordings } from "@/components/leads/lead-recordings";
import type { RecordingMode } from "@/lib/voice/recording-policy";

interface Lead { id: string; businessName: string; contactName: string | null; phone: string | null; sdrStatus: string; industry?: string | null; location?: string | null; website?: string | null }

async function bounded<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(abort.signal),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("Timed out")); }, 12000); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Only callNotes (human-authored) is shown; imported provenance in `notes` never is.
async function readCallNotes(leadId: string, signal: AbortSignal) {
  const response = await fetch(`/api/leads/${encodeURIComponent(leadId)}`, { cache: "no-store", signal });
  const body = await response.json().catch(() => null);
  const value = body?.lead?.callNotes;
  if (!response.ok || body?.lead?.id !== leadId || !(value === null || value === undefined || typeof value === "string")) throw new Error("Notes not confirmed");
  return (value ?? "") as string;
}

// Independent of the dialer controller: saving never prepares, reconnects or hangs up.
function ManualCallNotes({ leadId, onHangUp }: { leadId: string; onHangUp?: () => void }) {
  const [saved, setSaved] = useState("");
  const [load, setLoad] = useState<"loading" | "error" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  const pending = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setLoad("loading");
    bounded(signal => readCallNotes(leadId, signal))
      .then(value => { if (active) { setSaved(value); setLoad("ready"); } })
      .catch(() => { if (active) setLoad("error"); });
    return () => { active = false; };
  }, [leadId, attempt]);
  const dirty = draft !== null && draft !== saved;
  useEffect(() => {
    if (!dirty && !saving) return;
    const exit = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", exit);
    return () => window.removeEventListener("beforeunload", exit);
  }, [dirty, saving]);
  function open(value: string) {
    setDraft(value); setError(""); setMessage("");
    requestAnimationFrame(() => { const node = editor.current; if (node) { node.focus(); node.setSelectionRange(value.length, value.length); } });
  }
  async function save() {
    if (draft === null || load !== "ready" || pending.current) return;
    const value = draft;
    const parsed = leadEditSchema.safeParse({ callNotes: value });
    if (!parsed.success) { setError("Notes must be at most 20000 characters. Your draft is kept."); return; }
    pending.current = true; setSaving(true); setError(""); setMessage("");
    try {
      await bounded(async signal => {
        const write = await fetch(`/api/leads/${encodeURIComponent(leadId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callNotes: parsed.data.callNotes }), signal });
        if (!write.ok) throw new Error("Save not confirmed");
      });
      const stored = await bounded(signal => readCallNotes(leadId, signal));
      if (stored !== value) throw new Error("Save not confirmed");
      if (alive.current) { setSaved(stored); setDraft(null); setMessage("Notes saved and confirmed."); }
    } catch { if (alive.current) setError("Could not confirm notes saved. Your draft is kept; check before retrying."); }
    finally { pending.current = false; if (alive.current) setSaving(false); }
  }
  return <section aria-label="Lead notes" className="min-w-0 space-y-2 rounded-xl border border-border bg-surface p-4">
    <h3 className="font-semibold">Notes</h3>
    <p className="text-sm">Saving notes does not change the call.</p>
    {load === "loading" && <p role="status">Loading notes…</p>}
    {load === "error" && <>
      <p role="status">Could not load notes. Editing is off so existing notes are not overwritten.</p>
      <button className={filterControl} onClick={() => setAttempt(value => value + 1)}>Retry loading notes</button>
    </>}
    {load === "ready" && <>
      {saved
        ? <p aria-label="Saved notes" className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{saved}</p>
        : <p className="text-sm">No notes yet.</p>}
      {draft === null
        ? <div className="grid grid-cols-2 gap-2">
          <button className={filterControl} onClick={() => open(saved)}>Edit notes</button>
          <button className={filterControl} onClick={() => open(saved ? `${saved}\n` : "")}>Add to notes</button>
        </div>
        : <>
          <VoiceNoteButton
            leadId={leadId}
            getSnapshot={() => ({ callNotes: draft })}
            onApply={(patch: VoiceNoteResult) => {
              if (patch.notes !== undefined) { setDraft(patch.notes); setMessage(""); }
            }}
            capabilities={{ callNotes: true, followUp: false }}
            disabled={load !== "ready" || saving}
            controlClassName={filterControl}
          />
          <textarea ref={editor} aria-label="Notes draft" className={filterControl + " min-h-32"} rows={5} value={draft} maxLength={20000} disabled={saving} onChange={event => { setDraft(event.target.value); setMessage(""); }} />
          <div className="grid grid-cols-2 gap-2">
            <button className={filterControl} disabled={saving || !dirty} onClick={() => void save()}>{saving ? "Saving notes…" : "Save notes"}</button>
            <button className={filterControl} disabled={saving} onClick={() => { setDraft(null); setError(""); setMessage("Notes edit canceled."); }}>Cancel notes</button>
          </div>
          {onHangUp && <button className={filterControl + " border-red-600 text-red-700"} onClick={onHangUp}>Hang up call</button>}
        </>}
    </>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function SingleLeadCall({ leadId, voiceProvider = "twilio", recording = "off", currentUserId }: { currentUserId?: string; leadId: string; voiceProvider?: "twilio" | "telnyx" | "invalid"; recording?: RecordingMode }) {
  const { snapshot: voice, controller } = useBrowserDialer(voiceProvider);
  const [lead, setLead] = useState<Lead | null>(null);
  const [ownedNumbers, setOwnedNumbers] = useState<Array<{ sid: string; phoneNumber: string }>>([]);
  const [callerIdSid, setCallerIdSid] = useState("");
  const [callerLabel, setCallerLabel] = useState("");
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState("");
  const [status, setStatus] = useState("loading");
  const [stage, setStage] = useState("");
  const [reserved, setReserved] = useState(false);
  const [reload, setReload] = useState(0);
  const [settleEpoch, setSettleEpoch] = useState(0);
  const placing = useRef(false);
  const version = useRef(0);
  const shown = useRef<string | null>(null);
  const wasSettled = useRef(false);
  const reloadedFor = useRef(0);
  const settled = !voice.locked || voice.phase === "wrapup";

  useEffect(() => {
    try { sessionStorage.removeItem("crm.placeLead"); } catch { /* a leftover flag must not dial */ }
  }, []);

  useEffect(() => {
    if (settled && !wasSettled.current) setSettleEpoch(value => value + 1);
    wasSettled.current = settled;
  }, [settled]);

  // A `reserved` read can predate this browser's own hold settling. Re-read once
  // per settle; another owner's lease stays reserved and is never touched here.
  useEffect(() => {
    if (!reserved || settleEpoch === 0 || reloadedFor.current === settleEpoch) return;
    reloadedFor.current = settleEpoch;
    setReload(value => value + 1);
  }, [reserved, settleEpoch]);

  useEffect(() => {
    const current = ++version.current;
    let active = true;
    const quiet = reload > 0 && shown.current === leadId;
    if (!quiet) { setStatus("loading"); setError(""); setBlocked(""); setLead(null); setReserved(false); shown.current = null; }
    void (async () => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 12000);
      try {
        const res = await fetch(`/api/dialer/leads/${encodeURIComponent(leadId)}`, { cache: "no-store", signal: abort.signal });
        const data = await res.json();
        if (!active || current !== version.current) return;
        if (quiet && (!res.ok || data?.lead?.id !== leadId)) return;
        if (!res.ok) { setError(typeof data?.error === "string" ? data.error : "This lead is not available to you."); setStatus("error"); return; }
        if (data?.lead?.id !== leadId) { setError("The server returned a different lead. This one was not loaded."); setStatus("error"); return; }
        const inventory: Array<{ sid: string; phoneNumber: string }> = Array.isArray(data.numbers) ? data.numbers.flatMap((item: { sid?: unknown; phoneNumber?: unknown }) => typeof item?.sid === "string" && typeof item.phoneNumber === "string" ? [{ sid: item.sid, phoneNumber: item.phoneNumber }] : []) : [];
        const recommended = data.caller && typeof data.caller.sid === "string" ? inventory.find(item => item.sid === data.caller.sid) : undefined;
        let saved: string | null = null;
        try { saved = sessionStorage.getItem(`crm.callerOverride.${leadId}`); } catch { saved = null; }
        const selected = (saved ? inventory.find(item => item.sid === saved) : undefined) ?? recommended;
        setOwnedNumbers(inventory); setCallerIdSid(selected?.sid ?? ""); setCallerLabel(selected?.phoneNumber ?? "");
        setLead(data.lead); setBlocked(typeof data.message === "string" ? data.message : ""); setReserved(data.reason === "reserved"); setStatus("ready");
        shown.current = leadId;
      } catch (e) {
        if (!active || current !== version.current || quiet) return;
        setError(e instanceof Error && e.name === "AbortError" ? "Could not load this lead. Please retry." : e instanceof Error ? e.message : "Could not load this lead. Please retry.");
        setStatus("error");
      } finally { clearTimeout(timer); }
    })();
    return () => { active = false; };
  }, [leadId, reload]);

  async function place() {
    const dialer = controller.current;
    if (!dialer || !lead || placing.current || blocked) return;
    if (!callerIdSid) { setError("No owned caller number is available."); setStatus("error"); return; }
    placing.current = true;
    dialer.unlockAudio();
    try {
      setStage("Checking previous call…"); setError("");
      const idle = () => dialer.snapshot.phase !== "recovering" && !dialer.snapshot.checking;
      if (!idle()) await new Promise<void>((resolve) => {
        let stop = () => {};
        const timer = setTimeout(finish, 12000);
        stop = dialer.subscribe(() => { if (idle()) finish(); });
        if (idle()) finish();
        function finish() { clearTimeout(timer); stop(); resolve(); }
      });
      if (dialer.snapshot.phase === "wrapup") dialer.wrapUp();
      if (dialer.snapshot.locked) {
        if (!dialer.snapshot.error && dialer.snapshot.phase !== "reconciling" && dialer.snapshot.phase !== "wrapup") {
          setError("A previous call is still open. Use Check server status, then retry Call. Prepare stays unavailable until that call is finished.");
        }
        setStatus("error");
        return;
      }
      if (!dialer.snapshot.ready) {
        setStage("Preparing microphone…");
        await dialer.prepare();
        if (!dialer.snapshot.ready) {
          if (!dialer.snapshot.error) setError("Calling unavailable. Check microphone permission, HTTPS and server configuration.");
          setStatus("error");
          return;
        }
      }
      if (dialer.snapshot.locked) {
        if (!dialer.snapshot.error && dialer.snapshot.phase !== "reconciling" && dialer.snapshot.phase !== "wrapup") {
          setError("A previous call is still open. Use Check server status, then retry Call.");
        }
        setStatus("error");
        return;
      }
      setStage("Connecting…");
      await dialer.start(lead.id, callerIdSid);
      if (!dialer.snapshot.locked && !dialer.snapshot.hasCall) {
        setError(dialer.snapshot.error || "The call did not start. Retry Call, or use Check server status if a previous call is open.");
        setStatus("error");
      }
    } finally { placing.current = false; setStage(""); }
  }

  return <div className="mt-4 min-w-0 space-y-3">
    <p className="text-sm">This page calls one lead. Opening or refreshing this page does not place a call, and it will not load the next lead.</p>
    <p><Link href="/dashboard/dialer" className="inline-flex min-h-11 items-center text-primary">List dialer</Link></p>
    <section className="min-w-0 space-y-2 rounded-xl border border-border p-4">
      <p className="break-words text-sm">{callerLabel ? `Calling from ${callerLabel}` : "No caller number selected."}</p>
      {ownedNumbers.length > 0 && <label className="block text-sm">Change caller number<select className={filterControl} value={callerIdSid} onChange={event => {
        const next = ownedNumbers.find(item => item.sid === event.target.value);
        if (!next) return;
        setCallerIdSid(next.sid); setCallerLabel(next.phoneNumber);
        try { sessionStorage.setItem(`crm.callerOverride.${leadId}`, next.sid); } catch { /* a stored preference is optional */ }
      }}>{ownedNumbers.map(item => <option key={item.sid} value={item.sid}>{item.phoneNumber}</option>)}</select></label>}
    </section>
    <BrowserCallControls voice={voice} controller={controller} disabled={Boolean(stage) || voice.locked} recordable={recording === "on"} />
    {lead && recording === "on" && <CallRecordingControl key={`recording-${lead.id}`} voice={voice} controller={controller} leadId={lead.id} />}
    {(error || blocked) && <p role="alert">{error || blocked}</p>}
    {voice.locked && !voice.error && !voice.hasCall && (voice.phase === "reconciling" || voice.phase === "wrapup") && <p role="alert">{voice.phase === "wrapup" ? "A previous call is finished. Complete wrap-up before calling this lead. Prepare stays unavailable until wrap-up is complete." : voice.recoveryHeld ? "A previous call is still open and the server could not prove it ended. Use End previous call or Check server status. Prepare stays unavailable until that call is finished." : "Checking whether a previous call is still open. Prepare stays unavailable until the server confirms it is finished."}</p>}
    {status === "loading" && <p role="status">Loading this lead…</p>}
    {lead && <section className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-6">
      <h2 className="break-words text-xl font-bold">{lead.businessName}</h2>
      <p className="break-words">{lead.contactName ?? "—"} · {lead.phone ?? "No phone"}</p>
      <button className={filterControl + " mt-3 sm:w-auto"} disabled={Boolean(stage) || !lead.phone || Boolean(blocked) || (voice.locked && voice.phase !== "recovering" && voice.phase !== "wrapup")} onClick={() => void place()}>{stage || `Call ${lead.businessName}`}</button>
    </section>}
    {lead && !currentUserId && <ManualCallNotes key={lead.id} leadId={lead.id} onHangUp={voice.hasCall ? () => controller.current?.hangUp() : undefined} />}
    {lead && currentUserId && <IndividualLeadWorkspace key={`workspace-${lead.id}`} leadId={lead.id} currentUserId={currentUserId} onSaved={() => setReload(value => value + 1)} />}
    {lead && recording !== "off" && <LeadRecordings key={`recordings-${lead.id}`} leadId={lead.id} />}
  </div>;
}
