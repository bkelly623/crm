import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_SEQUENCE, DEFAULT_STEPS, addBusinessDays, canonicalEmail, firstName, renderStep, stepsSchema, MissingMergeField, type SequenceStep } from "./templates";
import { mergeValues, type EmailSender } from "./sender";

// Enrollment state is separate from delivery (email_sends) and from the sales pipeline:
// nothing here writes leads.sdr_status, segment or notes.
type Db = Prisma.TransactionClient | typeof prisma;
export type EnrollmentState = "active" | "paused" | "stopped" | "completed" | "removed";
export type StopKind = "reply" | "bounce" | "opt_out" | "complaint";
type Version = { id: string; version: number; steps: SequenceStep[] };

async function readCurrent(db: Db): Promise<Version | null> {
  const [row] = await db.$queryRaw<{ id: string; version: number; steps: unknown }[]>`
    SELECT v.id::text AS id, v.version, v.steps FROM email_sequence_versions v JOIN email_sequences s ON s.id = v.sequence_id
    WHERE s.key = ${DEFAULT_SEQUENCE.key} AND v.is_current LIMIT 1`;
  if (!row) return null;
  return { id: row.id, version: row.version, steps: stepsSchema.parse(row.steps) };
}

// Version 1 is the prewritten default; later versions come only from publishVersion.
export async function currentVersion(): Promise<Version> {
  const existing = await readCurrent(prisma);
  if (existing) return existing;
  await prisma.$executeRaw`INSERT INTO email_sequences (key, name) VALUES (${DEFAULT_SEQUENCE.key}, ${DEFAULT_SEQUENCE.name}) ON CONFLICT (key) DO NOTHING`;
  await prisma.$executeRaw`
    INSERT INTO email_sequence_versions (sequence_id, version, steps, is_current)
    SELECT id, 1, ${JSON.stringify(DEFAULT_STEPS)}::jsonb, true FROM email_sequences WHERE key = ${DEFAULT_SEQUENCE.key}
    ON CONFLICT DO NOTHING`;
  const seeded = await readCurrent(prisma);
  if (!seeded) throw new Error("No current sequence version");
  return seeded;
}

