"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import { BUSINESS_AUTOMATION_LABEL, BUSINESS_NUMBER, MAX_BODY_LENGTH, normalizeRecipient } from "@/lib/sms/business-config";
import type { BusinessMessage, Party } from "@/lib/sms/business-twilio";

export const REFRESH_MS = 15_000;
type Capability = { enabled: boolean; reason?: string };
type Meta = { configured?: boolean; send?: Capability; error?: string };
type SendState = { state: string; error?: string; sid?: string | null; replay?: boolean };

const button = filterControl + " sm:w-auto";
const when = (iso: string) => new Date(iso).toLocaleString();
const byNewest = (a: BusinessMessage, b: BusinessMessage) => a.at !== b.at ? (a.at < b.at ? 1 : -1) : (a.sid < b.sid ? 1 : -1);
const merge = (current: BusinessMessage[], incoming: BusinessMessage[]) => {
  const map = new Map(current.map(m => [m.sid, m]));
  for (const m of incoming) map.set(m.sid, m);
  return [...map.values()].sort(byNewest);
};
const mergeParties = (current: Party[], incoming: Party[]) => {
  const map = new Map(current.map(p => [p.remote, p]));
  for (const p of incoming) { const old = map.get(p.remote); map.set(p.remote, !old || p.lastAt >= old.lastAt ? p : old); }
  return [...map.values()].sort((a, b) => a.lastAt < b.lastAt ? 1 : -1);
};

// Refreshes only issue GETs. Nothing here posts except the confirm button.
function useVisibleInterval(callback: () => void, ms: number) {
  const saved = useRef(callback);
  useEffect(() => { saved.current = callback; });
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === "visible") saved.current(); }, ms);
    return () => clearInterval(id);
  }, [ms]);
}

