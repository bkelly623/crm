import { prisma } from "@/lib/prisma";
import { recordStopEvent } from "@/lib/sequences/store";
import { FOLDER_SCOPE, ZOHO_MAIL_API } from "./config";
import { zohoAccessToken } from "./oauth";

// Sender-mailbox sync for reply, opt-out and bounce detection.
// The list API does not document which folder it reads when folderId is omitted, so every
// incoming folder is named explicitly:
//   GET /api/accounts/{accountId}/folders (ZohoMail.folders.READ)
//     https://www.zoho.com/mail/help/api/get-all-folder-details.html
//   GET /api/accounts/{accountId}/messages/view?folderId=… (ZohoMail.messages.READ)
//     https://www.zoho.com/mail/help/api/get-emails-list.html — sorted by date, newest first by default.
// Without the folder scope the sync fails, so automatic delivery stays held (self-tests do not sync).
// A sync that cannot finish returns ok:false and delivery holds. Messages that look like bounces
// but cannot be tied to a recipient are stored as needs_review, which also holds delivery.
const PAGE = 200;
const MAX_PAGES = 5;
const OVERLAP_MS = 6 * 60 * 60 * 1000;
const FIRST_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

export type SyncResult = { ok: true; processed: number; needsReview: number; folders: number } | { ok: false; reason: string };
// Folders that never hold incoming mail. Every other folder (Inbox, custom, Spam, Trash, Snoozed, unknown types) is scanned.
const OUTGOING_FOLDERS = new Set(["Sent", "Drafts", "Templates", "Outbox"]);
type Listed = { messageId: string; receivedMs: number; from: string; subject: string; summary: string };

const OPT_OUT = /\b(unsubscribe|opt[ -]?out|remove me|take me off|stop emailing|stop$|^stop\b)/im;
const BOUNCE_SUBJECT = /undeliver|delivery status notification|delivery failure|delivery has failed|returned mail|failure notice|could not be delivered|mail delivery failed/i;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

function address(raw: unknown) {
  if (typeof raw !== "string") return null;
  const match = /<([^>]+)>/.exec(raw)?.[1] ?? raw;
  const value = match.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+$/.test(value) ? value : null;
}

// Quoted history of our own email (which says 'Reply "unsubscribe"') is not the contact's words.
const ownWords = (summary: string) => summary.split(/\bOn .{0,200}? wrote\b|^>|-{2,} ?Original Message|\nFrom:/im)[0];

function parse(row: Record<string, unknown>): Listed | null {
  const messageId = typeof row.messageId === "string" && /^[0-9]{1,30}$/.test(row.messageId) ? row.messageId : null;
  const receivedMs = typeof row.receivedTime === "string" && /^[0-9]{1,15}$/.test(row.receivedTime) ? Number(row.receivedTime) : null;
  const from = address(row.fromAddress);
  if (!messageId || receivedMs === null || !from) return null;
  return { messageId, receivedMs, from, subject: typeof row.subject === "string" ? row.subject : "", summary: typeof row.summary === "string" ? row.summary : "" };
}

// Replies count only for enrollments that existed when the message arrived, so older mail from the same
// address is not a reply to the sequence. Opt-outs and bounces suppress the address whenever they were sent.
async function classify(message: Listed, sender: string) {
  const received = new Date(message.receivedMs);
  if (message.from === sender) return { kind: "ignored" as const, recipient: null };
  const bounce = /^(mailer-daemon|postmaster)@/.test(message.from) || BOUNCE_SUBJECT.test(message.subject);
  if (bounce) {
    const mentioned = [...new Set(`${message.subject}\n${message.summary}`.toLowerCase().match(EMAIL) ?? [])].filter(a => a !== sender);
    if (!mentioned.length) return { kind: "needs_review" as const, recipient: null };
    const known = await prisma.$queryRaw<{ recipient: string }[]>`
      SELECT DISTINCT recipient FROM email_enrollments WHERE recipient = ANY(${mentioned})`;
    return known.length === 1 ? { kind: "bounce" as const, recipient: known[0].recipient } : { kind: "needs_review" as const, recipient: null };
  }
  const [enrolled] = await prisma.$queryRaw<{ any: number; before: number }[]>`
    SELECT count(*)::int AS any, count(*) FILTER (WHERE created_at <= ${received})::int AS before FROM email_enrollments WHERE recipient = ${message.from}`;
  if (!enrolled.any) return { kind: "ignored" as const, recipient: null };
  if (OPT_OUT.test(`${message.subject}\n${ownWords(message.summary)}`)) return { kind: "opt_out" as const, recipient: message.from };
  return enrolled.before ? { kind: "reply" as const, recipient: message.from } : { kind: "ignored" as const, recipient: null };
}

