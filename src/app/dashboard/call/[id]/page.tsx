import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/auth";
import { salesLeadScope } from "@/lib/leads/access";
import { leadIdentifier } from "@/lib/leads/organizer-validation";
import { voiceProvider } from "@/lib/voice/provider";
import { recordingMode } from "@/lib/voice/recording-policy";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";

export default async function CallLeadPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!salesLeadScope(profile)) notFound();
  const { id } = await params;
  const parsed = leadIdentifier.safeParse(decodeURIComponent(id));
  if (!parsed.success) notFound();
  return <div className="min-w-0 p-4 pb-8 sm:p-6 lg:p-8">
    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">One lead</p>
    <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Call this lead</h1>
        <p className="mt-1 text-sm text-muted">Press Call to connect. This screen does not run a list session.</p>
      </div>
      <Link href="/dashboard/dialer" className="inline-flex min-h-11 shrink-0 items-center rounded-xl border border-border bg-surface px-3 py-2 text-sm text-primary">List dialer</Link>
    </div>
    <SingleLeadCall currentUserId={profile.id} leadId={parsed.data} voiceProvider={voiceProvider()} recording={recordingMode()} />
  </div>;
}
