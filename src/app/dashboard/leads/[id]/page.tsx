import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { leadHistoryPage } from "@/lib/leads/history-page";
import { LeadHistory, type HistoryPage } from "@/components/leads/lead-history";
import { EmailSentMarker } from "@/components/leads/email-sent-marker";
import { LeadWorkspace, type WorkspaceLead } from "@/components/leads/lead-workspace";
import { CallLeadLink } from "@/components/leads/call-lead-link";
import { LeadRecordings } from "@/components/leads/lead-recordings";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  const scope = salesLeadScope(profile);
  if (!scope) notFound();
  const { id } = await params;
  const lead = await prisma.lead.findFirst({
    where: { ...scope, id },
    include: {
      tasks: { where: { status: "open" }, orderBy: { dueAt: "asc" } },
    },
  });
  if (!lead) notFound();
  const workspaceLead: WorkspaceLead = {
    id: lead.id, businessName: lead.businessName, contactName: lead.contactName, phone: lead.phone, email: lead.email,
    website: lead.website, revenue: lead.revenue, location: lead.location, industry: lead.industry, sicCode: lead.sicCode,
    market: lead.market, type: lead.type, sdrStatus: lead.sdrStatus, segment: lead.segment, notes: lead.notes, callNotes: lead.callNotes,
  };
  let history: HistoryPage | null = null;
  try { history = await leadHistoryPage(lead.id, null); } catch { history = null; }
  return <div className="min-w-0 p-4 sm:p-6 lg:p-8">
    <Link href="/dashboard/leads" className="inline-flex min-h-11 items-center rounded text-sm text-muted focus-visible:outline-2 focus-visible:outline-primary">← Back to leads</Link>
    <div className="my-4 flex flex-wrap items-center justify-between gap-3">
      <h1 className="break-words text-2xl font-bold">Lead workspace</h1>
      <div className="flex flex-wrap gap-2">
        <Link href={`/dashboard/onboarding/${encodeURIComponent(lead.id)}`} className="inline-flex min-h-11 items-center rounded-lg border border-border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary">Onboarding</Link>
        <CallLeadLink id={lead.id} name={lead.businessName} />
      </div>
    </div>
    <div className="grid min-w-0 gap-6 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">
        <LeadWorkspace key={lead.id} lead={workspaceLead} currentUserId={profile.id} initialTasks={lead.tasks.map(task => ({ id: task.id, userId: task.userId, note: task.note, status: task.status, dueAt: task.dueAt.toISOString() }))} />
      </div>
      <aside className="min-w-0 space-y-4">
        <section className="rounded-xl border border-border bg-white p-4 sm:p-6">
          <h2 className="font-semibold">Record context</h2>
          <p className="mt-2 text-sm">Source: {lead.source} · Dialed: {lead.dialedCount}</p>
          {lead.industry ? <p className="mt-1 text-sm">Industry: {lead.industry}</p> : null}
        </section>
        <section className="rounded-xl border border-border bg-white p-4 sm:p-6">
          <h2 className="font-semibold">Email activity</h2>
          <EmailSentMarker key={lead.id} leadId={lead.id} />
        </section>
        <LeadHistory key={lead.id} leadId={lead.id} initial={history} />
        {recordingSchemaReady() && <LeadRecordings key={`recordings-${lead.id}`} leadId={lead.id} />}
      </aside>
    </div>
  </div>;
}