export async function syncSenderMailbox(now = new Date()): Promise<SyncResult> {
  const token = await zohoAccessToken();
  if (token.kind !== "ok") return { ok: false, reason: token.reason };
  const [state] = await prisma.$queryRaw<{ watermark_ms: bigint; account_id: string }[]>`SELECT watermark_ms, account_id FROM email_mailbox_sync WHERE id = 'primary'`;
  let floor: number;
  if (state && state.account_id === token.accountId) floor = Number(state.watermark_ms);
  else {
    const [oldest] = await prisma.$queryRaw<{ at: Date | null }[]>`SELECT min(created_at) AS at FROM email_enrollments WHERE state IN ('active', 'paused')`;
    floor = Math.min(oldest.at?.getTime() ?? now.getTime(), now.getTime() - FIRST_LOOKBACK_MS);
  }
  const since = floor - OVERLAP_MS;
  if (!token.scopes.includes(FOLDER_SCOPE)) return { ok: false, reason: "folder_scope_missing" };
  const headers = { Accept: "application/json", Authorization: `Zoho-oauthtoken ${token.token}` };
  let folderIds: string[];
  try {
    const response = await fetch(`${ZOHO_MAIL_API}/api/accounts/${token.accountId}/folders`, { headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return { ok: false, reason: `folders_http_${response.status}` };
    const body = await response.json().catch(() => null) as { status?: { code?: unknown }; data?: unknown } | null;
    if (body?.status?.code !== 200 || !Array.isArray(body.data)) return { ok: false, reason: "folders_unexpected_shape" };
    const folders = body.data as Record<string, unknown>[];
    if (folders.some(f => typeof f.folderId !== "string" || !/^[0-9]{1,30}$/.test(f.folderId) || typeof f.folderType !== "string")) return { ok: false, reason: "folders_unexpected_shape" };
    if (!folders.some(f => f.folderType === "Inbox")) return { ok: false, reason: "folders_no_inbox" };
    folderIds = folders.filter(f => !OUTGOING_FOLDERS.has(f.folderType as string)).map(f => f.folderId as string);
  } catch { return { ok: false, reason: "folders_unreachable" }; }

  const messages: Listed[] = [];
  for (const folderId of folderIds) {
  let complete = false;
  for (let page = 0; page < MAX_PAGES && !complete; page++) {
    const url = `${ZOHO_MAIL_API}/api/accounts/${token.accountId}/messages/view?folderId=${folderId}&start=${page * PAGE + 1}&limit=${PAGE}&sortBy=date&sortorder=false`;
    let body: { status?: { code?: unknown }; data?: unknown } | null;
    try {
      const response = await fetch(url, { headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return { ok: false, reason: `list_http_${response.status}` };
      body = await response.json().catch(() => null);
    } catch { return { ok: false, reason: "list_unreachable" }; }
    if (body?.status?.code !== 200 || !Array.isArray(body.data)) return { ok: false, reason: "list_unexpected_shape" };
    for (const raw of body.data as Record<string, unknown>[]) {
      const message = parse(raw);
      if (!message) return { ok: false, reason: "list_unexpected_message" };
      if (message.receivedMs < since) { complete = true; break; }
      messages.push(message);
    }
    if (body.data.length < PAGE) complete = true;
  }
  if (!complete) return { ok: false, reason: "backlog_too_large" };
  }

  let processed = 0;
  for (const message of messages) {
    const [seen] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM email_mailbox_events WHERE provider_message_id = ${message.messageId}`;
    if (seen.n) continue;
    const { kind, recipient } = await classify(message, token.sender);
    if (kind === "reply") await recordStopEvent(kind, recipient!, new Date(message.receivedMs));
    else if (kind === "opt_out" || kind === "bounce") await recordStopEvent(kind, recipient!);
    await prisma.$executeRaw`
      INSERT INTO email_mailbox_events (provider_message_id, received_at, from_address, kind, recipient)
      VALUES (${message.messageId}, ${new Date(message.receivedMs)}, ${message.from}, ${kind}, ${recipient})
      ON CONFLICT (provider_message_id) DO NOTHING`;
    processed++;
  }
  const watermark = Math.max(floor, ...messages.map(m => m.receivedMs));
  await prisma.$executeRaw`
    INSERT INTO email_mailbox_sync (id, watermark_ms, synced_at, account_id, folders_scanned) VALUES ('primary', ${watermark}, ${now}, ${token.accountId}, ${folderIds.length})
    ON CONFLICT (id) DO UPDATE SET watermark_ms = EXCLUDED.watermark_ms, synced_at = EXCLUDED.synced_at, account_id = EXCLUDED.account_id, folders_scanned = EXCLUDED.folders_scanned`;
  const [review] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM email_mailbox_events WHERE kind = 'needs_review' AND reviewed_at IS NULL`;
  return { ok: true, processed, needsReview: review.n, folders: folderIds.length };
}
