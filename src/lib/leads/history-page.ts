import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { leadAttempts, type LeadAttempt } from "@/lib/leads/attempt-history";
import { answerColumnsPresent, callEvidence, intentEvidence } from "@/lib/leads/answer-evidence";

// Canonical order: millisecond time descending, then prefixed id ("call:…", "intent:…")
// ascending by code point. SQL matches it with date_trunc and COLLATE "C".
export type HistoryCursor = { at: string; id: string };
export type HistoryCall = { id: string; status: string; startedAt: Date; twilioCallSid: string | null; providerCallId: string | null; recordingUrl: string | null; durationSeconds?: number | null; providerAnsweredAt?: Date | null; providerEndedAt?: Date | null };
export type HistoryIntent = { id: string; state: string; created_at: Date; parent_call_sid: string | null; child_call_sid: string | null; telnyx_parent_call_control_id: string | null; telnyx_child_call_control_id: string | null; finished_at: Date | null; child_status?: string | null; telnyx_child_answered_at?: Date | null; telnyx_child_ended_at?: Date | null };
export interface HistorySource {
  // At most `take` rows strictly after `after` in canonical order; timestamps already truncated to milliseconds.
  calls(leadId: string, after: HistoryCursor | null, take: number): Promise<HistoryCall[]>;
  intents(leadId: string, after: HistoryCursor | null, take: number): Promise<HistoryIntent[]>;
  // Child leg ids among `children` that are stored on this lead's call rows.
  storedChildren(leadId: string, children: string[]): Promise<Set<string>>;
}

const position = (key: Prisma.Sql, prefixed: Prisma.Sql, after: HistoryCursor | null) => after
  ? Prisma.sql`AND (${key} < ${after.at}::timestamptz OR (${key} = ${after.at}::timestamptz AND ${prefixed} > ${after.id} COLLATE "C"))`
  : Prisma.empty;
const callKey = Prisma.sql`date_trunc('milliseconds', started_at)`;
const intentKey = Prisma.sql`date_trunc('milliseconds', created_at)`;
export const prismaHistorySource: HistorySource = {
  async calls(leadId, after, take) {
    const evidence = callEvidence(await answerColumnsPresent());
    return prisma.$queryRaw<HistoryCall[]>`
      SELECT id, status, ${callKey} AS "startedAt", twilio_call_sid AS "twilioCallSid", provider_call_id AS "providerCallId", recording_url AS "recordingUrl",
        duration_seconds AS "durationSeconds", ${evidence.answeredAt} AS "providerAnsweredAt", ${evidence.endedAt} AS "providerEndedAt"
      FROM calls WHERE lead_id = ${leadId} ${position(callKey, Prisma.sql`('call:' || id) COLLATE "C"`, after)}
      ORDER BY ${callKey} DESC, id COLLATE "C" ASC LIMIT ${take}`;
  },
  async intents(leadId, after, take) {
    const evidence = intentEvidence(await answerColumnsPresent());
    return prisma.$queryRaw<HistoryIntent[]>`
      SELECT id::text AS id, state, ${intentKey} AS created_at, parent_call_sid, child_call_sid, telnyx_parent_call_control_id, telnyx_child_call_control_id, finished_at,
        ${evidence.childStatus} AS child_status, ${evidence.answeredAt} AS telnyx_child_answered_at, ${evidence.endedAt} AS telnyx_child_ended_at
      FROM call_intents WHERE lead_id = ${leadId} ${position(intentKey, Prisma.sql`('intent:' || id::text) COLLATE "C"`, after)}
      ORDER BY ${intentKey} DESC, id::text COLLATE "C" ASC LIMIT ${take}`;
  },
  async storedChildren(leadId, children) {
    if (!children.length) return new Set();
    const rows = await prisma.$queryRaw<{ twilio_call_sid: string | null; provider_call_id: string | null }[]>`
      SELECT twilio_call_sid, provider_call_id FROM calls
      WHERE lead_id = ${leadId} AND (twilio_call_sid IN (${Prisma.join(children)}) OR provider_call_id IN (${Prisma.join(children)}))`;
    return new Set(rows.flatMap(row => [row.twilio_call_sid, row.provider_call_id]).filter((v): v is string => Boolean(v)));
  },
};

