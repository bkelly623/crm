"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { InlineLeadWork } from "./inline-lead-work";
import { ContactNameEditor } from "./contact-name-editor";
import { ContactEmailEditor } from "./contact-email-editor";
import { EmailSentMarker } from "@/components/leads/email-sent-marker";
import { SequentialSession } from "./sequential-session";
import { CallerIdSelector } from "@/components/dialer/caller-id-selector";
import Link from "next/link";
import { useBrowserDialer } from "./use-browser-dialer";
import { BrowserCallControls } from "./browser-call-controls";
import { SDR_STATUSES } from "@/lib/leads/constants";
import { REVIEW_SESSION_LIMIT } from "@/lib/leads/review";
import { OrganizerSelect, filterControl } from "@/components/leads/organizer-select";
import { CallRecordingControl } from "./call-recording-control";
import { LeadRecordings } from "@/components/leads/lead-recordings";
import type { RecordingMode } from "@/lib/voice/recording-policy";
interface SmartView { id: string; name: string }
interface Lead { id: string; businessName: string; contactName: string | null; email?: string | null; phone: string | null; sdrStatus: string; industry?: string | null; location?: string | null; website?: string | null }
export function DialerPanel({ smartViews, voiceProvider = "twilio", recording = "off" }: { smartViews: SmartView[]; voiceProvider?: "twilio" | "telnyx" | "invalid"; recording?: RecordingMode }) {
  const { snapshot: voice, controller } = useBrowserDialer(voiceProvider);
  const [callerIdSid, setCallerIdSid] = useState("");
  const session = useRef<SequentialSession | null>(null);
  const [sessionState, setSessionState] = useState({ active: false, error: "" });
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [notesSettled, setNotesSettled] = useState(true);
  const notesSettledRef = useRef(true);
  const onNotesSettled = useCallback((settled: boolean) => { notesSettledRef.current = settled; setNotesSettled(settled); }, []);
  const held = voice.locked || voice.preparing || sessionState.active || editing;
  const [selectedView, setSelectedView] = useState("");
  const [listId, setListId] = useState("");
  const [tagId, setTagId] = useState("");
  const [lead, setLead] = useState<Lead | null>(null);
  const [disposition, setDisposition] = useState("no_contact");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  // Pause/End leaves a server-released call in wrap-up; only explicit Start may release it.
  const settledWrapup = (snapshot: typeof voice) => paused && snapshot.locked && snapshot.phase === "wrapup" && snapshot.terminalProof && !snapshot.readUncertain && !snapshot.hasCall;
  const startHeld = (voice.locked && !settledWrapup(voice)) || voice.preparing || sessionState.active || (editing && !notesSettled);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const reviewed = useRef<string[]>([]);
  const passRef = useRef<{ id: string; version: number; listId: string } | null>(null);
  const bound = useRef<{ listId: string; passId: string; version: number; leadId: string } | null>(null);
  const leadRef = useRef<Lead | null>(null);
  const listRef = useRef("");
  const passOp = useRef(0);
  const notesGuard = useRef<(() => void) | null>(null);
  const nameDirty = useRef(false);
  const emailDirty = useRef(false);
  const resumeAfterName = useRef(false);
  const [nameBlocked, setNameBlocked] = useState(false);
  const [emailBlocked, setEmailBlocked] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const onNameDirty = useCallback((dirty: boolean) => { nameDirty.current = dirty; setNameBlocked(current => current === dirty ? current : dirty); }, []);
  const onNameSaved = useCallback((savedId: string, contactName: string | null) => {
    setLead(current => current && current.id === savedId ? { ...current, contactName } : current);
  }, []);
  const onEmailDirty = useCallback((dirty: boolean) => { emailDirty.current = dirty; setEmailBlocked(current => current === dirty ? current : dirty); }, []);
  const onEmailSaved = useCallback((savedId: string, email: string | null) => {
    setLead(current => current && current.id === savedId ? { ...current, email } : current);
  }, []);
  const selectionVersion = useRef(0);
  const requests = useRef(new Set<AbortController>());
  async function queueRequest(url: string, init: RequestInit = {}) {
    const abort = new AbortController(); requests.current.add(abort);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          const res = await fetch(url, { ...init, cache: "no-store", signal: abort.signal });
          const data = init.method === "PATCH" ? null : await res.json();
          return { res, data };
        })(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("Queue/save request timed out. Check the result before retrying manually.")); }, 12000); }),
      ]);
    } finally { clearTimeout(timer); requests.current.delete(abort); }
  }
  function clearReview() {
    selectionVersion.current += 1; passOp.current += 1;
    passRef.current = null; bound.current = null; leadRef.current = null;
    setLead(null); setStatus("idle"); setError(""); setConfirmRestart(false);
  }
  function releaseNameHold() {
    const resume = resumeAfterName.current;
    resumeAfterName.current = false;
    if (!resume || paused || session.current?.snapshot.active) return;
    leadRef.current = null; setLead(null); bound.current = null;
    void session.current?.start();
  }
  async function next(version: number, mode: "review" | "pass" = "review") {
    if (mode === "review" && reviewed.current.length >= REVIEW_SESSION_LIMIT) { setLead(null); setStatus("limit"); return; }
    const qs = new URLSearchParams();
    if (listId) qs.set("listId", listId);
    if (mode === "pass" && listId) qs.set("pass", "server");
    else {
      if (tagId) qs.set("tagId", tagId);
      if (selectedView) qs.set("smartViewId", selectedView);
      reviewed.current.forEach(id => qs.append("exclude", id));
    }
    const requestedList = listRef.current;
    const { res, data } = await queueRequest(`/api/dialer/next-lead${qs.size ? `?${qs}` : ""}`);
    if (version !== selectionVersion.current || editingRef.current || requestedList !== listRef.current) return;
    if (!res.ok) {
      if ([400, 404].includes(res.status)) { setListId(""); listRef.current = ""; setTagId(""); setSelectedView(""); setLead(null); leadRef.current = null; passRef.current = null; bound.current = null; }
      throw new Error(res.status === 503 && typeof data?.error === "string" ? data.error : "Could not load queue. Check your selection and retry.");
    }
    if (mode === "pass") {
      if (!data.pass?.id || !Number.isInteger(data.pass.version)) throw new Error("List progress is not loaded for this list. Start again explicitly.");
      passRef.current = { id: data.pass.id, version: data.pass.version, listId: requestedList };
      bound.current = data.lead ? { listId: requestedList, passId: data.pass.id, version: data.pass.version, leadId: data.lead.id } : null;
    }
    if (data.exhausted) { setLead(null); leadRef.current = null; setStatus("exhausted"); return null; }
    if (data.heldBack && !data.lead) { setLead(null); leadRef.current = null; setStatus("held-back"); return null; }
    if (data.lead && mode === "review" && reviewed.current.includes(data.lead.id)) throw new Error("Queue returned a reviewed lead. Stop and retry later.");
    const loaded = (data.lead ?? null) as Lead | null;
    leadRef.current = loaded; setLead(loaded); setDisposition(loaded?.sdrStatus ?? "no_contact"); setStatus(loaded ? "ready" : "empty");
    return loaded;
  }
  async function advance(save: boolean) {
    if (editingRef.current || lock.current || controller.current?.snapshot.locked || controller.current?.snapshot.preparing || session.current?.snapshot.active) return; lock.current = true; setBusy(true); setError("");
    const version = selectionVersion.current;
    try {
      if (lead) {
        if (save) {
          const { res } = await queueRequest(`/api/leads/${encodeURIComponent(lead.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdrStatus: disposition }) });
          if (!res.ok) throw new Error("Could not save disposition. Your selection is retained; retry.");
        }
        if (!reviewed.current.includes(lead.id)) reviewed.current.push(lead.id);
        setLead(null);
      }
      if (version !== selectionVersion.current) return;
      setStatus("loading"); await next(version);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load queue. Please retry."); setStatus("error"); }
    finally { lock.current = false; setBusy(false); }
  }
  async function sessionNext(advance: boolean): Promise<string | null> {
    if (nameDirty.current || emailDirty.current) {
      resumeAfterName.current = !paused && Boolean(session.current?.snapshot.active);
      if (controller.current?.snapshot.phase === "wrapup") controller.current.wrapUp();
      throw new Error(nameDirty.current ? "Save or cancel the name before the next lead." : "Save or cancel the email before the next lead.");
    }
    if (editingRef.current) {
      resumeAfterName.current = !paused && Boolean(session.current?.snapshot.active);
      if (controller.current?.snapshot.phase === "wrapup") controller.current.wrapUp();
      throw new Error("Save or close notes before the next lead.");
    }
    if (lock.current) throw new Error("Queue operation already in progress. Start again explicitly.");
    lock.current = true; setBusy(true); setError("");
    const version = selectionVersion.current;
    const requestedList = listRef.current;
    try {
      const current = leadRef.current;
      const pass = passRef.current;
      const backed = Boolean(requestedList && pass && current && bound.current?.listId === requestedList && bound.current.passId === pass.id && bound.current.version === pass.version && bound.current.leadId === current.id);
      if (!requestedList) {
        passRef.current = null; bound.current = null;
        if (!advance && current) return current.id;
      } else if (!advance && backed && current) return current.id;
      else if (!pass || bound.current?.listId !== requestedList) bound.current = null;
      if (advance && current) {
        if (disposition !== current.sdrStatus) {
          const { res } = await queueRequest(`/api/leads/${encodeURIComponent(current.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sdrStatus: disposition }) });
          if (!res.ok) throw new Error("Could not save disposition. Your selection is retained; retry manually.");
        }
        if (!reviewed.current.includes(current.id)) reviewed.current.push(current.id);
        leadRef.current = null;
      }
      if (version !== selectionVersion.current || requestedList !== listRef.current) return null;
      const candidate = await next(version, requestedList ? "pass" : "review");
      return candidate?.id ?? null;
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load queue. Please retry."); setStatus("error"); throw e; }
    finally { lock.current = false; setBusy(false); }
  }
  listRef.current = listId; leadRef.current = lead;
  const latest = useRef({ listId, callerIdSid, sessionNext });
  latest.current = { listId, callerIdSid, sessionNext };
  useEffect(() => {
    if (!controller.current) return;
    const instance = new SequentialSession(controller.current, {
      selection: () => {
        const pass = passRef.current?.listId === listRef.current ? passRef.current : null;
        return { listId: listRef.current, callerIdSid: latest.current.callerIdSid, passId: pass?.id, passVersion: pass?.version };
      },
      available: () => document.visibilityState === "visible" && navigator.onLine,
      next: advance => latest.current.sessionNext(advance),
    });
    session.current = instance;
    const pendingRequests = requests.current;
    const unsubscribe = instance.subscribe(() => setSessionState(instance.snapshot));
    const stop = () => { selectionVersion.current++; instance.stop(instance.snapshot.active ? "Session paused by browser interruption. Start again explicitly." : instance.snapshot.error); };
    // Hiding pauses future calls like Pause; the current call is left untouched.
    const visibility = () => {
      if (document.visibilityState === "visible") return;
      const active = instance.snapshot.active;
      resumeAfterName.current = false; selectionVersion.current++;
      instance.stop(active ? "Session paused while this page was hidden. The current call continues; no new lead is called until you Start session again." : instance.snapshot.error);
      if (active) setPaused(true);
    };
    window.addEventListener("offline", stop); window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      selectionVersion.current++; unsubscribe(); instance.dispose(); session.current = null;
      pendingRequests.forEach(request => request.abort());
      window.removeEventListener("offline", stop); window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [controller]);
  function stopSession() { resumeAfterName.current = false; selectionVersion.current++; session.current?.stop(); setPaused(true); }
  async function skipLead() {
    if (nameDirty.current || emailDirty.current || lock.current) return;
    const current = leadRef.current;
    const pass = passRef.current;
    if (!listRef.current || !pass || pass.listId !== listRef.current) { setError("List progress is not loaded for this list."); return; }
    if (!current || bound.current?.leadId !== current.id) { setError("This lead is not on the current list pass. Reload the list before skipping."); return; }
    if (voice.locked || voice.hasCall) { controller.current?.hangUp("skip"); return; }
    const op = ++passOp.current;
    const version = selectionVersion.current;
    const requestedList = listRef.current;
    lock.current = true; setBusy(true); setError("");
    try {
      const { res, data } = await queueRequest("/api/dialer/list-passes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "skip", listId: requestedList, passId: pass.id, version: pass.version, leadId: current.id }) });
      if (op !== passOp.current || version !== selectionVersion.current || requestedList !== listRef.current) return;
      if (!res.ok) { setError(typeof data?.error === "string" ? data.error : "Could not skip this lead. It stays on the list."); return; }
      if (!reviewed.current.includes(current.id)) reviewed.current.push(current.id);
      if (leadRef.current?.id === current.id) { leadRef.current = null; setLead(null); }
      await next(version, "pass");
    } catch (reason) {
      if (op === passOp.current && version === selectionVersion.current) setError(reason instanceof Error ? reason.message : "Could not skip this lead. It stays on the list.");
    } finally { if (op === passOp.current) { lock.current = false; setBusy(false); } }
  }
  async function restartList() {
    if (lock.current) return;
    const pass = passRef.current;
    if (!listRef.current || !pass || pass.listId !== listRef.current) { setError("List progress is not loaded for this list."); return; }
    if (voice.locked || voice.hasCall || session.current?.snapshot.active) { setError("Finish the current call before restarting the list."); return; }
    const op = ++passOp.current;
    const version = selectionVersion.current;
    const requestedList = listRef.current;
    lock.current = true; setBusy(true); setError("");
    try {
      if (controller.current?.snapshot.phase === "wrapup") controller.current.wrapUp();
      if (controller.current?.snapshot.locked || session.current?.snapshot.active) throw new Error("Finish the current call before restarting the list.");
      const { res, data } = await queueRequest("/api/dialer/list-passes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restart", listId: requestedList, passId: pass.id, version: pass.version, confirm: true }) });
      if (op !== passOp.current || version !== selectionVersion.current || requestedList !== listRef.current) return;
      if (!res.ok) { setError(typeof data?.error === "string" ? data.error : "Could not restart the list."); return; }
      if (!data.pass?.id || !Number.isInteger(data.pass.version)) throw new Error("Could not restart the list.");
      if (session.current?.resetPass(data.pass.id, data.pass.version) === false) throw new Error("Could not restart the list. The previous pass is unchanged.");
      passRef.current = { id: data.pass.id, version: data.pass.version, listId: requestedList };
      reviewed.current = []; bound.current = null; leadRef.current = null;
      setConfirmRestart(false); setLead(null); setStatus("idle");
      await next(version, "pass");
    } catch (reason) {
      if (op === passOp.current && version === selectionVersion.current) setError(reason instanceof Error ? reason.message : "Could not restart the list.");
    } finally { if (op === passOp.current) { lock.current = false; setBusy(false); } }
  }
  function leave(endCall: boolean) {
    const href = pendingLeave;
    notesGuard.current?.(); notesGuard.current = null;
    editingRef.current = false; nameDirty.current = false; emailDirty.current = false; setNameBlocked(false); setEmailBlocked(false); setEditing(false); setPendingLeave(null);
    if (endCall) endSession();
    if (href) window.location.assign(href);
  }
  async function startNamedSession() {
    if (lock.current || !listRef.current || !callerIdSid || session.current?.snapshot.active) return;
    if (editingRef.current && !notesSettledRef.current) return;
    const dialer = controller.current;
    if (dialer?.snapshot.locked) {
      if (!settledWrapup(dialer.snapshot)) return;
      dialer.wrapUp();
      if (dialer.snapshot.locked) return;
    }
    if (editingRef.current) { editingRef.current = false; setEditing(false); }
    dialer?.unlockAudio();
    setPaused(false);
    const version = selectionVersion.current;
    const requestedList = listRef.current;
    const pass = passRef.current;
    const current = leadRef.current;
    const backed = Boolean(pass && current && bound.current?.listId === requestedList && bound.current.passId === pass.id && bound.current.version === pass.version && bound.current.leadId === current.id);
    if (!backed) {
      lock.current = true; setBusy(true); setError("");
      try {
        const loaded = await next(version, "pass");
        if (version !== selectionVersion.current || requestedList !== listRef.current) return;
        if (!loaded || !passRef.current) return;
      } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load queue. Please retry."); setStatus("error"); return; }
      finally { lock.current = false; setBusy(false); }
    }
    if (bound.current?.listId !== listRef.current || !passRef.current) { setError("List progress is not loaded for this list. Start again explicitly."); return; }
    void session.current?.start();
  }
  function endSession() {
    // Revoke pending work synchronously before audio teardown can emit events.
    stopSession();
    const dialer = controller.current;
    if (dialer?.snapshot.locked && (dialer.snapshot.hasCall || dialer.snapshot.phase !== "wrapup")) dialer.hangUp();
  }
  const liveCall = voice.locked || voice.hasCall;
  return <div className="mt-4 min-w-0 space-y-3">
    {pendingLeave && <div role="dialog" aria-label="Leave this page" className="sticky top-0 z-20 space-y-2 rounded-xl border border-border bg-surface p-3">
      <p>{liveCall ? "Leaving now ends the current call." : "You have unsaved notes or a follow-up draft."}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button className={filterControl} onClick={() => setPendingLeave(null)}>{liveCall ? "Stay on call" : "Stay on this page"}</button>
        {liveCall ? <button className={filterControl} onClick={() => leave(true)}>End call and leave</button> : <button className={filterControl} onClick={() => leave(false)}>Discard drafts and leave</button>}
      </div>
    </div>}
    <OrganizerSelect kind="lists" value={listId} disabled={busy || held} onChange={value => { if (!controller.current?.snapshot.locked && !session.current?.snapshot.active) { setListId(value); clearReview(); } }} />
    <CallerIdSelector disabled={held || busy} onVerifiedChange={setCallerIdSid} />
    <div className="sticky top-0 z-10 rounded-xl bg-surface p-2" data-inline-call-toolbar>
    <div className="grid grid-cols-[2fr_1fr_1fr] gap-2">
      <button className={filterControl} disabled={startHeld || busy || !listId || !callerIdSid || status === "limit"} onClick={() => void startNamedSession()}>Start session</button>
      <button className={filterControl} onClick={stopSession}>Pause</button>
      <button className={filterControl} onClick={endSession}>End session</button>
    </div>
    {editing && voice.hasCall && <div className="mt-2 grid grid-cols-2 gap-2">
      <button className={filterControl} aria-pressed={voice.muted} onClick={() => controller.current?.mute()}>{voice.muted ? "Unmute current call" : "Mute current call"}</button>
      <button className={filterControl + " text-red-700"} onClick={() => controller.current?.hangUp()}>Hang up current call</button>
    </div>}
    </div>
    <p className="text-sm">Start session prepares your microphone and calls the first lead. Then call this list one at a time with no added inter-call delay: the next call starts as soon as both call legs are confirmed ended, the server releases the hold, and any edited disposition is saved. Hang up ends this call and keeps the session going after server confirmation. Pause stops future calls without hanging up; End session stops future calls and hangs up current audio. Pause before the call ends if you need time for notes or wrap-up.</p>
    {paused && <p role="status">Session paused. Finish any held call and wrap-up, then explicitly Start session. Use Next Lead to skip an already attempted lead.</p>}
    {sessionState.error && !(voice.error.startsWith("Call state uncertain") && sessionState.error.startsWith("Session paused. Resolve the call/audio error")) && !(voice.error.startsWith("The call did not start") && sessionState.error.startsWith("The call did not start")) && <p role="alert">{sessionState.error}</p>}
    <BrowserCallControls voice={voice} controller={controller} disabled={busy || sessionState.active} sessionActive={sessionState.active} recordable={recording === "on"} />
    {!sessionState.active && <details className="rounded-xl border border-border bg-surface p-3">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">Advanced filters &amp; manual review</summary>
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">

      <OrganizerSelect kind="tags" value={tagId} disabled={busy || held} onChange={value => { if (!controller.current?.snapshot.locked) { setTagId(value); clearReview(); } }} />
      <label className="block text-sm">SmartView<select className={filterControl} value={selectedView} disabled={busy || held} onChange={e => { setSelectedView(e.target.value); clearReview(); }}>
        <option value="">No saved filter</option>{smartViews.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
      </select></label>
    </div>
    <div className="grid grid-cols-[2fr_1fr_1fr] gap-2">
      <button className={filterControl + " sm:w-auto"} disabled={held || busy || status === "limit"} onClick={() => { setPaused(false); void advance(false); }}>{lead ? "Next Lead" : "Load Lead"}</button>
      {paused && <button className={filterControl} disabled={held || busy} onClick={() => setPaused(false)}>Resume</button>}
    </div>
    </details>}
    <p className="text-sm text-amber-800">Calling unavailable until mic and server authorization succeed. Eligible authorized leads only; one-hour call limit. {recording === "on" ? "Recording only by the Record button; phone-app fallback disabled." : "Recording and phone-app fallback disabled."}</p>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Loading…</p>}
    {status === "empty" && <p role="status">No eligible unreviewed leads in this selection.</p>}
    {status === "exhausted" && <div role="dialog" aria-label="Restart list" className="space-y-2">
      <p role="status">This list pass is finished. Every visited number stays done until you confirm a new pass.</p>
      {!confirmRestart && <button className={filterControl} disabled={liveCall} onClick={() => setConfirmRestart(true)}>Restart list</button>}
      {confirmRestart && <div className="grid grid-cols-2 gap-2">
        <button className={filterControl} disabled={liveCall} onClick={() => void restartList()}>Confirm restart</button>
        <button className={filterControl} onClick={() => setConfirmRestart(false)}>Cancel restart</button>
      </div>}
    </div>}
    {status === "held-back" && <p role="status">Some numbers are still unfinished but not callable right now. This is not the end of the list, and refresh will not restart it.</p>}
    {status === "limit" && <p role="status">Review session limit reached. Reload the page to explicitly start a new session.</p>}
    {!lead && status === "idle" && <p>Load lists and numbers, choose a named list and caller ID, then Start session. Advanced filters are optional.</p>}
    {lead && <section className="min-w-0 rounded-xl border border-border bg-surface p-4 sm:p-6">
      <h2 className="break-words text-xl font-bold">{lead.businessName}</h2>
      <p className="break-words">{lead.phone ?? "No phone"}</p>
      <ContactNameEditor leadId={lead.id} contactName={lead.contactName} onDirty={onNameDirty} onSaved={onNameSaved} onSettled={releaseNameHold} />
      <ContactEmailEditor leadId={lead.id} email={lead.email ?? null} onDirty={onEmailDirty} onSaved={onEmailSaved} onSettled={releaseNameHold} />
      <EmailSentMarker key={lead.id} leadId={lead.id} loadOnMount={false} />
      {listId && <button className={filterControl + " mt-3"} disabled={nameBlocked || emailBlocked || busy} onClick={() => void skipLead()}>{liveCall ? "Skip & next" : "Skip"}</button>}
      {nameBlocked && <p role="status">Save or cancel the name before skipping or leaving this lead.</p>}
      {emailBlocked && <p role="status">Save or cancel the email before skipping or leaving this lead.</p>}
      {recording === "on" && <div className="mt-3"><CallRecordingControl key={`recording-${lead.id}`} voice={voice} controller={controller} leadId={lead.id} /></div>}
      <section aria-label="Caller context" className="mt-3 min-w-0 text-sm">
        <dl className="space-y-2">
          {([["Industry", lead.industry], ["Location", lead.location], ["Website", lead.website]] as const).map(([label, value]) => <div key={label}>
            <dt className="font-medium">{label}</dt>
            <dd className="[overflow-wrap:anywhere]">{value || "Not provided"}</dd>
          </div>)}
        </dl>
      </section>
      {recording !== "off" && <div className="mt-3"><LeadRecordings key={`recordings-${lead.id}`} leadId={lead.id} /></div>}
      {!sessionState.active && <button className={filterControl + " mt-3 sm:w-auto"} disabled={held || busy || paused || !voice.ready || !callerIdSid || !lead.phone} onClick={() => { if (!lock.current) void controller.current?.start(lead.id, callerIdSid); }}>Call</button>}
      {!editing && <button className={filterControl + " mt-3"} disabled={busy} onClick={() => { if (lock.current) return; onNotesSettled(true); editingRef.current = true; setEditing(true); }}>Notes &amp; follow-up</button>}
      {editing && <InlineLeadWork key={`notes-${lead.id}`} leadId={lead.id} disarmRef={notesGuard} onLeave={setPendingLeave} onSettled={onNotesSettled} onClose={() => { editingRef.current = false; setEditing(false); releaseNameHold(); }} />}
      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <label>Disposition<select className={filterControl} value={disposition} disabled={busy} onChange={e => setDisposition(e.target.value)}>{SDR_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
        {!sessionState.active && <button className={filterControl} onClick={() => void advance(true)} disabled={held || paused || busy}>Save &amp; Next</button>}
        {held ? <span className={filterControl + " opacity-50"} aria-disabled="true">Open Lead — held during call</span> : <Link className={filterControl} href={`/dashboard/leads/${lead.id}`}>Open Lead</Link>}
      </div>
    </section>}
  </div>;
}
