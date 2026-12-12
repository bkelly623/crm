"use client";
import { useMemo, useRef, useState } from "react";
import { filterControl } from "@/components/leads/organizer-select";
import { mergeValues } from "@/lib/sequences/sender";
import {
  COMPANY_NAME, DEFAULT_SIGNATURE_PHONE, MissingMergeField, PROMOTION_STEPS, SAMPLE_LEAD, SENDER_NAME, TRIAL_TERMS, WEBSITE,
  renderStep, type SequenceStep,
} from "@/lib/sequences/templates";

type Version = { id: string; version: number; steps: SequenceStep[] };
type Profile = { signaturePhone: string; phoneIsDefault: boolean; demoPhone: string | null; postalAddress: string | null; releasedAt: string | null };
const POSTAL_PREVIEW = "[Postal address not set: required before any prospect email]";
type Review = { providerMessageId: string; fromAddress: string; receivedAt: string };

async function post(url: string, body: unknown) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: abort.signal });
    return { res, data: await res.json().catch(() => null) as Record<string, unknown> | null };
  } catch { return { res: null, data: null }; } finally { clearTimeout(timer); }
}

function preview(step: SequenceStep, profile: Profile, senderEmail: string | null) {
  try {
    return { ok: true as const, ...renderStep(step, mergeValues({
      senderName: SENDER_NAME, companyName: COMPANY_NAME, website: WEBSITE, senderEmail: senderEmail ?? "",
      signaturePhone: profile.signaturePhone, postalAddress: profile.postalAddress ?? POSTAL_PREVIEW, demoPhone: profile.demoPhone,
    }, SAMPLE_LEAD)) };
  } catch (error) {
    if (error instanceof MissingMergeField) return { ok: false as const, missing: error.field.replace(/_/g, " ") };
    return { ok: false as const, missing: "a valid template" };
  }
}

