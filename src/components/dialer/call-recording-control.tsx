"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { BrowserDialer } from "./browser-dialer";
import { filterControl } from "@/components/leads/organizer-select";
import { recordingCommandStates, type RecordingView } from "@/lib/voice/recording-policy";

type State = RecordingView["state"];
const button = filterControl + " min-h-[48px]";
const RECHECK_MS = 5_000;

async function send(intentId: string, leadId: string, init?: { action: "start" | "stop" }): Promise<State> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 12000);
  try {
    const path = `/api/dialer/intents/${encodeURIComponent(intentId)}/recording`;
    const response = init
      ? await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", signal: abort.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify(init.action === "start" ? { action: "start", leadId, consentAcknowledged: true } : { action: "stop", leadId }) })
      : await fetch(`${path}?leadId=${encodeURIComponent(leadId)}`, { credentials: "same-origin", cache: "no-store", signal: abort.signal });
    const body = await response.json().catch(() => null);
    const state = body?.recording?.state;
    if (!response.ok || !(state === "none" || recordingCommandStates.includes(state))) throw new Error(typeof body?.error === "string" ? body.error : "Recording state not confirmed");
    return state;
  } finally { clearTimeout(timer); }
}

// Mounted per call. Nothing here starts a recording without the operator's
// consent acknowledgment and an explicit Start recording press.
function RecordingCommands({ intentId, leadId, live }: { intentId: string; leadId: string; live: boolean }) {
  const [state, setState] = useState<State>("none");
  const [consentOpen, setConsentOpen] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inflight = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!live) return;
    send(intentId, leadId).then(next => { if (alive.current && !inflight.current) setState(next); }).catch(() => { /* Record stays available; the server is idempotent */ });
  }, [intentId, leadId, live]);
  // A starting/stopping row seen from another tab or a lost request is re-read
  // (GET only) until the server confirms or marks it uncertain.
  const [recheck, setRecheck] = useState(0);
  useEffect(() => {
    if (!live || pending || (state !== "starting" && state !== "stopping")) return;
    const timer = setTimeout(() => {
      send(intentId, leadId).then(next => { if (alive.current && !inflight.current) setState(next); })
        .catch(() => {}).finally(() => { if (alive.current) setRecheck(n => n + 1); });
    }, RECHECK_MS);
    return () => clearTimeout(timer);
  }, [intentId, leadId, live, pending, state, recheck]);
  async function run(action: "start" | "stop") {
    if (inflight.current || !live) return;
    if (action === "start" && !agreed) return;
    inflight.current = true; setPending(true); setError("");
    try {
      const next = await send(intentId, leadId, { action });
      if (alive.current) { setState(next); setConsentOpen(false); }
    } catch (reason) {
      if (alive.current) setError(action === "start"
        ? `${reason instanceof Error ? reason.message : "Recording start not confirmed"}. Retry does not create a second recording.`
        : "Stop not confirmed. Retry stop; the recording also ends when the call ends.");
    } finally { inflight.current = false; if (alive.current) setPending(false); }
  }
  const stop = live && (state === "recording" || state === "start_uncertain" || state === "stop_uncertain");
  return <>
    {state === "none" && !consentOpen && <button className={button} disabled={!live || pending} onClick={() => { setAgreed(false); setConsentOpen(true); }}>Record call</button>}
    {state === "none" && consentOpen && <div role="group" aria-label="Recording consent" className="space-y-2">
      <label className="flex min-h-11 items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={agreed} disabled={pending} onChange={event => setAgreed(event.target.checked)} />
        <span>I asked, and the recipient agreed to be recorded on this call.</span>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <button className={button} disabled={!agreed || !live || pending} onClick={() => void run("start")}>{pending ? "Starting recording…" : "Start recording"}</button>
        <button className={button} disabled={pending} onClick={() => { setConsentOpen(false); setAgreed(false); }}>Cancel</button>
      </div>
    </div>}
    {state === "starting" && <p role="status">Starting recording…</p>}
    {state === "recording" && <p role="status">{live ? "Recording both sides of this call." : "Recording ended with the call."}</p>}
    {state === "start_uncertain" && <>
      <p role="alert">Recording start was not confirmed. It may be recording.</p>
      {live && <button className={button} disabled={pending} onClick={() => void run("start")}>Retry start</button>}
    </>}
    {state === "start_rejected" && <p role="status">Recording did not start. This call is not being recorded.</p>}
    {state === "stopping" && <p role="status">Stopping recording…</p>}
    {state === "stop_uncertain" && <p role="alert">Stop was not confirmed.</p>}
    {state === "stopped" && <p role="status">Recording stopped.</p>}
    {stop && <button className={button + " border-red-600 text-red-700"} disabled={pending} onClick={() => void run("stop")}>{state === "stop_uncertain" ? "Retry stop" : "Stop recording"}</button>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export function CallRecordingControl({ voice, controller, leadId }: { voice: BrowserDialer["snapshot"]; controller: RefObject<BrowserDialer | null>; leadId: string }) {
  const connected = voice.phase === "connected" ? controller.current?.connectedIntent : undefined;
  const live = connected && connected.leadId === leadId ? connected.id : null;
  const [held, setHeld] = useState<string | null>(null);
  // Keep the last call's recording state visible until wrap-up releases it.
  useEffect(() => { if (live) setHeld(live); else if (!voice.locked) setHeld(null); }, [live, voice.locked]);
  const intentId = live ?? held;
  return <section aria-label="Call recording" className="min-w-0 space-y-2 rounded-xl border border-border bg-surface p-4">
    <h3 className="font-semibold">Recording</h3>
    <p className="text-sm">Off unless you press Record after the recipient agrees. Kept only if the recipient stays connected for more than 60 seconds; otherwise it is deleted, including the provider copy.</p>
    {intentId
      ? <RecordingCommands key={intentId} intentId={intentId} leadId={leadId} live={live === intentId} />
      : <button className={button} disabled>Record call</button>}
  </section>;
}