// Literal match only: Postgres renders uuids lowercase, so nothing is normalized.
const cursorId = /^(call:[A-Za-z0-9_-]{1,64}|intent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export function parseHistoryCursor(at: string | null, id: string | null): HistoryCursor | null | "invalid" {
  if (at === null && id === null) return null;
  if (!at || !id || !cursorId.test(id)) return "invalid";
  const date = new Date(at);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== at) return "invalid";
  return { at, id };
}

export const compareHistory = (a: HistoryCursor, b: HistoryCursor) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

type Batch = { attempts: LeadAttempt[]; last: HistoryCursor | null; rows: number };
class Stream {
  buffer: LeadAttempt[] = [];
  done = false;
  fetched = false;
  constructor(public pos: HistoryCursor | null, private load: (after: HistoryCursor | null) => Promise<Batch>, private take: number) {}
  async refill() {
    const batch = await this.load(this.pos);
    this.fetched = true;
    if (batch.last) this.pos = batch.last;
    if (batch.rows < this.take) this.done = true;
    this.buffer = batch.attempts;
    return batch.rows;
  }
}

// Keyset page over both sources. Each source is scanned in bounded batches from its
// own position and merged, so ties of any size and filtered duplicate intents never
// cause gaps or a false end. `next` is null only when both sources are exhausted; if
// the scan budget runs out first, `next` is the scan position, even on a short page.
export async function leadHistoryPage(leadId: string, cursor: HistoryCursor | null, limit = 25, source: HistorySource = prismaHistorySource, scanBudget = 500) {
  const take = limit + 1;
  const calls = new Stream(cursor, async after => {
    const rows = await source.calls(leadId, after, take);
    const last = rows.at(-1);
    return {
      rows: rows.length,
      last: last ? { at: last.startedAt.toISOString(), id: `call:${last.id}` } : null,
      attempts: leadAttempts({ calls: rows.map(c => ({ id: c.id, status: c.status, startedAt: c.startedAt, recordingUrl: c.recordingUrl, durationSeconds: c.durationSeconds, providerCallId: c.providerCallId, twilioCallSid: c.twilioCallSid, providerAnsweredAt: c.providerAnsweredAt, providerEndedAt: c.providerEndedAt })) }),
    };
  }, take);
  const intents = new Stream(cursor, async after => {
    const rows = await source.intents(leadId, after, take);
    const childOf = (i: HistoryIntent) => i.child_call_sid || i.telnyx_child_call_control_id;
    const stored = await source.storedChildren(leadId, rows.map(childOf).filter((v): v is string => Boolean(v)));
    const last = rows.at(-1);
    return {
      rows: rows.length,
      last: last ? { at: last.created_at.toISOString(), id: `intent:${last.id}` } : null,
      attempts: leadAttempts({ callIntents: rows
        .filter(i => { const child = childOf(i); return !child || !stored.has(child); })
        .map(i => ({ id: i.id, state: i.state, createdAt: i.created_at, parentCallSid: i.parent_call_sid, childCallSid: i.child_call_sid, telnyxParentCallControlId: i.telnyx_parent_call_control_id, telnyxChildCallControlId: i.telnyx_child_call_control_id, finishedAt: i.finished_at, childStatus: i.child_status, telnyxChildAnsweredAt: i.telnyx_child_answered_at, telnyxChildEndedAt: i.telnyx_child_ended_at })) }),
    };
  }, take);
  const page: LeadAttempt[] = [];
  let scanned = 0;
  for (;;) {
    // A stream with an empty buffer needs a refill unless its scan position is already
    // at or past the other stream's head, which is then provably next.
    const pending = [calls, intents].filter(s => !s.buffer.length && !s.done);
    const heads = [calls, intents].filter(s => s.buffer.length).map(s => s.buffer[0]);
    const earliest = heads.length ? heads.reduce((a, b) => compareHistory(a, b) <= 0 ? a : b) : null;
    const blocking = pending.filter(s => !earliest || !s.pos || compareHistory(s.pos, earliest) < 0)
      .sort((a, b) => !a.pos ? -1 : !b.pos ? 1 : compareHistory(a.pos, b.pos));
    if (blocking.length) {
      const stream = blocking[0];
      if (stream.fetched && scanned >= scanBudget) return { attempts: page, next: stream.pos };
      scanned += await stream.refill();
      continue;
    }
    if (!earliest) return { attempts: page, next: null };
    if (page.length === limit) { const last = page[limit - 1]; return { attempts: page, next: { at: last.at, id: last.id } }; }
    page.push(earliest);
    (calls.buffer[0] === earliest ? calls : intents).buffer.shift();
  }
}