export function TemplateAdmin({ version: initial, profile: initialProfile, senderEmail, connected, folderAccess, review: initialReview }: {
  version: Version; profile: Profile; senderEmail: string | null; connected: boolean; folderAccess: boolean; review: Review[];
}) {
  const [version, setVersion] = useState(initial);
  const [steps, setSteps] = useState<SequenceStep[]>(initial.steps);
  const [profile, setProfile] = useState(initialProfile);
  const [phone, setPhone] = useState(initialProfile.phoneIsDefault ? "" : initialProfile.signaturePhone);
  const [demo, setDemo] = useState(initialProfile.demoPhone ?? "");
  const [address, setAddress] = useState(initialProfile.postalAddress ?? "");
  const [review, setReview] = useState(initialReview);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmRelease, setConfirmRelease] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const testKeys = useRef(new Map<number, string>());
  const dirty = JSON.stringify(steps) !== JSON.stringify(version.steps);
  const previews = useMemo(() => steps.map(s => preview(s, profile, senderEmail)), [steps, profile, senderEmail]);

  const run = async (fn: () => Promise<string>) => { setBusy(true); setMessage(""); try { setMessage(await fn()); } finally { setBusy(false); } };
  const edit = (i: number, patch: Partial<SequenceStep>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  const publish = () => run(async () => {
    const { res, data } = await post("/api/sequences/versions", { steps });
    const next = data?.version as Version | undefined;
    if (!res || res.status !== 201 || !next) return String(data?.error ?? "Could not publish. Nothing changed.");
    setVersion(next); setSteps(next.steps); setConfirmPublish(false);
    return `Published version ${next.version}. Existing enrollments keep the version they started on.`;
  });
  const saveProfile = () => run(async () => {
    const { res, data } = await post("/api/sequences/sender-profile", { action: "save", signaturePhone: phone, demoPhone: demo, postalAddress: address });
    if (!res?.ok || !data?.profile) return String(data?.error ?? "Could not save sender details.");
    const next = data.profile as Profile;
    setProfile(next); setPhone(next.phoneIsDefault ? "" : next.signaturePhone); setDemo(next.demoPhone ?? ""); setAddress(next.postalAddress ?? "");
    return "Sender details saved.";
  });
  const release = (action: "release" | "hold") => run(async () => {
    const { res, data } = await post("/api/sequences/sender-profile", { action });
    if (!res?.ok || !data?.profile) return String(data?.error ?? "Could not change delivery.");
    setProfile(data.profile as Profile); setConfirmRelease(false);
    return action === "release" ? "Delivery released for activated enrollments." : "Delivery is on hold. No scheduled email will be sent.";
  });
  const sendTest = (step: number) => run(async () => {
    const key = testKeys.current.get(step) ?? crypto.randomUUID();
    testKeys.current.set(step, key);
    const { res, data } = await post("/api/sequences/test-send", { clientKey: key, step });
    if (!res) return "No response. Press again to check the same test; it will not send twice.";
    testKeys.current.delete(step);
    if (data?.status === "sent") return `Test email ${step + 1} accepted by Zoho for ${String(data.recipient)} (message ${String(data.providerMessageId)}).`;
    if (data?.status === "unknown") return "Zoho's response was unclear. Check the inbox before trying again.";
    if (data?.status === "too_soon") return "Wait 30 seconds between test emails.";
    if (data?.status === "not_ready") return `Cannot send a test: ${String(data.reason).replace(/_/g, " ")}.`;
    return `Test was not sent (${String(data?.status ?? data?.error ?? "error")}).`;
  });
  const markReviewed = (id: string) => run(async () => {
    const { res } = await post("/api/sequences/mailbox-review", { providerMessageId: id });
    if (!res?.ok) return "Could not mark it reviewed.";
    setReview(review.filter(r => r.providerMessageId !== id));
    return "Marked reviewed.";
  });

  return <div className="mt-4 max-w-3xl space-y-6 text-sm">
    {message && <p role="status" className="rounded-xl border border-border bg-surface p-3">{message}</p>}

    <section className="space-y-2 rounded-xl border border-border bg-white p-4">
      <h2 className="font-semibold">Offer terms used in the approved copy</h2>
      <p>{TRIAL_TERMS}</p>
    </section>

    <section className="space-y-3 rounded-xl border border-border bg-white p-4">
      <h2 className="font-semibold">Sender details</h2>
      <p className="text-muted">Signature: {SENDER_NAME}, {COMPANY_NAME}, {WEBSITE}, {senderEmail ?? "sender mailbox not configured"}.</p>
      <label className="block">Signature phone (blank uses the website number {DEFAULT_SIGNATURE_PHONE})<input className={filterControl + " mt-1"} value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" placeholder={DEFAULT_SIGNATURE_PHONE} /></label>
      <label className="block">AI voice demo phone (optional; adds &ldquo;Call this number to try our AI voice demo&rdquo;)<input className={filterControl + " mt-1"} value={demo} onChange={e => setDemo(e.target.value)} inputMode="tel" /></label>
      <label className="block">Postal address (required before any prospect email; tests show a placeholder)<input className={filterControl + " mt-1"} value={address} onChange={e => setAddress(e.target.value)} /></label>
      <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void saveProfile()}>Save sender details</button>
    </section>

    <section className="space-y-3 rounded-xl border border-border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Emails (published version {version.version}){dirty ? " · unpublished changes" : ""}</h2>
        <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setSteps(PROMOTION_STEPS)}>Load approved promotion copy</button>
      </div>
      {steps.map((step, i) => {
        const p = previews[i];
        return <article key={i} className="space-y-2 rounded-lg border border-border p-3">
          <h3 className="font-medium">Email {i + 1} · {i === 0 ? "sent at enrollment" : `${step.delayBusinessDays} business days after email ${i}`}</h3>
          <label className="block">Subject<input aria-label={`Email ${i + 1} subject`} className={filterControl + " mt-1"} value={step.subject} onChange={e => edit(i, { subject: e.target.value })} /></label>
          <label className="block">Body<textarea aria-label={`Email ${i + 1} body`} className={filterControl + " mt-1 min-h-48 font-mono text-xs"} value={step.body} onChange={e => edit(i, { body: e.target.value })} /></label>
          {i > 0 && <label className="block">Business days after previous email<input type="number" min={0} max={30} className={filterControl + " mt-1 sm:w-24"} value={step.delayBusinessDays} onChange={e => edit(i, { delayBusinessDays: Number(e.target.value) })} /></label>}
          <div className="rounded-lg bg-surface p-3" aria-label={`Email ${i + 1} preview`}>
            {p.ok ? <><p className="font-medium">{p.subject}</p><pre className="mt-2 whitespace-pre-wrap font-sans">{p.text}</pre></>
              : <p role="alert">Preview incomplete: missing {p.missing}. Emails will not send until this is filled in.</p>}
          </div>
          <button type="button" className={filterControl + " sm:w-auto"} disabled={busy || dirty || !connected || !senderEmail}
            onClick={() => void sendTest(i)}>Send test to myself{senderEmail ? ` (${senderEmail})` : ""}</button>
        </article>;
      })}
      {dirty && <p className="text-muted">Publish before sending tests; tests use the published version.</p>}
      {!connected && <p className="text-muted">Tests need a connected and verified Zoho mailbox.</p>}
      {!confirmPublish
        ? <button type="button" className={filterControl + " sm:w-auto"} disabled={busy || !dirty} onClick={() => setConfirmPublish(true)}>Publish as new version</button>
        : <div className="flex flex-wrap gap-2">
          <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void publish()}>Confirm publish version {version.version + 1}</button>
          <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setConfirmPublish(false)}>Cancel</button>
        </div>}
    </section>

    <section className="space-y-2 rounded-xl border border-border bg-white p-4">
      <h2 className="font-semibold">Scheduled delivery</h2>
      {!profile.releasedAt && (!profile.postalAddress || !folderAccess) && <p role="alert">Automatic delivery cannot be released yet:{!profile.postalAddress && " add the postal address."}{!folderAccess && " Zoho Mail has not granted mailbox folder access, so replies and bounces could be missed. Reconnect Zoho Mail in Settings → Email."} Test emails to yourself still work.</p>}
      <p>{profile.releasedAt ? `Released ${new Date(profile.releasedAt).toLocaleString()}. Only activated enrollments are sent, after a successful mailbox check.` : "On hold. No scheduled email is sent."}</p>
      {profile.releasedAt
        ? <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void release("hold")}>Put delivery on hold</button>
        : !confirmRelease
          ? <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setConfirmRelease(true)}>Release delivery</button>
          : <div className="flex flex-wrap gap-2">
            <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void release("release")}>Confirm release</button>
            <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => setConfirmRelease(false)}>Cancel</button>
          </div>}
      {review.length > 0 && <div className="space-y-2">
        <p role="alert">Delivery is held: {review.length} mailbox message(s) look like bounces but name no single enrolled address. Check them in Zoho, then mark reviewed.</p>
        {review.map(r => <div key={r.providerMessageId} className="flex flex-wrap items-center gap-2">
          <span>{r.fromAddress} · {new Date(r.receivedAt).toLocaleString()}</span>
          <button type="button" className={filterControl + " sm:w-auto"} disabled={busy} onClick={() => void markReviewed(r.providerMessageId)}>Mark reviewed</button>
        </div>)}
      </div>}
    </section>
  </div>;
}