function Compose({ remote, capability, onSent }: { remote: string; capability: Capability; onSent: () => void }) {
  const [text, setText] = useState("");
  const [review, setReview] = useState<{ requestId: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SendState | null>(null);
  const disabled = !capability.enabled;
  const submit = async () => {
    if (!review || busy) return;
    setBusy(true); setResult(null);
    try {
      const res = await fetch("/api/inbox/business/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: review.requestId, to: remote, body: review.body, confirmed: true }) });
      const data = await res.json().catch(() => null) as SendState | { error?: string } | null;
      const state: SendState = data && "state" in data ? data : { state: "failed", error: (data as { error?: string } | null)?.error ?? `Send failed (${res.status}).` };
      setResult(state);
      if (state.state === "sent") { setText(""); setReview(null); onSent(); }
      else if (state.state === "failed" && !res.ok && !(data && "state" in data)) setReview(null);
      else if (state.state === "unknown" || state.state === "pending") onSent();
    } catch {
      // The browser lost the response: the server may have sent it. Keep the same request id; re-confirming cannot double-send.
      setResult({ state: "unknown", error: "No response received. The message may have been sent. Check history before sending again; confirming again reuses the same request id and cannot send twice." });
    } finally { setBusy(false); }
  };
  const ambiguous = result?.state === "unknown" || result?.state === "pending";
  return <form aria-label="Send text" className="space-y-2" onSubmit={event => event.preventDefault()}>
    <label className="block text-sm font-medium" htmlFor="business-body">Message to {remote}</label>
    <textarea id="business-body" className={filterControl} rows={3} maxLength={MAX_BODY_LENGTH} value={text} disabled={disabled || !!review} onChange={event => setText(event.target.value)} placeholder={disabled ? "Sending unavailable" : "Type a message"} />
    {!review && <button type="button" className={button} disabled={disabled || !text.trim()} onClick={() => { setResult(null); setReview({ requestId: crypto.randomUUID(), body: text }); }}>Review message</button>}
    {disabled && <p className="text-sm text-muted">{capability.reason}</p>}
    {review && <div role="group" aria-label="Confirm send" className="space-y-2 rounded-xl border border-border bg-surface p-3">
      <p className="text-sm font-medium">Confirm: this sends a real text message.</p>
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 text-sm"><dt className="text-muted">From</dt><dd>{BUSINESS_NUMBER}</dd><dt className="text-muted">To</dt><dd>{remote}</dd><dt className="text-muted">Text</dt><dd className="whitespace-pre-wrap break-words">{review.body}</dd></dl>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => void submit()}>{busy ? "Sending…" : ambiguous ? "Re-check this request" : "Confirm and send"}</button>
        {!ambiguous && <button type="button" className={button} disabled={busy} onClick={() => { setReview(null); setResult(null); }}>Cancel</button>}
      </div>
    </div>}
    {result && <p role="alert" className="text-sm">
      {result.state === "sent" ? `Sent${result.sid ? ` (${result.sid})` : ""}.` : result.state === "unknown" || result.state === "pending" ? `Outcome unknown — not retried. ${result.error ?? ""}` : `Not sent. ${result.error ?? ""}`}
    </p>}
  </form>;
}

function Thread({ remote, capability, onBack }: { remote: string; capability: Capability; onBack: () => void }) {
  const [messages, setMessages] = useState<BusinessMessage[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<string | null>(null);
  const first = useRef(true);
  const load = useCallback(async (cursor: string | null, mode: "first" | "older" | "refresh") => {
    try {
      const res = await fetch(`/api/inbox/business/messages?remote=${encodeURIComponent(remote)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => null) as (Meta & { messages?: BusinessMessage[]; next?: string | null }) | null;
      if (!res.ok || !Array.isArray(data?.messages)) throw new Error(data?.error ?? "Could not load messages.");
      setMessages(current => merge(current, data.messages!));
      if (mode !== "refresh" || first.current) setNext(data.next ?? null);
      first.current = false; setLoaded(true); setError(""); setUpdated(new Date().toISOString());
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load messages."); }
  }, [remote]);
  useEffect(() => { first.current = true; setMessages([]); setLoaded(false); setNext(null); void load(null, "first"); }, [load]);
  useVisibleInterval(() => void load(null, "refresh"), REFRESH_MS);
  const ordered = [...messages].reverse();
  return <section aria-label={`Messages with ${remote}`} className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={onBack}>Back to conversations</button>
      <button type="button" className={button} onClick={() => void load(null, "refresh")}>Refresh</button>
    </div>
    <div><h2 className="font-semibold">{remote}</h2><p className="text-sm text-muted">{remote} ⇄ {BUSINESS_NUMBER}{updated ? ` · updated ${when(updated)} (auto-refresh ~15s while visible)` : ""}</p></div>
    {next && <button type="button" className={button} onClick={() => void load(next, "older")}>Load older messages</button>}
    {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={button} onClick={() => void load(null, "refresh")}>Retry</button></div>}
    {!loaded && !error && <p role="status">Loading messages…</p>}
    {loaded && messages.length === 0 && <p>No messages with this number yet.</p>}
    <ol className="space-y-2">
      {ordered.map(m => <li key={m.sid} className={`rounded-xl border border-border p-3 ${m.direction === "outbound" ? "bg-surface ml-4" : "bg-surface mr-4"}`}>
        <p className="text-xs font-medium">{m.direction === "outbound" ? "Sent" : "Received"} · {m.from} → {m.to}</p>
        <p className="whitespace-pre-wrap break-words">{m.body || (m.numMedia ? "" : "(empty message)")}</p>
        {m.numMedia ? <p className="text-sm text-muted">{m.numMedia} attachment{m.numMedia === 1 ? "" : "s"} not shown</p> : null}
        <p className="text-xs text-muted"><time dateTime={m.at}>{when(m.at)}</time> · {m.status}{m.errorCode ? ` · error ${m.errorCode}${m.errorMessage ? `: ${m.errorMessage}` : ""}` : ""} · <span className="break-all">{m.sid}</span></p>
      </li>)}
    </ol>
    <Compose remote={remote} capability={capability} onSent={() => void load(null, "refresh")} />
  </section>;
}

export function BusinessInbox() {
  const [parties, setParties] = useState<Party[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [meta, setMeta] = useState<Meta>({});
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");
  const started = useRef(false);
  const load = useCallback(async (cursor: string | null) => {
    try {
      const res = await fetch(`/api/inbox/business/conversations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => null) as (Meta & { parties?: Party[]; next?: string | null }) | null;
      if (data) setMeta({ configured: data.configured, send: data.send });
      if (!res.ok || !Array.isArray(data?.parties)) throw new Error(data?.error ?? "Could not load the business inbox.");
      setParties(current => current ? mergeParties(current, data.parties!) : data.parties!);
      if (cursor || !started.current) setNext(data.next ?? null);
      started.current = true; setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load the business inbox."); }
  }, []);
  useEffect(() => { void load(null); }, [load]);
  useVisibleInterval(() => { if (!open) void load(null); }, REFRESH_MS);
  const capability: Capability = meta.send ?? { enabled: false, reason: "Sending is unavailable." };
  const openTyped = () => {
    const remote = normalizeRecipient(typed);
    if (!remote || remote === BUSINESS_NUMBER) { setTypedError("Enter a valid number such as +12025550123."); return; }
    setTypedError(""); setOpen(remote);
  };
  return <div className="mt-4 min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-medium">{BUSINESS_NUMBER}</span>
      <span role="status" aria-label="Automation status" className="rounded-full border border-border bg-surface px-2 py-0.5 text-sm">{BUSINESS_AUTOMATION_LABEL}</span>
    </div>
    {meta.configured === false && <p role="note" className="rounded-xl border border-border bg-surface p-3 text-sm">The business line is not configured on the server. History and sending are unavailable.</p>}
    {open ? <Thread remote={open} capability={capability} onBack={() => setOpen(null)} /> : <>
      <form className="flex flex-wrap items-start gap-2" aria-label="New message" onSubmit={event => { event.preventDefault(); openTyped(); }}>
        <label className="sr-only" htmlFor="business-new">New message number</label>
        <input id="business-new" className={filterControl + " sm:w-64"} inputMode="tel" autoComplete="off" placeholder="New message: +1 202 555 0123" value={typed} onChange={event => setTyped(event.target.value)} />
        <button type="submit" className={button}>Open</button>
        {typedError && <p role="alert" className="w-full text-sm">{typedError}</p>}
      </form>
      <button type="button" className={button} onClick={() => void load(null)}>Refresh</button>
      {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={button} onClick={() => void load(null)}>Retry</button></div>}
      {!error && parties === null && <p role="status">Loading conversations…</p>}
      {parties?.length === 0 && <p>No messages on this number yet.</p>}
      <ul className="space-y-2">
        {parties?.map(p => <li key={p.remote}>
          <button type="button" className="w-full min-w-0 break-words rounded-xl border border-border bg-surface p-3 text-left" onClick={() => setOpen(p.remote)}>
            <span className="block font-medium">{p.remote}</span>
            <span className="block truncate text-sm">{p.lastDirection === "outbound" ? "You: " : ""}{p.preview}</span>
            <span className="block text-xs text-muted">{p.lastDirection === "outbound" ? "Last sent" : "Last received"} <time dateTime={p.lastAt}>{when(p.lastAt)}</time> · {p.lastStatus}</span>
          </button>
        </li>)}
      </ul>
      {next && <button type="button" className={button} onClick={() => void load(next)}>Load older activity</button>}
      {parties && <p className="text-xs text-muted">Conversations are built from provider history, newest first{next ? "; older activity exists — load more to see every party" : "; this is all history"}.</p>}
    </>}
  </div>;
}
