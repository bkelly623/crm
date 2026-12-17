"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { filterControl } from "@/components/leads/organizer-select";
import { formatKeypad, keypadE164 } from "@/lib/dialer/keypad";

type Owned = { sid: string; phoneNumber: string; friendlyName?: string };
type Recent = { id: string; businessName: string; contactName: string | null; phone: string | null };

const KEYS = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]];
const LAST_CALLER = "crm.keypad.caller";

export function Keypad() {
  const router = useRouter();
  const [digits, setDigits] = useState("");
  const [details, setDetails] = useState(false);
  const [contactName, setContactName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [numbers, setNumbers] = useState<Owned[]>([]);
  const [caller, setCaller] = useState("");
  const [recent, setRecent] = useState<Recent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/dialer/numbers", { cache: "no-store" });
        const data = await res.json();
        const list: Owned[] = Array.isArray(data?.numbers) ? data.numbers.filter((n: Owned) => typeof n?.sid === "string" && typeof n?.phoneNumber === "string") : [];
        setNumbers(list);
        let saved = "";
        try { saved = localStorage.getItem(LAST_CALLER) ?? ""; } catch { /* optional */ }
        setCaller(list.find(n => n.sid === saved)?.sid ?? list[0]?.sid ?? "");
      } catch { setError("Could not load your numbers. Reload to retry."); }
    })();
    void (async () => {
      try {
        const res = await fetch("/api/dialer/keypad", { cache: "no-store" });
        const data = await res.json();
        if (Array.isArray(data?.leads)) setRecent(data.leads);
      } catch { /* recent list is optional */ }
    })();
  }, []);

  const press = useCallback((key: string) => {
    setError("");
    setDigits(value => (value + key).replace(/[^0-9]/g, "").slice(0, 11));
  }, []);

  const valid = keypadE164(digits) !== null;

  async function call(phone: string, names: { contactName?: string; businessName?: string } = {}) {
    if (busy) return;
    if (!caller) { setError("Choose a number to call from."); return; }
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/dialer/keypad", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, ...names }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.leadId !== "string") throw new Error(typeof data?.error === "string" ? data.error : "Could not prepare this call.");
      try { sessionStorage.setItem(`crm.callerOverride.${data.leadId}`, caller); localStorage.setItem(LAST_CALLER, caller); } catch { /* optional */ }
      router.push(`/dashboard/call/${encodeURIComponent(data.leadId)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not prepare this call.");
      setBusy(false);
    }
  }

  return <div className="mx-auto mt-4 max-w-sm space-y-4">
    <label className="block text-sm">Call from
      <select className={filterControl} value={caller} onChange={e => { setCaller(e.target.value); try { localStorage.setItem(LAST_CALLER, e.target.value); } catch { /* optional */ } }}>
        {!numbers.length && <option value="">Loading numbers…</option>}
        {numbers.map(n => <option key={n.sid} value={n.sid}>{formatKeypad(n.phoneNumber)}</option>)}
      </select>
    </label>

    <input
      aria-label="Phone number"
      inputMode="tel"
      autoComplete="off"
      className="w-full bg-transparent text-center font-display text-3xl font-semibold tracking-wide outline-none"
      placeholder="Enter number"
      value={formatKeypad(digits)}
      onChange={e => { setError(""); setDigits(e.target.value.replace(/\D/g, "").slice(0, 11)); }}
    />

    <div className="grid grid-cols-3 gap-3">
      {KEYS.map(([key, sub]) => <button
        key={key}
        type="button"
        onClick={() => press(key)}
        className="flex h-16 flex-col items-center justify-center rounded-full border border-border bg-surface text-2xl font-semibold active:scale-95 active:bg-border"
      >
        {key}<span className="text-[10px] font-medium tracking-widest text-muted">{sub}</span>
      </button>)}
    </div>

    <div className="grid grid-cols-[1fr_auto] gap-3">
      <button
        type="button"
        disabled={!valid || busy || !caller}
        onClick={() => void call(digits, { contactName: contactName || undefined, businessName: businessName || undefined })}
        className="h-16 rounded-full bg-green-600 text-lg font-semibold text-white disabled:opacity-40"
      >{busy ? "Opening call…" : "Call"}</button>
      <button type="button" aria-label="Delete digit" disabled={!digits} onClick={() => setDigits(v => v.slice(0, -1))} className="h-16 w-16 rounded-full border border-border text-2xl disabled:opacity-40">⌫</button>
    </div>

    <button type="button" className="text-sm text-primary" onClick={() => setDetails(v => !v)}>{details ? "Hide details" : "Add details (optional)"}</button>
    {details && <div className="space-y-2">
      <input className={filterControl} placeholder="Contact name" value={contactName} maxLength={200} onChange={e => setContactName(e.target.value)} />
      <input className={filterControl} placeholder="Business name" value={businessName} maxLength={200} onChange={e => setBusinessName(e.target.value)} />
    </div>}

    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <p className="text-xs text-muted">Call opens the call screen with notes. Tap Call there to connect.</p>

    {recent.length > 0 && <section className="space-y-2">
      <h2 className="text-sm font-semibold">Recent keypad calls</h2>
      {recent.map(lead => <button key={lead.id} type="button" disabled={busy || !lead.phone} onClick={() => lead.phone && void call(lead.phone)}
        className="flex w-full min-h-11 items-center justify-between rounded-xl border border-border bg-surface px-3 py-2 text-left text-sm">
        <span className="truncate">{lead.contactName ?? lead.businessName}</span>
        <span className="shrink-0 text-muted">{lead.phone ? formatKeypad(lead.phone) : ""}</span>
      </button>)}
    </section>}
  </div>;
}
