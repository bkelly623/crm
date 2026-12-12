"use client";
import { useEffect, useRef, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import {
  EMPTY, GO_LIVE, PHONE_TYPES, REGISTRATION, ROUTE_PLANS, SERVICES, STAGES, TESTS, WEBSITE_ACCESS,
  labelOf, requiredTests, type OnboardingData, type OnboardingRecord, type Stage,
} from "@/lib/onboarding/model";

export type OnboardingView = { record: OnboardingRecord; stage: Stage; next: string[]; warnings: string[] };
type Lead = { id: string; businessName: string; contactName: string | null; phone: string | null; email: string | null; website: string | null };
type Key = keyof OnboardingData;

const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromRecord = (r: OnboardingRecord): OnboardingData => {
  const out = { ...EMPTY } as Record<string, unknown>;
  for (const key of Object.keys(EMPTY)) out[key] = r[key as Key];
  out.setupMeetingAt = toLocalInput(r.setupMeetingAt) || null;
  return out as OnboardingData;
};
// New records start from the lead's own identifiers; nothing is saved until the operator saves.
const fromLead = (lead: Lead): OnboardingData => ({
  ...EMPTY, publicName: lead.businessName, ownerName: lead.contactName, existingPhone: lead.phone, ownerEmail: lead.email, website: lead.website,
});
const TIMEZONES = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];

