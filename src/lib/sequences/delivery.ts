import { prisma } from "@/lib/prisma";
import { zohoAccessToken } from "@/lib/zoho/oauth";
import { zohoEmailSender, zohoSend } from "@/lib/zoho/sender";
import { syncSenderMailbox, type SyncResult } from "@/lib/zoho/mailbox";
import { currentVersion, dispatchEnrollment, type DispatchResult } from "./store";
import { mergeValues, type SenderIdentity } from "./sender";
import { COMPANY_NAME, DEFAULT_SIGNATURE_PHONE, MissingMergeField, SAMPLE_LEAD, SENDER_NAME, WEBSITE, renderStep } from "./templates";

// signaturePhone falls back to the number published on the website; demoPhone is optional.
export type SenderProfile = { signaturePhone: string; phoneIsDefault: boolean; demoPhone: string | null; postalAddress: string | null; releasedAt: string | null };
export const TEST_POSTAL_PLACEHOLDER = "[Postal address not set: required before any prospect email]";

export async function senderProfile(): Promise<SenderProfile> {
  const [row] = await prisma.$queryRaw<{ signature_phone: string | null; demo_phone: string | null; postal_address: string | null; delivery_released_at: Date | null }[]>`
    SELECT signature_phone, demo_phone, postal_address, delivery_released_at FROM email_sender_profile WHERE id = 'primary'`;
  return {
    signaturePhone: row?.signature_phone ?? DEFAULT_SIGNATURE_PHONE, phoneIsDefault: !row?.signature_phone,
    demoPhone: row?.demo_phone ?? null, postalAddress: row?.postal_address ?? null, releasedAt: row?.delivery_released_at?.toISOString() ?? null,
  };
}

export async function deliveryReleased() {
  try { return (await senderProfile()).releasedAt !== null; } catch { return false; }
}

export const identityFor = (profile: SenderProfile, senderEmail: string): SenderIdentity => ({
  senderName: SENDER_NAME, companyName: COMPANY_NAME, website: WEBSITE, senderEmail,
  signaturePhone: profile.signaturePhone, postalAddress: profile.postalAddress, demoPhone: profile.demoPhone,
});

export const missingProfile = (p: SenderProfile) => (p.postalAddress ? [] : ["postal address"]);

