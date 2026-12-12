import "server-only";
import { BUSINESS_NUMBER, consentFromText, type BusinessSmsConfig } from "./business-config";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

export class ProviderError extends Error {}

const API = "https://api.twilio.com/2010-04-01/Accounts";
export const PAGE_SIZE = 50;
const TIMEOUT_MS = 15_000;
const MAX_FETCHES_PER_REQUEST = 6;
const sidPattern = /^(SM|MM)[0-9a-fA-F]{32}$/;
const tokenPattern = /^PA(?:(?:SM|MM))?[0-9a-fA-F]{32}$/;

export type BusinessMessage = {
  sid: string; direction: "inbound" | "outbound"; from: string; to: string; body: string;
  at: string; dateSent: string | null; dateCreated: string | null; status: string;
  errorCode: number | null; errorMessage: string | null; numMedia: number; numSegments: number | null;
};

const text = (value: unknown) => typeof value === "string" ? value : "";
const when = (value: unknown) => { const d = new Date(text(value)); return text(value) && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

// Direction comes from the owned number, not from a provider label, so every row is
// provably either to or from +16103003001. Anything else is refused, not silently shown.
export function normalizeMessage(raw: unknown): BusinessMessage {
  const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const sid = text(m.sid), from = text(m.from), to = text(m.to);
  const dateSent = when(m.date_sent), dateCreated = when(m.date_created);
  const at = dateSent ?? dateCreated;
  if (!sidPattern.test(sid) || !at || typeof m.body !== "string") throw new ProviderError("The provider returned a malformed message.");
  if ((from === BUSINESS_NUMBER) === (to === BUSINESS_NUMBER)) throw new ProviderError("The provider returned a message outside the business number.");
  const code = typeof m.error_code === "number" ? m.error_code : Number.isInteger(Number(m.error_code)) && m.error_code !== null && m.error_code !== "" ? Number(m.error_code) : null;
  const segments = Number(m.num_segments);
  return {
    sid, direction: from === BUSINESS_NUMBER ? "outbound" : "inbound", from, to, body: m.body, at, dateSent, dateCreated,
    status: text(m.status) || "unknown", errorCode: code, errorMessage: text(m.error_message) || null,
    numMedia: Number.isFinite(Number(m.num_media)) ? Number(m.num_media) : 0, numSegments: Number.isFinite(segments) && m.num_segments !== null && m.num_segments !== "" ? segments : null,
  };
}

const newer = (a: BusinessMessage, b: BusinessMessage) => a.at !== b.at ? a.at > b.at : a.sid > b.sid;

type Stream = "in" | "out";
type Position = { page: number; token: string | null; skip: number } | "done";
export type HistoryCursor = { in: Position; out: Position };

const START: Position = { page: 0, token: null, skip: 0 };
const positionOk = (p: unknown): p is Position => p === "done" || (!!p && typeof p === "object" && Number.isInteger((p as Position & object & { page: number }).page) && (p as { page: number }).page >= 0 && (p as { page: number }).page < 100000
  && ((p as { token: unknown }).token === null || (typeof (p as { token: unknown }).token === "string" && tokenPattern.test((p as { token: string }).token)))
  && Number.isInteger((p as { skip: number }).skip) && (p as { skip: number }).skip >= 0 && (p as { skip: number }).skip <= PAGE_SIZE
  && Object.keys(p as object).every(k => ["page", "token", "skip"].includes(k)));

export const encodeCursor = (cursor: HistoryCursor) => Buffer.from(JSON.stringify(cursor)).toString("base64url");
// The cursor is opaque but never trusted: it holds only a page number, a PageToken and a skip count.
// The provider URL is always rebuilt server-side from the fixed number and validated remote.
export function decodeCursor(raw: string | null): HistoryCursor | null | "invalid" {
  if (raw === null) return null;
  if (!raw || raw.length > 400 || !/^[A-Za-z0-9_-]+$/.test(raw)) return "invalid";
  try {
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Object.keys(value).sort().join() !== "in,out" || !positionOk(value.in) || !positionOk(value.out)) return "invalid";
    return { in: value.in as Position, out: value.out as Position };
  } catch { return "invalid"; }
}

function filters(stream: Stream, remote: string | null): [string, string][] {
  return stream === "in" ? [...(remote ? [["From", remote] as [string, string]] : []), ["To", BUSINESS_NUMBER]] : [["From", BUSINESS_NUMBER], ...(remote ? [["To", remote] as [string, string]] : [])];
}

