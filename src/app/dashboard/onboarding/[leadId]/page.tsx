import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { stageOf, todayUtc, warnings } from "@/lib/onboarding/model";
import { dataOf, getOnboarding } from "@/lib/onboarding/store";
import { OnboardingEditor, type OnboardingView } from "@/components/onboarding/onboarding-editor";
import { OnboardingGuide } from "@/components/onboarding/onboarding-guide";

export const dynamic = "force-dynamic";

export default async function LeadOnboardingPage({ params }: { params: Promise<{ leadId: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  const scope = salesLeadScope(profile);
  if (!scope) notFound();
  const { leadId } = await params;
  const lead = await prisma.lead.findFirst({ where: { ...scope, id: leadId }, select: { id: true, businessName: true, contactName: true, phone: true, email: true, website: true } });
  if (!lead) notFound();
  const record = await getOnboarding(lead.id);
  const initial: OnboardingView | null = record && record !== "unavailable"
    ? { record, ...stageOf(dataOf(record), todayUtc()), warnings: warnings(dataOf(record)) } : null;
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <div className="flex flex-wrap gap-x-4">
      <Link href="/dashboard/onboarding" className="inline-flex min-h-11 items-center text-sm text-muted">← Onboarding</Link>
      <Link href={`/dashboard/leads/${encodeURIComponent(lead.id)}`} className="inline-flex min-h-11 items-center text-sm text-muted">Lead workspace</Link>
    </div>
    <h1 className="my-3 break-words text-2xl font-bold">Onboarding: {lead.businessName}</h1>
    {record === "unavailable"
      ? <p className="text-sm">Onboarding records are not set up yet.</p>
      : <div className="grid min-w-0 gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2"><OnboardingEditor lead={lead} initial={initial} /></div>
        <aside className="min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto"><OnboardingGuide /></aside>
      </div>}
  </div>;
}