export function OnboardingEditor({ lead, initial }: { lead: Lead; initial: OnboardingView | null }) {
  const draftKey = `crm:onboarding-draft:${lead.id}`;
  // The last saved record (or the lead prefill); drafts and "dirty" compare against it.
  const [base, setBase] = useState<OnboardingData>(() => (initial ? fromRecord(initial.record) : fromLead(lead)));
  const [saved, setSaved] = useState<OnboardingView | null>(initial);
  const [version, setVersion] = useState<number | null>(initial?.record.version ?? null);
  const [form, setForm] = useState<OnboardingData>(base);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [restored, setRestored] = useState(false);
  const [conflict, setConflict] = useState<OnboardingView | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);

  const firstBase = useRef(base);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (raw) {
        const draft = JSON.parse(raw) as { form: OnboardingData };
        if (JSON.stringify(draft.form) !== JSON.stringify(firstBase.current)) { setForm({ ...EMPTY, ...draft.form }); setRestored(true); }
      }
    } catch { /* storage unavailable */ }
    loaded.current = true;
  }, [draftKey]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      if (JSON.stringify(form) === JSON.stringify(base)) sessionStorage.removeItem(draftKey);
      else sessionStorage.setItem(draftKey, JSON.stringify({ form }));
    } catch { /* storage unavailable */ }
  }, [form, base, draftKey]);

  const set = <K extends Key>(key: K, value: OnboardingData[K]) => setForm(f => ({ ...f, [key]: value }));
  const str = (key: Key) => (form[key] as string | null) ?? "";
  const toggle = (key: "services" | "testsPassed", id: string) => setForm(f => {
    const list = f[key] as string[];
    return { ...f, [key]: list.includes(id) ? list.filter(x => x !== id) : [...list, id] };
  });
  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  const needed = requiredTests(form);

  const save = async (expected = version) => {
    setBusy(true); setMessage(""); setErrors([]); setFieldErrors({}); setConflict(null);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20_000);
    try {
      const data = { ...form, setupMeetingAt: form.setupMeetingAt ? new Date(form.setupMeetingAt).toISOString() : null };
      const res = await fetch(`/api/leads/${encodeURIComponent(lead.id)}/onboarding`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: abort.signal,
        body: JSON.stringify({ expectedVersion: expected, data }),
      });
      const body = await res.json().catch(() => null) as Record<string, unknown> | null;
      if (res.ok && body?.record) {
        const next = body as unknown as OnboardingView;
        const fresh = fromRecord(next.record);
        setSaved(next); setVersion(next.record.version); setBase(fresh); setForm(fresh); setRestored(false);
        try { sessionStorage.removeItem(draftKey); } catch { /* storage unavailable */ }
        setMessage(body.replayed ? "Already saved." : "Saved.");
        return;
      }
      if (res.status === 400) { setFieldErrors((body?.fields ?? {}) as Record<string, string>); setMessage("Not saved. Fix the highlighted fields; your entries are kept."); return; }
      if (res.status === 422) { setErrors((body?.errors ?? []) as string[]); setMessage("Not saved. Your entries are kept."); return; }
      if (res.status === 409) { setConflict((body?.current ?? null) as OnboardingView | null); setMessage("Someone else saved this record first. Your entries are kept."); return; }
      setMessage(String(body?.error ?? "Not saved. Your entries are kept; try again."));
    } catch {
      setMessage("No response. Your entries are kept in this tab; try saving again.");
    } finally { clearTimeout(timer); setBusy(false); }
  };

  const field = (key: Key, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) =>
    <label className="block">{label}
      <input className={filterControl + " mt-1"} value={str(key)} onChange={e => set(key, (e.target.value || null) as never)}
        aria-invalid={!!fieldErrors[key]} aria-describedby={fieldErrors[key] ? `${key}-error` : undefined} {...props} />
      {fieldErrors[key] && <span id={`${key}-error`} role="alert" className="mt-1 block text-red-700">{fieldErrors[key]}</span>}
    </label>;
  const area = (key: Key, label: string) =>
    <label className="block">{label}
      <textarea className={filterControl + " mt-1 min-h-24"} value={str(key)} onChange={e => set(key, (e.target.value || null) as never)} aria-invalid={!!fieldErrors[key]} />
      {fieldErrors[key] && <span role="alert" className="mt-1 block text-red-700">{fieldErrors[key]}</span>}
    </label>;
  const select = (key: Key, label: string, options: readonly { id: string; label: string }[], blank?: string) =>
    <label className="block">{label}
      <select className={filterControl + " mt-1"} value={str(key)} onChange={e => set(key, (e.target.value || null) as never)} aria-invalid={!!fieldErrors[key]}>
        {blank !== undefined && <option value="">{blank}</option>}
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      {fieldErrors[key] && <span role="alert" className="mt-1 block text-red-700">{fieldErrors[key]}</span>}
    </label>;
  const section = (title: string, guide: string, children: React.ReactNode) =>
    <fieldset className="space-y-3 rounded-xl border border-border bg-white p-4">
      <legend className="px-1 font-semibold">{title}</legend>
      <a href={`#${guide}`} className="inline-flex min-h-11 items-center text-sm text-primary underline">Guide for this step</a>
      {children}
    </fieldset>;

  return <div className="space-y-4 text-sm">
    <section aria-label="Onboarding status" className="rounded-xl border border-border bg-white p-4">
      {saved
        ? <><p className="font-semibold">Stage: {labelOf(STAGES, saved.stage)}</p>
          <ol className="mt-2 flex flex-wrap gap-1" aria-label="Pipeline">{STAGES.map(s => <li key={s.id} aria-current={s.id === saved.stage ? "step" : undefined}
            className={"rounded-full border px-2 py-1 text-xs " + (s.id === saved.stage ? "border-primary bg-primary text-white" : "border-border")}>{s.label}</li>)}</ol>
          {saved.next.length > 0 && <p className="mt-2">Next: {saved.next.join("; ")}.</p>}
          {saved.warnings.map(w => <p key={w} className="mt-2 rounded-lg bg-amber-50 p-2">{w}</p>)}
          <p className="mt-2 text-muted">Stage reflects the saved record (version {saved.record.version}).</p></>
        : <p>No onboarding record yet. Fields are prefilled from the lead; nothing is saved until you press Save.</p>}
      <a href="#guide" className="mt-2 inline-flex min-h-11 items-center text-primary underline lg:hidden">Open setup guide</a>
    </section>

    {restored && <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3">
      <span>Restored unsaved changes from this tab.</span>
      <button type="button" className={filterControl + " sm:w-auto"} onClick={() => { setForm(base); setRestored(false); }}>Discard draft</button>
    </div>}

    {section("Business", "guide-call", <>
      {field("legalName", "Legal business name")}
      {field("publicName", "Public business name")}
      {area("postalAddress", "Business postal address")}
      {field("timezone", "Time zone", { list: "onboarding-timezones", placeholder: "America/New_York" })}
      <datalist id="onboarding-timezones">{TIMEZONES.map(z => <option key={z} value={z} />)}</datalist>
      {field("website", "Business website", { inputMode: "url", placeholder: "https://" })}
    </>)}

    {section("Owner contact", "guide-call", <>
      {field("ownerName", "Owner name")}
      {field("ownerPhone", "Owner phone", { inputMode: "tel" })}
      {field("ownerEmail", "Owner email", { inputMode: "email" })}
    </>)}

    {section("Phone and routing", "guide-routing", <>
      {field("existingPhone", "Existing business phone", { inputMode: "tel" })}
      {field("phoneProvider", "Current phone provider")}
      {select("phoneType", "Phone type", PHONE_TYPES, "Choose…")}
      {select("routePlan", "Route plan", ROUTE_PLANS, "Choose…")}
      {field("responseNumber", "Response number (texts come from this number)", { inputMode: "tel" })}
      {area("voicemailSetup", "Current voicemail setup")}
      {area("businessHours", "Business hours")}
    </>)}

    {section("Replies", "guide-call", <>
      {field("inboxRecipient", "Inbox recipient or operator")}
      {area("replyCopy", "Reply copy")}
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={form.replyCopyApproved} onChange={e => set("replyCopyApproved", e.target.checked)} />Client approved this reply copy</label>
    </>)}

    {section("Services", "guide-call", <>
      <div role="group" aria-label="Services" className="grid gap-1 sm:grid-cols-2">
        {SERVICES.map(s => <label key={s.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={form.services.includes(s.id)} onChange={() => toggle("services", s.id)} />{s.label}</label>)}
      </div>
      {form.services.includes("custom") && area("customService", "Custom service description")}
    </>)}

    {section("Website", "guide-website", <>
      {field("websitePlatform", "Website platform")}
      {select("websiteAccess", "Website access status (never a password)", WEBSITE_ACCESS)}
    </>)}

    {section("Registration", "guide-registration", <>
      {select("registrationStatus", "Registration status", REGISTRATION)}
      {field("registrationReference", "Provider registration reference ID")}
    </>)}

    {section("Setup meeting and tests", "guide-routing", <>
      {field("setupMeetingAt", "Setup meeting", { type: "datetime-local" })}
      <div role="group" aria-label="Test checklist" className="space-y-1">
        {TESTS.map(t => <label key={t.id} className="flex min-h-11 items-start gap-2"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={form.testsPassed.includes(t.id)} onChange={() => toggle("testsPassed", t.id)} />
          <span>{t.label}{needed.includes(t.id) ? " (required)" : ""}</span></label>)}
      </div>
    </>)}

    {section("Go-live and trial", "guide-trial", <>
      {select("goLiveStatus", "Go-live status", GO_LIVE)}
      {field("wentLiveOn", "Went live on", { type: "date" })}
      {field("trialStart", "Trial start (entered by operator)", { type: "date" })}
      {field("trialEnd", "Trial end (entered by operator)", { type: "date" })}
      <p className="text-muted">Recording trial dates does not bill or start anything. Recommended: 30 days from confirmed, usable go-live.</p>
    </>)}

    <div className="sticky bottom-0 space-y-2 border-t border-border bg-white/95 p-3">
      {message && <p role="status">{message}</p>}
      {errors.length > 0 && <ul role="alert" className="list-disc pl-5 text-red-700">{errors.map(e => <li key={e}>{e}</li>)}</ul>}
      {conflict && <div className="flex flex-wrap gap-2">
        <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => { const latest = fromRecord(conflict.record); setSaved(conflict); setVersion(conflict.record.version); setBase(latest); setForm(latest); setConflict(null); setMessage("Loaded the latest saved version."); }}>Load latest (discard my changes)</button>
        <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void save(conflict.record.version)}>Save mine over it</button>
      </div>}
      <button type="button" className={filterControl + " sm:w-auto"} disabled={busy || (!dirty && saved !== null)} onClick={() => void save()}>{busy ? "Saving…" : "Save onboarding"}</button>
    </div>
  </div>;
}
