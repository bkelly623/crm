"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import type { ConversationRow, MessageRow } from "@/lib/sms/inbox";

type Cursor = { at: string; id: string } | null;
const qs = (cursor: Cursor) => cursor ? `?beforeAt=${encodeURIComponent(cursor.at)}&beforeId=${encodeURIComponent(cursor.id)}` : "";
const who = (c: ConversationRow) => c.linkState === "linked" ? (c.businessName ?? c.remoteNumber) : c.remoteNumber;
const linkNote = (c: ConversationRow) => c.linkState === "ambiguous" ? "Matches more than one lead — not linked" : c.linkState === "unlinked" ? "Unknown number — not linked to a lead" : c.contactName ?? "";

function Thread({ conversation, onBack, onRead }: { conversation: ConversationRow; onBack: () => void; onRead: (id: string) => void }) {
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [next, setNext] = useState<Cursor>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [reply, setReply] = useState<{ enabled: boolean; reason?: string } | null>(null);
  const load = useCallback(async (cursor: Cursor) => {
    setError("");
    try {
      const res = await fetch(`/api/inbox/conversations/${encodeURIComponent(conversation.id)}${qs(cursor)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null) as { messages?: MessageRow[]; next?: Cursor; reply?: { enabled: boolean; reason?: string }; error?: string } | null;
      if (!res.ok || !Array.isArray(data?.messages)) throw new Error(data?.error ?? "Could not load messages.");
      setMessages(current => cursor ? [...current, ...data.messages!.filter(m => !current.some(c => c.id === m.id))] : data.messages!);
      setNext(data.next ?? null); setReply(data.reply ?? null); setLoaded(true);
      const newest = cursor ? null : data.messages[0];
      if (newest && data.messages.some(m => !m.read)) {
        const read = await fetch(`/api/inbox/conversations/${encodeURIComponent(conversation.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "read", upTo: newest.receivedAt }) });
        if (read.ok) onRead(conversation.id);
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load messages."); }
  }, [conversation.id, onRead]);
  useEffect(() => { void load(null); }, [load]);
  const ordered = [...messages].reverse();
  return <section aria-label={`Messages with ${who(conversation)}`} className="space-y-3">
    <button type="button" className={filterControl + " sm:w-auto"} onClick={onBack}>Back to conversations</button>
    <div>
      <h2 className="font-semibold">{who(conversation)}</h2>
      <p className="text-sm text-muted">{conversation.remoteNumber} → {conversation.ownedNumber}{linkNote(conversation) ? ` · ${linkNote(conversation)}` : ""}</p>
      {conversation.leadId ? <Link className="inline-flex min-h-11 items-center text-primary" href={`/dashboard/leads/${conversation.leadId}`}>Open lead</Link> : null}
      {conversation.consent === "opted_out" ? <p className="text-sm font-medium">This contact texted STOP.</p> : null}
    </div>
    {next && <button type="button" className={filterControl + " sm:w-auto"} onClick={() => void load(next)}>Load older messages</button>}
    {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={filterControl + " sm:w-auto"} onClick={() => void load(null)}>Retry</button></div>}
    {!loaded && !error && <p role="status">Loading messages…</p>}
    <ol className="space-y-2">
      {ordered.map(m => <li key={m.id} className="rounded-xl border border-border bg-surface p-3">
        <p className="whitespace-pre-wrap break-words">{m.body || (m.mediaCount ? "" : "(empty message)")}</p>
        {m.mediaCount ? <p className="text-sm text-muted">{m.mediaCount} attachment{m.mediaCount === 1 ? "" : "s"} not shown</p> : null}
        <p className="text-xs text-muted">Received <time dateTime={m.receivedAt}>{new Date(m.receivedAt).toLocaleString()}</time></p>
      </li>)}
    </ol>
    <form aria-label="Reply" className="space-y-2" onSubmit={event => event.preventDefault()}>
      <textarea aria-label="Reply text" className={filterControl} disabled placeholder="Replies are not available" />
      <button type="submit" className={filterControl + " sm:w-auto"} disabled>Send reply</button>
      <p className="text-sm text-muted">{conversation.consent === "opted_out" ? "This contact texted STOP. Replies are blocked." : reply?.reason ?? "Replies are not enabled yet."}</p>
    </form>
  </section>;
}

export function InboxView() {
  const [rows, setRows] = useState<ConversationRow[] | null>(null);
  const [next, setNext] = useState<Cursor>(null);
  const [unread, setUnread] = useState(0);
  const [receiving, setReceiving] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<ConversationRow | null>(null);
  const load = useCallback(async (cursor: Cursor) => {
    setError("");
    try {
      const res = await fetch(`/api/inbox/conversations${qs(cursor)}`, { cache: "no-store" });
      const data = await res.json().catch(() => null) as { conversations?: ConversationRow[]; next?: Cursor; unread?: number; receiving?: boolean; error?: string } | null;
      if (typeof data?.receiving === "boolean") setReceiving(data.receiving);
      if (!res.ok || !Array.isArray(data?.conversations)) throw new Error(data?.error ?? "Could not load the inbox.");
      setRows(current => cursor && current ? [...current, ...data.conversations!.filter(c => !current.some(r => r.id === c.id))] : data.conversations!);
      setNext(data.next ?? null); setUnread(data.unread ?? 0);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load the inbox."); }
  }, []);
  useEffect(() => { void load(null); }, [load]);
  const onRead = useCallback((id: string) => {
    setRows(current => current?.map(row => {
      if (row.id !== id) return row;
      setUnread(total => Math.max(0, total - row.unread));
      return { ...row, unread: 0 };
    }) ?? null);
  }, []);
  return <div className="mt-4 min-w-0 space-y-3">
    {receiving === false && <p role="note" className="rounded-xl border border-border bg-surface p-3 text-sm">Receiving is not configured. No messaging profile is connected to the dialer numbers yet, so no texts arrive here.</p>}
    {open ? <Thread conversation={open} onBack={() => setOpen(null)} onRead={onRead} /> : <>
      <p className="text-sm">Unread: <span aria-label="Unread messages" className="rounded-full bg-primary px-2 py-0.5 text-primary-foreground">{unread}</span></p>
      {error && <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={filterControl + " sm:w-auto"} onClick={() => void load(null)}>Retry</button></div>}
      {!error && rows === null && <p role="status">Loading conversations…</p>}
      {rows?.length === 0 && <p>No text messages yet.</p>}
      <ul className="space-y-2">
        {rows?.map(row => <li key={row.id}>
          <button type="button" className="w-full min-w-0 break-words rounded-xl border border-border bg-surface p-3 text-left" onClick={() => setOpen(row)}>
            <span className="flex items-center justify-between gap-2"><span className="font-medium">{who(row)}</span>{row.unread ? <span aria-label={`${row.unread} unread`} className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">{row.unread}</span> : null}</span>
            <span className="block text-sm text-muted">{linkNote(row) || row.remoteNumber}</span>
            <span className="block truncate text-sm">{row.preview}</span>
            <span className="block text-xs text-muted">Last received <time dateTime={row.lastMessageAt}>{new Date(row.lastMessageAt).toLocaleString()}</time></span>
          </button>
        </li>)}
      </ul>
      {next && <button type="button" className={filterControl + " sm:w-auto"} onClick={() => void load(next)}>Load more conversations</button>}
    </>}
  </div>;
}