export async function saveSenderProfile(input: { signaturePhone: string | null; demoPhone: string | null; postalAddress: string | null }, actorId: string) {
  await prisma.$executeRaw`
    INSERT INTO email_sender_profile (id, signature_phone, demo_phone, postal_address, updated_by, updated_at)
    VALUES ('primary', ${input.signaturePhone}, ${input.demoPhone}, ${input.postalAddress}, ${actorId}::uuid, now())
    ON CONFLICT (id) DO UPDATE SET signature_phone = EXCLUDED.signature_phone, demo_phone = EXCLUDED.demo_phone,
      postal_address = EXCLUDED.postal_address, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

// Release opens scheduled delivery for activated enrollments only. Requires a postal address, a usable
// Zoho connection and a complete mailbox sync across all incoming folders. Hold closes it immediately.
export async function setRelease(release: boolean, actorId: string): Promise<"ok" | "profile_incomplete" | "not_connected" | { mailbox: string }> {
  if (!release) {
    await prisma.$executeRaw`UPDATE email_sender_profile SET delivery_released_at = NULL, delivery_released_by = NULL, updated_at = now() WHERE id = 'primary'`;
    return "ok";
  }
  if (missingProfile(await senderProfile()).length) return "profile_incomplete";
  if ((await zohoAccessToken()).kind !== "ok") return "not_connected";
  const sync = await syncSenderMailbox();
  if (!sync.ok) return { mailbox: sync.reason };
  if (sync.needsReview) return { mailbox: "needs_review" };
  await prisma.$executeRaw`UPDATE email_sender_profile SET delivery_released_at = now(), delivery_released_by = ${actorId}::uuid, updated_at = now() WHERE id = 'primary'`;
  return "ok";
}

export type TestResult =
  | { status: "sent"; providerMessageId: string; recipient: string }
  | { status: "rejected" | "unknown" | "not_sent"; recipient: string }
  | { status: "not_ready"; reason: string }
  | { status: "too_soon" | "invalid_step" };

// Sends one step, marked TEST with sample lead data, to the verified sender mailbox only.
// Separate ledger; no lead, enrollment or schedule is touched. Retrying the same client key replays.
// Works before the postal address exists (a visible placeholder is used) and without mailbox sync.
export async function sendTestEmail(input: { actorId: string; clientKey: string; step: number }): Promise<TestResult> {
  const [replay] = await prisma.$queryRaw<{ state: string; provider_message_id: string | null; recipient: string; actor_id: string }[]>`
    SELECT state, provider_message_id, recipient, actor_id::text AS actor_id FROM email_test_sends WHERE client_key = ${input.clientKey}::uuid`;
  if (replay) {
    if (replay.actor_id !== input.actorId) return { status: "not_ready", reason: "key_conflict" };
    return replay.state === "sent" ? { status: "sent", providerMessageId: replay.provider_message_id!, recipient: replay.recipient }
      : { status: replay.state === "claimed" ? "unknown" : replay.state as "rejected" | "unknown" | "not_sent", recipient: replay.recipient };
  }
  const token = await zohoAccessToken();
  if (token.kind !== "ok") return { status: "not_ready", reason: token.reason };
  const profile = await senderProfile();
  const version = await currentVersion();
  const step = version.steps[input.step];
  if (!step) return { status: "invalid_step" };
  let message: { subject: string; text: string };
  try { message = renderStep(step, mergeValues(identityFor({ ...profile, postalAddress: profile.postalAddress ?? TEST_POSTAL_PLACEHOLDER }, token.sender), SAMPLE_LEAD)); }
  catch (error) { if (error instanceof MissingMergeField) return { status: "not_ready", reason: `missing ${error.field}` }; throw error; }
  const [claim] = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO email_test_sends (client_key, actor_id, version_id, step, recipient)
    SELECT ${input.clientKey}::uuid, ${input.actorId}::uuid, ${version.id}::uuid, ${input.step}, ${token.sender}
    WHERE NOT EXISTS (SELECT 1 FROM email_test_sends WHERE created_at > now() - interval '30 seconds')
    ON CONFLICT (client_key) DO NOTHING RETURNING id::text AS id`;
  if (!claim) return { status: "too_soon" };
  const outcome = await zohoSend(token, {
    to: token.sender, idempotencyKey: `test:${input.clientKey}`,
    subject: `[TEST] ${message.subject}`,
    text: `TEST EMAIL: sample lead data, sent only to ${token.sender}. Not sent to any lead.\n\n${message.text}`,
  }).catch(() => ({ kind: "unknown" as const }));
  if (outcome.kind === "accepted") {
    await prisma.$executeRaw`UPDATE email_test_sends SET state = 'sent', provider_message_id = ${outcome.providerMessageId}, settled_at = now() WHERE id = ${claim.id}::uuid`;
    return { status: "sent", providerMessageId: outcome.providerMessageId, recipient: token.sender };
  }
  const state = outcome.kind === "rejected" ? "rejected" : outcome.kind === "not_sent" ? "not_sent" : "unknown";
  const code = outcome.kind === "rejected" ? outcome.code : outcome.kind === "not_sent" ? outcome.reason : null;
  await prisma.$executeRaw`UPDATE email_test_sends SET state = ${state}, error_code = ${code && /^[a-z0-9_]{1,64}$/.test(code) ? code : null}, settled_at = now() WHERE id = ${claim.id}::uuid`;
  return { status: state, recipient: token.sender };
}

export type RunResult =
  | { status: "held"; reason: string; sync?: SyncResult }
  | { status: "ran"; sync: SyncResult; results: { id: string; result: DispatchResult }[] };

// Scheduler entry: gates, then a mailbox sync, then at most `limit` due activated enrollments.
// Any unknown or not_sent outcome stops the batch.
export async function runDueDispatch(now = new Date(), limit = 10): Promise<RunResult> {
  const profile = await senderProfile();
  if (!profile.releasedAt) return { status: "held", reason: "not_released" };
  const missing = missingProfile(profile);
  if (missing.length) return { status: "held", reason: "profile_incomplete" };
  const token = await zohoAccessToken();
  if (token.kind !== "ok") return { status: "held", reason: `sender_${token.reason}` };
  const sync = await syncSenderMailbox(now);
  if (!sync.ok) return { status: "held", reason: "mailbox_sync_failed", sync };
  if (sync.needsReview) return { status: "held", reason: "mailbox_needs_review", sync };
  const due = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM email_enrollments
    WHERE state = 'active' AND activated_at IS NOT NULL AND next_due_at <= ${now}
    ORDER BY next_due_at, id LIMIT ${limit}`;
  const sender = zohoEmailSender(identityFor(profile, token.sender));
  const results: { id: string; result: DispatchResult }[] = [];
  for (const { id } of due) {
    const result = await dispatchEnrollment(id, sender, now);
    results.push({ id, result });
    if (result.status === "unknown" || result.status === "not_sent" || result.status === "pending_setup") break;
  }
  return { status: "ran", sync, results };
}
