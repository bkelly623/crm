import { notFound, redirect } from "next/navigation";
import { salesLeadScope } from "@/lib/leads/access";
import Link from "next/link";
import { Headphones } from "lucide-react";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getCallsToday } from "@/lib/calls/today";
import { CallsTodayCard } from "@/components/dashboard/calls-today-card";
import { voiceProvider } from "@/lib/voice/provider";
import { recordingMode } from "@/lib/voice/recording-policy";
import { leadIdentifier } from "@/lib/leads/organizer-validation";
import { scalarQuery } from "@/lib/leads/query";
import { z } from "zod";

const dialerQuery = z.object({ leadId: leadIdentifier.optional() }).strict();

export default async function DialerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  if (!salesLeadScope(profile)) notFound();

  const smartViews = await prisma.smartView.findMany({
    where: { userId: profile.id },
    orderBy: { createdAt: "asc" },
  });
  const callsToday = await getCallsToday(profile);
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : value == null ? [] : [value]) params.append(key, item);
  }
  const parsed = dialerQuery.safeParse(scalarQuery(params) ?? { rejected: true });
  if (parsed.success && parsed.data.leadId) redirect(`/dashboard/call/${encodeURIComponent(parsed.data.leadId)}`);
  const invalidLeadLink = !parsed.success;

  return (
    <div className="min-w-0 p-4 pb-8 sm:p-6 lg:p-8">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Floor</p>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Lead review queue</h1>
          <p className="mt-1 text-sm text-muted">
            Select a list and caller ID, then Start session.
          </p>
        </div>
        <Link
          href="/dashboard/leads"
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-primary transition hover:border-primary/40"
        >
          <Headphones className="h-4 w-4" />
          Lead board
        </Link>
      </div>

      <p className="mt-3 text-sm"><Link href="/dashboard/leads" className="inline-flex min-h-11 items-center text-primary">Call one lead</Link> from the lead board. That opens a separate page and does not start this list.</p>
      {invalidLeadLink && <p role="alert" className="mt-3">Invalid lead link. The list dialer stays available. Open Call from the lead again.</p>}
      <div className="my-4"><CallsTodayCard initial={callsToday} /></div>
      <DialerPanel smartViews={smartViews} voiceProvider={voiceProvider()} recording={recordingMode()} />
    </div>
  );
}
