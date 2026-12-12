import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SENDER = "brendan@get247roi.com";
export const SUBJECT = "Your 247ROI opportunity report";
export const TEXT = "Your requested opportunity report is attached as a PDF. It reflects the information supplied in discovery, not a commitment or approval to start work. Benefits are qualitative unless separately measured. Prices and delivery scope must be confirmed before purchase.";
export const FILENAME = "247roi-opportunity-report.pdf";
export const MAX_BYTES = 524288;
export type Receipt = { status: "accepted"; providerId: string } | { status: "unknown" | "failed" };
export type Envelope = { from: string; to: [string]; subject: string; text: string; attachments: [{ filename: string; content: string }] };
export type Reservation = { status: "reserved" } | { status: "collision" } | { status: "quota" } | Receipt;
export interface Ledger {
  reserve(id: string, hash: string, recipientHash: string): Promise<Reservation>;
  finish(id: string, hash: string, receipt: Receipt): Promise<void>;
}
export type Identity = { accountId: string; sender: string; token: string; scopes: string[] };
export interface Dependencies {
  ledger: Ledger;
  identity(): Promise<Identity | null>;
  transport(identity: Identity, envelope: Envelope, recheck: () => Promise<Identity | null>): Promise<Receipt>;
  enabled(): boolean;
  secret(): string | undefined;
  now?(): number;
}
export const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
export function validate(value: unknown): { deliveryId: string; envelope: Envelope } | null {
  if (!fields(value, ["deliveryId", "envelope"]) || typeof value.deliveryId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.deliveryId)) return null;
  const e = value.envelope;
  if (!fields(e, ["from", "to", "subject", "text", "attachments"]) || e.from !== SENDER || e.subject !== SUBJECT || e.text !== TEXT
    || !Array.isArray(e.to) || e.to.length !== 1 || typeof e.to[0] !== "string"
    || !Array.isArray(e.attachments) || e.attachments.length !== 1) return null;
  const to = e.to[0];
  if (to.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(to)) return null;
  const [local, domain] = to.split("@");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || domain.split(".").some(p => p.length > 63)) return null;
  const a = e.attachments[0];
  if (!fields(a, ["filename", "content"]) || a.filename !== FILENAME || typeof a.content !== "string"
    || a.content.length > MAX_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.content)) return null;
  const pdf = Buffer.from(a.content, "base64");
  if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-" || pdf.toString("base64") !== a.content) return null;
  return { deliveryId: value.deliveryId.toLowerCase(), envelope: e as Envelope };
}
function validIdentity(i: Identity | null): i is Identity {
  return !!i && i.sender === SENDER && /^[0-9]{1,30}$/.test(i.accountId) && !!i.token && i.scopes.includes("ZohoMail.messages.CREATE");
}
export function handler(d: Dependencies) {
  return async (request: Request): Promise<Response> => {
    const error = (status: number) => new Response("Request unavailable", { status, headers: { "Cache-Control": "no-store" } });
    const reply = (receipt: Receipt) => Response.json(receipt, { headers: { "Cache-Control": "no-store" } });
    const secret = d.secret();
    if (!d.enabled() || !secret || Buffer.byteLength(secret) < 32) return error(503);
    if (request.method !== "POST" || new URL(request.url).protocol !== "https:" || request.headers.has("origin")) return error(403);
    const timestamp = request.headers.get("x-report-time") ?? "";
    const signature = request.headers.get("x-report-signature") ?? "";
    if (!/^[0-9]{13}$/.test(timestamp) || Math.abs((d.now?.() ?? Date.now()) - Number(timestamp)) > 60000 || !/^[0-9a-f]{64}$/.test(signature)) return error(403);
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return error(403);
    if (Number(request.headers.get("content-length")) > MAX_BYTES) return error(413);
    let raw: Buffer;
    try {
      const reader = request.body?.getReader();
      if (!reader) return error(403);
      const chunks: Buffer[] = []; let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength; if (size > MAX_BYTES) return error(413);
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel().catch(() => {}); }
      raw = Buffer.concat(chunks);
    } catch { return error(403); }
    const expected = createHmac("sha256", secret).update(timestamp + ".").update(raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return error(403);
    let parsed: ReturnType<typeof validate>;
    try { parsed = validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))); } catch { return error(403); }
    if (!parsed) return error(403);
    const { deliveryId, envelope } = parsed;
    const hash = digest(raw);
    let identity: Identity | null;
    try { identity = await d.identity(); } catch { return error(503); }
    if (!validIdentity(identity)) return error(503);
    let claim: Reservation;
    try { claim = await d.ledger.reserve(deliveryId, hash, digest(envelope.to[0].toLowerCase())); } catch { return error(503); }
    if (claim.status === "collision") return error(409);
    if (claim.status === "quota") return error(503);
    if (claim.status !== "reserved") return reply(claim);
    const initial = identity;
    const recheck = async () => {
      if (!d.enabled() || d.secret() !== secret) return null;
      const next = await d.identity();
      return validIdentity(next) && next.accountId === initial.accountId ? next : null;
    };
    let outcome: Receipt;
    try { outcome = await d.transport(initial, envelope, recheck); } catch { outcome = { status: "unknown" }; }
    try { await d.ledger.finish(deliveryId, hash, outcome); } catch { return reply({ status: "unknown" }); }
    return reply(outcome);
  };
}