type Page = { messages: BusinessMessage[]; next: { page: number; token: string } | null };

async function getJson(config: BusinessSmsConfig, url: string, fetchImpl: FetchLike): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method: "GET", cache: "no-store", redirect: "error", signal: controller.signal, headers: { Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`, Accept: "application/json" } });
    if (!res.ok) throw new ProviderError(`The provider refused the history request (${res.status}).`);
    const data = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (!data || !Array.isArray(data.messages)) throw new ProviderError("The provider returned an unreadable history response.");
    return data;
  } catch (reason) {
    if (reason instanceof ProviderError) throw reason;
    throw new ProviderError("The provider could not be reached for history.");
  } finally { clearTimeout(timer); }
}

// Parses next_page_uri defensively: only Page/PageToken are taken, and only if the path and the
// From/To filters are exactly the ones we asked for. A foreign host/path/filter is ignored as an error.
function nextOf(config: BusinessSmsConfig, uri: unknown, expected: [string, string][]): Page["next"] {
  if (uri === null || uri === undefined || uri === "") return null;
  if (typeof uri !== "string") throw new ProviderError("The provider returned an invalid next page.");
  let url: URL;
  try { url = new URL(uri, "https://api.twilio.com"); } catch { throw new ProviderError("The provider returned an invalid next page."); }
  const page = Number(url.searchParams.get("Page")), token = url.searchParams.get("PageToken") ?? "";
  const keys = [...url.searchParams.keys()];
  const okFilters = new Set(keys).size === keys.length && keys.every(k => ["From", "To", "PageSize", "Page", "PageToken"].includes(k))
    && expected.every(([k, v]) => url.searchParams.get(k) === v) && ["From", "To"].every(k => expected.some(([e]) => e === k) || !url.searchParams.has(k));
  if (url.origin !== "https://api.twilio.com" || url.pathname !== `/2010-04-01/Accounts/${config.accountSid}/Messages.json` || !okFilters || !Number.isInteger(page) || page < 0 || !tokenPattern.test(token))
    throw new ProviderError("The provider returned an unexpected next page.");
  return { page, token };
}

export async function fetchStreamPage(config: BusinessSmsConfig, stream: Stream, remote: string | null, position: { page: number; token: string | null }, pageSize: number, fetchImpl: FetchLike): Promise<Page> {
  const expected = filters(stream, remote);
  const params = new URLSearchParams([...expected, ["PageSize", String(pageSize)]]);
  if (position.token) { params.set("Page", String(position.page)); params.set("PageToken", position.token); }
  const data = await getJson(config, `${API}/${config.accountSid}/Messages.json?${params}`, fetchImpl);
  const messages = (data.messages as unknown[]).map(normalizeMessage);
  for (const m of messages) {
    const scoped = stream === "in" ? m.direction === "inbound" && (!remote || m.from === remote) : m.direction === "outbound" && (!remote || m.to === remote);
    if (!scoped) throw new ProviderError("The provider returned a message outside the requested conversation.");
  }
  return { messages, next: nextOf(config, data.next_page_uri, expected) };
}

type Live = { stream: Stream; page: { page: number; token: string | null }; items: BusinessMessage[]; next: Page["next"]; pos: number; done: boolean };

// Inbound and outbound are separate provider queries (each strictly scoped to the owned number),
// merged newest-first. The cursor records exactly how far each side was consumed, so older pages
// continue without gaps or duplicates and `next` is non-null whenever anything older may exist.
export async function fetchHistory(config: BusinessSmsConfig, opts: { remote: string | null; cursor: HistoryCursor | null; limit?: number }, fetchImpl: FetchLike = defaultFetch): Promise<{ messages: BusinessMessage[]; next: HistoryCursor | null }> {
  const limit = opts.limit ?? PAGE_SIZE;
  const start = opts.cursor ?? { in: START, out: START };
  let fetches = 0;
  const open = async (stream: Stream, position: Position): Promise<Live> => {
    if (position === "done") return { stream, page: { page: 0, token: null }, items: [], next: null, pos: 0, done: true };
    fetches++;
    const page = await fetchStreamPage(config, stream, opts.remote, position, PAGE_SIZE, fetchImpl);
    return { stream, page: { page: position.page, token: position.token }, items: page.messages, next: page.next, pos: Math.min(position.skip, page.messages.length), done: false };
  };
  const live = await Promise.all([open("in", start.in), open("out", start.out)]);
  const out: BusinessMessage[] = [];
  const seen = new Set<string>();
  while (out.length < limit) {
    let stalled = false;
    for (const s of live) {
      if (s.done || s.pos < s.items.length) continue;
      if (!s.next) { s.done = true; continue; }
      if (fetches >= MAX_FETCHES_PER_REQUEST) { stalled = true; continue; }
      fetches++;
      const page = await fetchStreamPage(config, s.stream, opts.remote, s.next, PAGE_SIZE, fetchImpl);
      s.page = s.next; s.items = page.messages; s.next = page.next; s.pos = 0;
    }
    const heads = live.filter(s => !s.done && s.pos < s.items.length);
    if (!heads.length || stalled) break;
    const best = heads.reduce((a, b) => newer(b.items[b.pos], a.items[a.pos]) ? b : a);
    const message = best.items[best.pos++];
    if (!seen.has(message.sid)) { seen.add(message.sid); out.push(message); }
  }
  const position = (s: Live): Position => {
    if (s.done) return "done";
    if (s.pos >= s.items.length) return s.next ? { page: s.next.page, token: s.next.token, skip: 0 } : "done";
    return { page: s.page.page, token: s.page.token, skip: s.pos };
  };
  const [i, o] = live.map(position);
  return { messages: out, next: i === "done" && o === "done" ? null : { in: i, out: o } };
}

export type Party = { remote: string; lastAt: string; lastDirection: "inbound" | "outbound"; lastStatus: string; preview: string; count: number; lastSid: string };
export function groupParties(messages: BusinessMessage[]): Party[] {
  const map = new Map<string, Party>();
  for (const m of messages) {
    const remote = m.direction === "inbound" ? m.from : m.to;
    const party = map.get(remote);
    if (!party) map.set(remote, { remote, lastAt: m.at, lastDirection: m.direction, lastStatus: m.status, preview: m.body.slice(0, 140), count: 1, lastSid: m.sid });
    else party.count++;
  }
  return [...map.values()];
}

// Latest STOP/START-style inbound text decides. Fails closed: if the history cannot be read, or
// the scan limit is hit before a decision, the caller must not send.
export async function latestConsent(config: BusinessSmsConfig, remote: string, fetchImpl: FetchLike = defaultFetch): Promise<{ state: "opted_out" | "opted_in" | "none"; sid: string | null }> {
  let position: { page: number; token: string | null } = { page: 0, token: null };
  for (let i = 0; i < 10; i++) {
    const page = await fetchStreamPage(config, "in", remote, position, 200, fetchImpl);
    const hit = [...page.messages].sort((a, b) => newer(a, b) ? -1 : 1).find(m => consentFromText(m.body) !== null);
    if (hit) return { state: consentFromText(hit.body)!, sid: hit.sid };
    if (!page.next) return { state: "none", sid: null };
    position = page.next;
  }
  throw new ProviderError("STOP history is too long to verify.");
}

export type PostOutcome =
  | { kind: "sent"; sid: string; status: string }
  | { kind: "rejected"; error: string; code: number | null }
  | { kind: "unknown"; error: string };

// The only provider POST in the product. From is the constant; only To and Body vary.
// No retry: anything not clearly accepted or clearly refused is "unknown".
export async function postMessage(config: BusinessSmsConfig, input: { to: string; body: string }, fetchImpl: FetchLike = defaultFetch): Promise<PostOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${API}/${config.accountSid}/Messages.json`, {
      method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
      headers: { Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ From: BUSINESS_NUMBER, To: input.to, Body: input.body }).toString(),
    });
    const data = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (res.status >= 200 && res.status < 300) {
      return data && typeof data.sid === "string" && sidPattern.test(data.sid) ? { kind: "sent", sid: data.sid, status: text(data.status) || "queued" } : { kind: "unknown", error: "The provider answered without a message id. The message may or may not have been sent; check history before sending again." };
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && data && typeof data.message === "string") {
      const code = typeof data.code === "number" ? data.code : null;
      return { kind: "rejected", code, error: `${code ? `Provider error ${code}: ` : ""}${data.message}`.slice(0, 300) };
    }
    return { kind: "unknown", error: `The provider answered ${res.status}. The message may or may not have been sent; check history before sending again.` };
  } catch {
    return { kind: "unknown", error: "The request to the provider did not complete (timeout or network error). The message may or may not have been sent; check history before sending again." };
  } finally { clearTimeout(timer); }
}
