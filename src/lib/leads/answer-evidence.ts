import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

// call_intents.telnyx_child_answered_at / telnyx_child_ended_at come from the
// call-recordings schema draft and may not exist yet. History must keep working
// without them, so the columns are read only once information_schema shows both.
let present: { value: boolean; at: number } | null = null;
export async function answerColumnsPresent(): Promise<boolean> {
  if (present && Date.now() - present.at < (present.value ? 600_000 : 30_000)) return present.value;
  try {
    const rows = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'call_intents'
        AND column_name IN ('telnyx_child_answered_at', 'telnyx_child_ended_at', 'telnyx_child_call_control_id', 'child_status')`;
    present = { value: rows[0]?.n === 4, at: Date.now() };
  } catch { present = { value: false, at: Date.now() }; }
  return present.value;
}
export const resetAnswerColumnsCache = () => { present = null; };

// Scalar subqueries on a calls row, matched by the stored Telnyx child control id
// and the same lead. Without the columns they are explicit NULLs (answer unknown).
export function callEvidence(hasColumns: boolean, call = Prisma.sql`calls`) {
  if (!hasColumns) return { answeredAt: Prisma.sql`NULL::timestamptz`, endedAt: Prisma.sql`NULL::timestamptz` };
  const pick = (column: Prisma.Sql) => Prisma.sql`(SELECT ci.${column} FROM call_intents ci WHERE ci.telnyx_child_call_control_id = ${call}.provider_call_id AND ci.lead_id = ${call}.lead_id ORDER BY ci.created_at DESC LIMIT 1)`;
  return { answeredAt: pick(Prisma.sql`telnyx_child_answered_at`), endedAt: pick(Prisma.sql`telnyx_child_ended_at`) };
}
export function intentEvidence(hasColumns: boolean) {
  return hasColumns
    ? { childStatus: Prisma.sql`child_status`, answeredAt: Prisma.sql`telnyx_child_answered_at`, endedAt: Prisma.sql`telnyx_child_ended_at` }
    : { childStatus: Prisma.sql`NULL::text`, answeredAt: Prisma.sql`NULL::timestamptz`, endedAt: Prisma.sql`NULL::timestamptz` };
}
