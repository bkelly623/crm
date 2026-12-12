"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { pendingSchema, type PendingRequest } from "@/lib/assistant/requests";
import { AssistantRequest } from "./assistant-request";
import { MessageSquare, Minus, Send } from "lucide-react";

type Message = { id: string; role: "user" | "assistant"; text: string; status: string };
type Feed = { connected: boolean; messages: Message[]; pending?: PendingRequest | null; blocked?:boolean };
function feed(value: unknown): Feed {
  if (!value || typeof value !== "object") throw new Error("Invalid chat response");
  const data = value as Partial<Feed>;
  if (typeof data.connected !== "boolean" || !Array.isArray(data.messages) || !data.messages.every(m => m && typeof m.id === "string" && ["user", "assistant"].includes(m.role) && typeof m.text === "string" && typeof m.status === "string")) throw new Error("Invalid chat response");
  if (data.pending != null && !pendingSchema.safeParse(data.pending).success) throw new Error("Invalid chat request");
  return data as Feed;
}

// Deliberately independent of the call provider, routing and browser audio APIs.
export function AssistantChat() {
  const page = usePathname();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [connected, setConnected] = useState(false);
  const [pending,setPending]=useState<PendingRequest|null>(null);
  const [blocked,setBlocked]=useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const mounted = useRef(true);
  const sendLock = useRef(false);
  const submission = useRef<{ text: string; id: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const accept = useCallback((data: Feed) => { setMessages(data.messages); setConnected(data.connected); setPending(data.pending??null);setBlocked(!!data.blocked); }, []);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const revision = ++sequence.current;
    try {
      const response = await fetch("/api/assistant/messages", { cache: "no-store", signal: signal ?? AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error("Chat unavailable");
      const data = feed(await response.json());
      if (mounted.current && revision === sequence.current) { accept(data); setError(""); }
    } catch {
      if (mounted.current && !signal?.aborted && revision === sequence.current) { setConnected(false); setError("Chat connection unavailable. Your call is unchanged. Retry shortly."); }
    }
  }, [accept]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => { if (!sendLock.current) void refresh(); }, 3000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [open, refresh]);
  async function send() {
    const text = draft.trim();
    if (!text || sendLock.current || text.length > 6000) return;
    sendLock.current = true; setSending(true); setError(""); ++sequence.current;
    if (submission.current?.text !== text) submission.current = { text, id: crypto.randomUUID() };
    try {
      const response = await fetch("/api/assistant/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, requestId: submission.current.id, page }), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error("Message was not confirmed");
      const data = feed(await response.json());
      if (mounted.current) { accept(data); setDraft(current => current.trim() === text ? "" : current); submission.current = null; }
    } catch {
      if (mounted.current) setError("Delivery not confirmed. Your text is saved here; retry uses the same message ID to prevent duplicates.");
    } finally { sendLock.current = false; if (mounted.current) setSending(false); }
  }
  return <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-3 z-50 sm:right-5">
    {open && <section aria-label="Hermes chat" className="mb-3 flex h-[min(65dvh,36rem)] w-[min(26rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-slate-300 bg-white text-slate-950 shadow-xl">
      <header className="flex shrink-0 items-center justify-between border-b px-4 py-3">
        <div><h2 className="font-semibold">Hermes</h2><p className="text-xs text-slate-600" role="status">{connected ? "Connected to Hermes" : "Hermes offline · messages stay queued"}</p></div>
        <button type="button" aria-label="Minimize chat" onClick={() => setOpen(false)} className="min-h-11 min-w-11 rounded-lg border"><Minus className="mx-auto h-5 w-5" /></button>
      </header>
      <div role="log" aria-label="Conversation" aria-live="polite" className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4">
        <p className="text-xs text-slate-500">CRM conversation · shared Hermes profile and onboarding workflow</p>
        {blocked && <p role="alert" className="text-sm text-red-800">Execution was interrupted. Held for reconciliation to prevent duplicate calls or purchases.</p>}
        {!messages.length && <p className="text-sm text-slate-600">Message Hermes here without leaving your call. Start with “We’re onboarding [business].”</p>}
        {messages.map(message => <article key={message.id} className={message.role === "user" ? "ml-6 rounded-lg bg-slate-100 p-3" : "mr-3 rounded-lg border border-slate-200 p-3"}><p className="mb-1 text-xs font-semibold">{message.role === "user" ? "You" : "Hermes"}</p><p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{message.text}</p>{message.role === "user" && ["queued", "running", "uncertain", "error"].includes(message.status) && <p className="mt-2 text-xs text-slate-600">{message.status === "running" ? "Hermes is working…" : message.status === "uncertain" ? "Outcome uncertain—held, not retried." : message.status === "error" ? "Hermes could not complete this message." : "Queued for Hermes…"}</p>}</article>)}
        {pending && <AssistantRequest key={pending.id} request={pending} onDone={()=>{setPending(null);void refresh();}} />}
      </div>
      {error && <p role="alert" className="border-t px-4 py-2 text-sm text-red-800">{error}</p>}
      <form onSubmit={event => { event.preventDefault(); void send(); }} className="shrink-0 border-t p-3">
        <label htmlFor="hermes-message" className="sr-only">Message Hermes</label>
        <textarea id="hermes-message" value={draft} onChange={event => setDraft(event.target.value)} rows={3} maxLength={6000} placeholder="Message Hermes…" className="w-full resize-none rounded-lg border border-slate-300 p-3 text-base focus:outline-2 focus:outline-blue-600" />
        <button type="submit" disabled={!draft.trim() || sending} aria-label="Send message" className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" />{sending ? "Sending…" : "Send"}</button>
      </form>
    </section>}
    {!open && <button type="button" aria-label="Chat with Hermes" aria-expanded={false} onClick={() => setOpen(true)} className="flex min-h-12 items-center gap-2 rounded-full border border-white/20 bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-lg"><MessageSquare className="h-5 w-5" />Hermes</button>}
  </div>;
}
