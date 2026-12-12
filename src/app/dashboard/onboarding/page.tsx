import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { STAGES, labelOf, stageOf, todayUtc } from "@/lib/onboarding/model";
import { dataOf, listOnboarding } from "@/lib/onboarding/store";
import { filterControl } from "@/components/leads/organizer-select";
import { OnboardingGuide } from "@/components/onboarding/onboarding-guide";

export const dynamic = "force-dynamic";

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  const scope = salesLeadScope(profile);
  if (!scope) notFound();
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw ?? "").trim().slice(0, 100);
  const records = await listOnboarding(profile);
  const today = todayUtc();
  const rows = records === "unavailable" ? [] : records.map(r => ({ ...r, ...stageOf(dataOf(r), today) }));
  const started = new Set(rows.map(r => r.leadId));
  const matches = q
    ? (await prisma.lead.findMany({ where: { ...scope, businessName: { contains: q, mode: "insensitive" } }, select: { id: true, businessName: true }, orderBy: { businessName: "asc" }, take: 20 }))
    : [];
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <h1 className="text-2xl font-bold">Onboarding</h1>
    {records === "unavailable" && <p className="mt-4 text-sm">Onboarding records are not set up yet.</p>}
    <div className="mt-4 grid min-w-0 gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-4 lg:col-span-2">
        <form className="flex flex-col gap-2 sm:flex-row" role="search">
          <label className="min-w-0 flex-1"><span className="sr-only">Find a lead to onboard</span>
            <input name="q" defaultValue={q} placeholder="Find a lead by business name" className={filterControl} /></label>
          <button type="submit" className={filterControl + " sm:w-auto"}>Search</button>
        </form>
        {q && <ul aria-label="Matching leads" className="space-y-1 text-sm">
          {matches.length === 0 && <li>No matching leads in your scope.</li>}
          {matches.map(l => <li key={l.id}><Link href={`/dashboard/onboarding/${encodeURIComponent(l.id)}`} className="flex min-h-11 items-center justify-between rounded-lg border border-border bg-white px-3">
            <span className="break-words">{l.businessName}</span><span className="text-muted">{started.has(l.id) ? "Open" : "Start"}</span></Link></li>)}
        </ul>}
        <section aria-label="Pipeline" className="flex flex-wrap gap-2 text-sm">
          {STAGES.map(s => <span key={s.id} className="rounded-full border border-border px-3 py-1">{s.label}: {rows.filter(r => r.stage === s.id).length}</span>)}
        </section>
        {records !== "unavailable" && (rows.length === 0
          ? <p className="text-sm">No onboarding records yet. Search for a lead above, or use Onboarding on a lead&apos;s page.</p>
          : <ul aria-label="Onboarding records" className="space-y-2">
            {rows.map(r => <li key={r.leadId}><Link href={`/dashboard/onboarding/${encodeURIComponent(r.leadId)}`} className="block min-h-11 rounded-xl border border-border bg-white p-3 text-sm">
              <span className="flex flex-wrap items-center justify-between gap-2"><span className="break-words font-medium">{r.publicName ?? r.legalName ?? r.businessName}</span><span className="rounded-full border border-border px-2 py-0.5 text-xs">{labelOf(STAGES, r.stage)}</span></span>
              {r.next.length > 0 && <span className="mt-1 block text-muted">Next: {r.next.join("; ")}</span>}
            </Link></li>)}
          </ul>)}
      </div>
      <aside className="min-w-0"><OnboardingGuide /></aside>
    </div>
  </div>;
}
