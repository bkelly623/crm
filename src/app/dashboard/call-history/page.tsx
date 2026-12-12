import { notFound } from "next/navigation";
import { salesLeadScope } from "@/lib/leads/access";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import Link from "next/link";
import { Prisma } from "@prisma/client";
import { leadAttempts } from "@/lib/leads/attempt-history";
import { describeConnection } from "@/lib/leads/attempt-display";
import { answerColumnsPresent, callEvidence } from "@/lib/leads/answer-evidence";

export default async function CallHistoryPage() {
  const profile = await getCurrentProfile();
  if (!profile) return null;
  const scope = salesLeadScope(profile);
  if (!scope) notFound();

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const calls = await prisma.call.findMany({
    where: { lead: scope, userId: profile.id, startedAt: { gte: startOfDay } },
    include: { lead: true },
    orderBy: { startedAt: "desc" },
    take: 200,
  });

  // Same trusted evidence as lead history; the lookup is read-only and degrades to "unknown".
  const evidence = new Map<string, { providerCallId: string | null; answeredAt: Date | null; endedAt: Date | null }>();
  if (calls.length) {
    try {
      const sql = callEvidence(await answerColumnsPresent());
      const rows = await prisma.$queryRaw<{ id: string; provider_call_id: string | null; answered_at: Date | null; ended_at: Date | null }[]>`
        SELECT id, provider_call_id, ${sql.answeredAt} AS answered_at, ${sql.endedAt} AS ended_at FROM calls WHERE id IN (${Prisma.join(calls.map(call => call.id))})`;
      for (const row of rows) evidence.set(row.id, { providerCallId: row.provider_call_id, answeredAt: row.answered_at, endedAt: row.ended_at });
    } catch { /* connection details stay unknown */ }
  }
  const connection = new Map(calls.map(call => {
    const ev = evidence.get(call.id);
    const [attempt] = leadAttempts({ calls: [{ id: call.id, status: call.status, startedAt: call.startedAt, twilioCallSid: call.twilioCallSid, providerCallId: ev?.providerCallId ?? null, durationSeconds: call.durationSeconds, providerAnsweredAt: ev?.answeredAt ?? null, providerEndedAt: ev?.endedAt ?? null }] });
    return [call.id, describeConnection(attempt)] as const;
  }));

  return (
    <div className="p-8">
      <h1 className="text-2xl font-bold">Call log</h1>
      <p className="text-sm text-muted">{calls.length} calls shown today (server time); latest 200 accessible calls maximum.</p>

      <div className="mt-6 space-y-2">
        {calls.length === 0 ? (
          <p className="rounded-xl border border-border bg-white p-8 text-center text-muted">
            No accessible calls today. Calling is disabled; use the Dialer for lead review.
          </p>
        ) : (
          calls.map((call) => (
            <Link
              key={call.id}
              href={`/dashboard/leads/${call.leadId}`}
              className="flex items-center justify-between rounded-xl border border-border bg-white px-4 py-3 hover:bg-slate-50"
            >
              <div>
                <p className="font-medium">{call.lead.businessName}</p>
                <p className="text-sm text-muted">
                  {call.lead.phone} · {call.lead.contactName ?? "—"}
                </p>
              </div>
              <div className="text-right text-sm">
                <p className="capitalize">{call.status.replace(/_/g, " ")}</p>
                <p className="text-muted">{call.startedAt.toLocaleTimeString()}</p>
                <p className="text-muted">{connection.get(call.id)}</p>
              </div>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