export async function publishVersion(steps: SequenceStep[], actorId: string): Promise<Version> {
  await currentVersion();
  const parsed = stepsSchema.parse(steps);
  return prisma.$transaction(async tx => {
    const [sequence] = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM email_sequences WHERE key = ${DEFAULT_SEQUENCE.key} FOR UPDATE`;
    await tx.$executeRaw`UPDATE email_sequence_versions SET is_current = false WHERE sequence_id = ${sequence.id}::uuid AND is_current`;
    const [row] = await tx.$queryRaw<{ id: string; version: number }[]>`
      INSERT INTO email_sequence_versions (sequence_id, version, steps, is_current, published_by)
      SELECT ${sequence.id}::uuid, coalesce(max(version), 0) + 1, ${JSON.stringify(parsed)}::jsonb, true, ${actorId}::uuid
      FROM email_sequence_versions WHERE sequence_id = ${sequence.id}::uuid
      RETURNING id::text AS id, version`;
    return { id: row.id, version: row.version, steps: parsed };
  });
}

export async function suppressionFor(recipient: string, db: Db = prisma) {
  const [row] = await db.$queryRaw<{ reason: StopKind }[]>`SELECT reason FROM email_suppressions WHERE recipient = ${recipient}`;
  return row?.reason ?? null;
}

export type Enrollment = {
  id: string; leadId: string; recipient: string; state: EnrollmentState; stopReason: string | null;
  nextStep: number; totalSteps: number; version: number; nextDueAt: string | null; lastSentAt: string | null;
  lastSendState: "claimed" | "sent" | "rejected" | "unknown" | "suppressed" | null; enrolledBy: string; createdAt: string;
  activatedAt: string | null;
};
type Row = { id: string; lead_id: string; recipient: string; state: EnrollmentState; stop_reason: string | null; next_step: number; total_steps: number; version: number; next_due_at: Date | null; last_sent_at: Date | null; last_send_state: Enrollment["lastSendState"]; enrolled_by: string; created_at: Date; activated_at: Date | null };
const select = Prisma.sql`
  SELECT e.id::text AS id, e.lead_id, e.recipient, e.state, e.stop_reason, e.next_step, jsonb_array_length(v.steps)::int AS total_steps, v.version,
         e.next_due_at, e.enrolled_by::text AS enrolled_by, e.created_at, e.activated_at,
         (SELECT max(s.settled_at) FROM email_sends s WHERE s.enrollment_id = e.id AND s.state = 'sent') AS last_sent_at,
         (SELECT s.state FROM email_sends s WHERE s.enrollment_id = e.id ORDER BY s.step DESC LIMIT 1) AS last_send_state
  FROM email_enrollments e JOIN email_sequence_versions v ON v.id = e.version_id`;
const toEnrollment = (r: Row): Enrollment => ({
  id: r.id, leadId: r.lead_id, recipient: r.recipient, state: r.state, stopReason: r.stop_reason, nextStep: r.next_step, totalSteps: r.total_steps,
  version: r.version, nextDueAt: r.next_due_at?.toISOString() ?? null, lastSentAt: r.last_sent_at?.toISOString() ?? null,
  lastSendState: r.last_send_state, enrolledBy: r.enrolled_by, createdAt: r.created_at.toISOString(),
  activatedAt: r.activated_at?.toISOString() ?? null,
});

export async function getEnrollment(id: string, db: Db = prisma) {
  const [row] = await db.$queryRaw<Row[]>`${select} WHERE e.id = ${id}::uuid`;
  return row ? toEnrollment(row) : null;
}

// Not removed; optionally limited to some leads. Caller applies lead scope.
export async function listEnrollments(leadIds?: string[]) {
  if (leadIds && !leadIds.length) return [];
  const rows = await prisma.$queryRaw<Row[]>`${select}
    WHERE e.state <> 'removed' ${leadIds ? Prisma.sql`AND e.lead_id IN (${Prisma.join(leadIds)})` : Prisma.empty}
    ORDER BY e.created_at DESC, e.id LIMIT 200`;
  return rows.map(toEnrollment);
}

export type EnrollResult =
  | { kind: "created" | "replayed"; enrollment: Enrollment }
  | { kind: "suppressed"; reason: StopKind }
  | { kind: "already_enrolled" }
  | { kind: "key_conflict" };

export async function enroll(input: { leadId: string; recipient: string; actorId: string; clientKey: string; now?: Date }): Promise<EnrollResult> {
  const replay = async () => {
    const [row] = await prisma.$queryRaw<{ id: string; lead_id: string; enrolled_by: string }[]>`SELECT id::text AS id, lead_id, enrolled_by::text AS enrolled_by FROM email_enrollments WHERE client_key = ${input.clientKey}::uuid`;
    if (!row) return null;
    if (row.lead_id !== input.leadId || row.enrolled_by !== input.actorId) return { kind: "key_conflict" as const };
    return { kind: "replayed" as const, enrollment: (await getEnrollment(row.id))! };
  };
  const earlier = await replay();
  if (earlier) return earlier;
  const reason = await suppressionFor(input.recipient);
  if (reason) return { kind: "suppressed", reason };
  const version = await currentVersion();
  const [created] = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO email_enrollments (lead_id, enrolled_by, version_id, recipient, client_key, next_due_at, activated_at, activated_by)
    SELECT ${input.leadId}, ${input.actorId}::uuid, ${version.id}::uuid, ${input.recipient}, ${input.clientKey}::uuid, ${input.now ?? new Date()}, r.at, CASE WHEN r.at IS NULL THEN NULL ELSE ${input.actorId}::uuid END
    FROM (SELECT (SELECT now() FROM email_sender_profile WHERE id = 'primary' AND delivery_released_at IS NOT NULL) AS at) r
    ON CONFLICT DO NOTHING RETURNING id::text AS id`;
  if (created) return { kind: "created", enrollment: (await getEnrollment(created.id))! };
  return (await replay()) ?? { kind: "already_enrolled" };
}

export type Action = "pause" | "resume" | "remove" | "activate";
// activate: explicit, per enrollment, for rows enrolled before delivery was released. Keeps the enrollment's version.
export async function transition(id: string, action: Action, actorId?: string): Promise<Enrollment | "invalid" | "suppressed" | "already_enrolled"> {
  const current = await getEnrollment(id);
  if (!current) return "invalid";
  if ((action === "resume" || action === "activate") && await suppressionFor(current.recipient)) return "suppressed";
  try {
    const [row] = action === "activate"
      ? await prisma.$queryRaw<{ id: string }[]>`UPDATE email_enrollments SET activated_at = now(), activated_by = ${actorId ?? null}::uuid, updated_at = now() WHERE id = ${id}::uuid AND state IN ('active', 'paused') AND activated_at IS NULL RETURNING id::text AS id`
      : action === "pause"
      ? await prisma.$queryRaw<{ id: string }[]>`UPDATE email_enrollments SET state = 'paused', updated_at = now() WHERE id = ${id}::uuid AND state = 'active' RETURNING id::text AS id`
      : action === "resume"
        ? await prisma.$queryRaw<{ id: string }[]>`UPDATE email_enrollments SET state = 'active', updated_at = now() WHERE id = ${id}::uuid AND state = 'paused' RETURNING id::text AS id`
        : await prisma.$queryRaw<{ id: string }[]>`UPDATE email_enrollments SET state = 'removed', next_due_at = NULL, updated_at = now() WHERE id = ${id}::uuid AND state <> 'removed' RETURNING id::text AS id`;
    return row ? (await getEnrollment(id))! : "invalid";
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && String(error.message).includes("email_enrollments_one_live_recipient")) return "already_enrolled";
    throw error;
  }
}

// Reply stops this recipient's live enrollments (only those that existed when the message arrived,
// when `receivedAt` is given). Bounce, opt-out and complaint also suppress the address for all future enrollments.
export async function recordStopEvent(kind: StopKind, recipient: string, receivedAt?: Date) {
  return prisma.$transaction(async tx => {
    if (kind !== "reply") await tx.$executeRaw`INSERT INTO email_suppressions (recipient, reason) VALUES (${recipient}, ${kind}) ON CONFLICT (recipient) DO NOTHING`;
    return tx.$executeRaw`UPDATE email_enrollments SET state = 'stopped', stop_reason = ${kind}, next_due_at = NULL, updated_at = now()
      WHERE recipient = ${recipient} AND state IN ('active', 'paused') ${receivedAt ? Prisma.sql`AND created_at <= ${receivedAt}` : Prisma.empty}`;
  });
}

// Current lead and enrollment facts, re-read at claim and immediately before transport.
// "release" = do not send now but leave the enrollment alone; "stop" = the enrollment must end.
export type Eligibility = null | { action: "release" | "stop"; reason: string };
export async function eligibility(id: string, db: Db = prisma): Promise<Eligibility> {
  const [r] = await db.$queryRaw<{ state: string; recipient: string; enrolled_by: string; email: string | null; sdr_status: string | null; segment: string | null; setter_id: string | null; closer_id: string | null; role: string | null; released: boolean; suppressed: string | null }[]>`
    SELECT e.state, e.recipient, e.enrolled_by::text AS enrolled_by, l.email, l.sdr_status, l.segment::text AS segment,
           l.setter_id::text AS setter_id, l.closer_id::text AS closer_id, p.role::text AS role,
           EXISTS (SELECT 1 FROM email_sender_profile WHERE id = 'primary' AND delivery_released_at IS NOT NULL) AS released,
           (SELECT reason FROM email_suppressions WHERE recipient = e.recipient) AS suppressed
    FROM email_enrollments e LEFT JOIN leads l ON l.id = e.lead_id LEFT JOIN profiles p ON p.id = e.enrolled_by
    WHERE e.id = ${id}::uuid`;
  if (!r || r.state !== "active") return { action: "release", reason: "not_active" };
  if (!r.released) return { action: "release", reason: "delivery_held" };
  if (r.suppressed) return { action: "stop", reason: r.suppressed };
  if (r.sdr_status === null || r.sdr_status === "dnc" || r.segment === "trashed" || canonicalEmail(r.email) !== r.recipient) return { action: "stop", reason: "lead_ineligible" };
  const manager = r.role === "admin" || r.role === "sales_manager";
  if (!manager && r.setter_id !== r.enrolled_by && r.closer_id !== r.enrolled_by) return { action: "stop", reason: "assignment_changed" };
  return null;
}

const stopFor = (db: Db, id: string, reason: string) => db.$executeRaw`UPDATE email_enrollments SET state = 'stopped', stop_reason = ${reason}, next_due_at = NULL, updated_at = now() WHERE id = ${id}::uuid AND state IN ('active', 'paused')`;

export type DispatchResult =
  | { status: "pending_setup"; missing?: string }
  | { status: "not_due" | "not_activated" | "suppressed" | "sent" | "rejected" | "unknown" }
  | { status: "ineligible"; reason: string }
  | { status: "not_sent"; reason: string }
  | { status: "held"; ledger: string };

const stopSuppressed = (db: Db, id: string, reason: string) =>
  db.$executeRaw`UPDATE email_enrollments SET state = 'stopped', stop_reason = ${reason}, next_due_at = NULL, updated_at = now() WHERE id = ${id}::uuid AND state IN ('active', 'paused')`;

// Sends at most one step. The ledger row is claimed (unique per enrollment step)
// before transport; an existing row for the step is never sent again, so an unknown
// outcome is held for a person rather than retried. Suppression is checked at claim
// and again immediately before transport. Not scheduled anywhere yet.
export async function dispatchEnrollment(id: string, sender: EmailSender | null, now = new Date()): Promise<DispatchResult> {
  if (!sender) return { status: "pending_setup" };
  const claim = await prisma.$transaction(async tx => {
    const [e] = await tx.$queryRaw<{ lead_id: string; recipient: string; state: string; next_step: number; next_due_at: Date | null; steps: unknown; activated_at: Date | null }[]>`
      SELECT e.lead_id, e.recipient, e.state, e.next_step, e.next_due_at, v.steps, e.activated_at FROM email_enrollments e
      JOIN email_sequence_versions v ON v.id = e.version_id WHERE e.id = ${id}::uuid FOR UPDATE OF e`;
    if (!e || e.state !== "active" || !e.next_due_at || e.next_due_at > now) return { status: "not_due" } as const;
    if (!e.activated_at) return { status: "not_activated" } as const;
    const steps = stepsSchema.parse(e.steps);
    const step = steps[e.next_step];
    if (!step) return { status: "not_due" } as const;
    const reason = await suppressionFor(e.recipient, tx);
    if (reason) { await stopSuppressed(tx, id, reason); return { status: "suppressed" } as const; }
    const blocked = await eligibility(id, tx);
    if (blocked?.action === "stop") { await stopFor(tx, id, blocked.reason); return { status: "ineligible", reason: blocked.reason } as const; }
    if (blocked) return { status: "not_due" } as const;
    const [existing] = await tx.$queryRaw<{ state: string }[]>`SELECT state FROM email_sends WHERE enrollment_id = ${id}::uuid AND step = ${e.next_step}`;
    if (existing) return { status: "held", ledger: existing.state } as const;
    const lead = await tx.lead.findUnique({ where: { id: e.lead_id }, select: { contactName: true, businessName: true } });
    let message: { subject: string; text: string };
    try {
      message = renderStep(step, mergeValues(sender.identity, { first_name: firstName(lead?.contactName), business_name: lead?.businessName }));
    } catch (error) {
      if (error instanceof MissingMergeField) return { status: "pending_setup", missing: error.field } as const;
      throw error;
    }
    const key = `${id}:${e.next_step}`;
    const [row] = await tx.$queryRaw<{ id: string }[]>`INSERT INTO email_sends (enrollment_id, step, idempotency_key) VALUES (${id}::uuid, ${e.next_step}, ${key}) RETURNING id::text AS id`;
    return { status: "claimed", sendId: row.id, key, recipient: e.recipient, step: e.next_step, steps, message } as const;
  });
  if (claim.status !== "claimed") return claim;

  const reason = await suppressionFor(claim.recipient);
  if (reason) {
    await prisma.$executeRaw`UPDATE email_sends SET state = 'suppressed', settled_at = now() WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`;
    await stopSuppressed(prisma, id, reason);
    return { status: "suppressed" };
  }
  // Paused, stopped, held, DNC, trashed, email changed or reassigned after claim (including during a
  // slow token refresh): the transport calls this right before the provider request.
  const guard = async () => {
    const blocked = await eligibility(id);
    if (blocked?.action === "stop") await stopFor(prisma, id, blocked.reason);
    return blocked?.reason ?? null;
  };
  const early = await guard();
  if (early) {
    await prisma.$executeRaw`DELETE FROM email_sends WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`;
    return { status: "not_sent", reason: early };
  }
  let outcome: Awaited<ReturnType<EmailSender["send"]>>;
  try { outcome = await sender.send({ to: claim.recipient, subject: claim.message.subject, text: claim.message.text, idempotencyKey: claim.key }, guard); }
  catch { outcome = { kind: "unknown" }; }

  if (outcome.kind === "not_sent") {
    await prisma.$executeRaw`DELETE FROM email_sends WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`;
    return { status: "not_sent", reason: outcome.reason };
  }

  if (outcome.kind === "accepted") {
    const next = claim.step + 1;
    const more = next < claim.steps.length;
    const due = more ? addBusinessDays(now, claim.steps[next].delayBusinessDays) : null;
    await prisma.$transaction([
      prisma.$executeRaw`UPDATE email_sends SET state = 'sent', provider_message_id = ${outcome.providerMessageId}, settled_at = now() WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`,
      prisma.$executeRaw`UPDATE email_enrollments SET next_step = ${next}, next_due_at = ${due}, updated_at = now(),
        state = CASE WHEN ${!more} AND state IN ('active', 'paused') THEN 'completed' ELSE state END
        WHERE id = ${id}::uuid AND next_step = ${claim.step}`,
    ]);
    return { status: "sent" };
  }
  if (outcome.kind === "rejected") {
    const code = /^[a-z0-9_]{1,64}$/.test(outcome.code) ? outcome.code : "rejected";
    await prisma.$transaction([
      prisma.$executeRaw`UPDATE email_sends SET state = 'rejected', error_code = ${code}, settled_at = now() WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`,
      prisma.$executeRaw`UPDATE email_enrollments SET state = 'stopped', stop_reason = 'send_rejected', next_due_at = NULL, updated_at = now() WHERE id = ${id}::uuid AND state IN ('active', 'paused')`,
    ]);
    return { status: "rejected" };
  }
  await prisma.$transaction([
    prisma.$executeRaw`UPDATE email_sends SET state = 'unknown', settled_at = now() WHERE id = ${claim.sendId}::uuid AND state = 'claimed'`,
    prisma.$executeRaw`UPDATE email_enrollments SET next_due_at = NULL, updated_at = now() WHERE id = ${id}::uuid`,
  ]);
  return { status: "unknown" };
}
