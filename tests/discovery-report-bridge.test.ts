import { createHmac, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { handler, FILENAME, SENDER, SUBJECT, TEXT, MAX_BYTES, type Ledger, type Receipt, type Reservation, type Identity } from "../src/lib/discovery-report/core";
import { transport } from "../src/lib/discovery-report/transport";
const secret = "synthetic-test-only-key-not-a-secret-123456";
const now = 1800000000000;
const identity: Identity = { accountId: "12345", sender: SENDER, token: "synthetic-only", scopes: ["ZohoMail.messages.CREATE"] };
const envelope = () => ({ from: SENDER, to: ["brendan@get247roi.com"] as [string], subject: SUBJECT, text: TEXT,
  attachments: [{ filename: FILENAME, content: Buffer.from("%PDF-1.4\nsynthetic-test").toString("base64") }] as [{ filename: string; content: string }] });
const input = () => ({ deliveryId: randomUUID(), envelope: envelope() });
function request(body: unknown, timestamp = now, extra: Record<string, string> = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("https://crm-sepia-xi.vercel.app/api/integrations/discovery-report", { method: "POST", body: raw,
    headers: { "content-type": "application/json", "x-report-time": String(timestamp),
      "x-report-signature": createHmac("sha256", secret).update(timestamp + "." + raw).digest("hex"), ...extra } });
}
// In-memory atomic reference model; actual PostgreSQL concurrency is separately tested.
function memoryLedger() {
  const rows = new Map<string, { hash: string; recipient: string; receipt?: Receipt }>();
  const ledger: Ledger = {
    reserve: vi.fn(async (id, hash, recipient): Promise<Reservation> => {
      const prior = rows.get(id);
      if (prior) return prior.hash !== hash ? { status: "collision" } : prior.receipt ?? { status: "unknown" };
      if (rows.size >= 30 || [...rows.values()].filter(r => r.recipient === recipient).length >= 3) return { status: "quota" };
      rows.set(id, { hash, recipient }); return { status: "reserved" };
    }),
    finish: vi.fn(async (id, _hash, receipt) => { rows.get(id)!.receipt = receipt; }),
  };
  return { ledger, rows };
}
function setup() {
  const { ledger, rows } = memoryLedger();
  const send = vi.fn(async (): Promise<Receipt> => ({ status: "accepted", providerId: "123456789" }));
  const resolve = vi.fn(async (): Promise<Identity | null> => identity);
  const enabled = vi.fn(() => true);
  return { ledger, rows, send, resolve, enabled, run: handler({ ledger, transport: send, identity: resolve, enabled, secret: () => secret, now: () => now }) };
}
describe("discovery bridge request and ledger boundary", () => {
  it("persists accepted receipt and replays without resend", async () => {
    const s = setup(); const body = input();
    expect(await (await s.run(request(body))).json()).toEqual({ status: "accepted", providerId: "123456789" });
    expect(await (await s.run(request(body))).json()).toEqual({ status: "accepted", providerId: "123456789" });
    expect(s.send).toHaveBeenCalledTimes(1); expect(s.ledger.finish).toHaveBeenCalledTimes(1);
  });
  it.each([{ "x-report-signature": "0".repeat(64) }, { origin: "https://crm-sepia-xi.vercel.app" }, { "content-type": "text/plain" }])("rejects auth/browser/content type %j", async headers => {
    const s = setup(); expect((await s.run(request(input(), now, headers as unknown as Record<string, string>))).status).toBe(403); expect(s.send).not.toHaveBeenCalled();
  });
  it.each([now - 60001, now + 60001])("rejects stale/future time", async time => {
    const s = setup(); expect((await s.run(request(input(), time))).status).toBe(403);
  });
  it("bounds streamed raw body", async () => { const s = setup(); expect((await s.run(request("x".repeat(MAX_BYTES + 1)))).status).toBe(413); expect(s.resolve).not.toHaveBeenCalled(); });
  it.each([
    (b: ReturnType<typeof input>) => ({ ...b, extra: true }),
    (b: ReturnType<typeof input>) => ({ ...b, deliveryId: "not-uuid" }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, bcc: "other@example.com" } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, from: "other@get247roi.com" } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, to: ["a@example.com,b@example.com"] } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, to: ["a@example.com\r\nBcc:x@example.com"] } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, to: "a@example.com" } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, text: "custom" } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, attachments: [{ filename: FILENAME, content: "SGVsbG8=" }] } }),
    (b: ReturnType<typeof input>) => ({ ...b, envelope: { ...b.envelope, attachments: [{ filename: FILENAME, content: b.envelope.attachments[0].content + "\n" }] } }),
  ])("rejects noncanonical envelope", async change => {
    const s = setup(); expect((await s.run(request(change(input())))).status).toBe(403); expect(s.ledger.reserve).not.toHaveBeenCalled();
  });
  it("denies ID collision with changed exact raw body", async () => {
    const s = setup(); const body = input(); await s.run(request(body));
    expect((await s.run(request(JSON.stringify(body) + " "))).status).toBe(409); expect(s.send).toHaveBeenCalledTimes(1);
  });
  it("concurrent reservation sends only once", async () => {
    const s = setup(); const body = input();
    const responses = await Promise.all([s.run(request(body)), s.run(request(body))]);
    expect(await Promise.all(responses.map(r => r.json()))).toContainEqual({ status: "unknown" }); expect(s.send).toHaveBeenCalledTimes(1);
  });
  it("enforces recipient budget", async () => {
    const s = setup(); for (let i = 0; i < 3; i++) await s.run(request(input()));
    expect((await s.run(request(input()))).status).toBe(503); expect(s.send).toHaveBeenCalledTimes(3);
  });
  it("enforces global budget", async () => {
    const s = setup(); for (let i = 0; i < 30; i++) { const b = input(); b.envelope.to = [`person${i}@example.com`]; await s.run(request(b)); }
    expect((await s.run(request(input()))).status).toBe(503); expect(s.send).toHaveBeenCalledTimes(30);
  });
  it.each([null, { ...identity, sender: "other@get247roi.com" }, { ...identity, scopes: [] }])("fences unavailable/wrong sender", async value => {
    const s = setup(); s.resolve.mockResolvedValue(value); expect((await s.run(request(input()))).status).toBe(503); expect(s.ledger.reserve).not.toHaveBeenCalled();
  });
  it("default gate stops before OAuth", async () => { const s = setup(); s.enabled.mockReturnValue(false); expect((await s.run(request(input()))).status).toBe(503); expect(s.resolve).not.toHaveBeenCalled(); });
  it("unknown never retries", async () => {
    const s = setup(); s.send.mockRejectedValue(new Error("ambiguous")); const b = input();
    expect(await (await s.run(request(b))).json()).toEqual({ status: "unknown" });
    expect(await (await s.run(request(b))).json()).toEqual({ status: "unknown" }); expect(s.send).toHaveBeenCalledTimes(1);
  });
  it("receipt DB failure leaves reservation unknown with no resend", async () => {
    const s = setup(); s.ledger.finish = vi.fn().mockRejectedValue(new Error("DB")); const b = input();
    expect(await (await s.run(request(b))).json()).toEqual({ status: "unknown" });
    expect(await (await s.run(request(b))).json()).toEqual({ status: "unknown" }); expect(s.send).toHaveBeenCalledTimes(1);
  });
});
const upload = () => Response.json({ status: { code: 200 }, data: { storeName: "test-store", attachmentPath: "/test-path", attachmentName: FILENAME } });
describe("offline Zoho transport", () => {
  it("uploads raw PDF then sends exact plaintext envelope and attachment handles", async () => {
    const wire = vi.fn<typeof fetch>().mockResolvedValueOnce(upload()).mockResolvedValueOnce(Response.json({ status: { code: 200 }, data: { messageId: "123456" } }));
    const guard = vi.fn(async () => identity);
    expect(await transport(wire)(identity, envelope(), guard)).toEqual({ status: "accepted", providerId: "123456" });
    expect(wire).toHaveBeenCalledTimes(2); expect(guard).toHaveBeenCalledTimes(2);
    expect(wire.mock.calls[0][0]).toBe(`https://mail.zoho.com/api/accounts/12345/messages/attachments?fileName=${FILENAME}&isInline=false`);
    expect(Buffer.from(wire.mock.calls[0][1]!.body as Uint8Array).toString()).toContain("%PDF-");
    const sent = JSON.parse(wire.mock.calls[1][1]!.body as string);
    expect(sent).toEqual({ fromAddress: SENDER, toAddress: SENDER, subject: SUBJECT, content: TEXT, mailFormat: "plaintext", encoding: "UTF-8", askReceipt: "no", isSchedule: false,
      attachments: [{ storeName: "test-store", attachmentPath: "/test-path", attachmentName: FILENAME }] });
    expect(wire.mock.calls[1][1]?.redirect).toBe("error");
  });
  it("upload failure never sends", async () => {
    const wire = vi.fn<typeof fetch>().mockRejectedValue(new Error("upload timeout"));
    expect(await transport(wire)(identity, envelope(), async () => identity)).toEqual({ status: "failed" }); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("malformed upload receipt never sends", async () => {
    const wire = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: { code: 200 }, data: {} }));
    expect(await transport(wire)(identity, envelope(), async () => identity)).toEqual({ status: "failed" }); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("connection changed after upload prevents send", async () => {
    const wire = vi.fn<typeof fetch>().mockResolvedValue(upload()); const guard = vi.fn().mockResolvedValueOnce(identity).mockResolvedValueOnce(null);
    expect(await transport(wire)(identity, envelope(), guard)).toEqual({ status: "failed" }); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("send timeout is unknown and never retried", async () => {
    const wire = vi.fn<typeof fetch>().mockResolvedValueOnce(upload()).mockRejectedValueOnce(new Error("timeout"));
    expect(await transport(wire)(identity, envelope(), async () => identity)).toEqual({ status: "unknown" }); expect(wire).toHaveBeenCalledTimes(2);
  });
  it.each([{ status: { code: 200 }, data: { messageId: 123 } }, { status: { code: 201 }, data: { messageId: "123" } }, { status: { code: 200 }, data: { messageId: "invalid" } }])("requires strict acceptance %j", async body => {
    const wire = vi.fn<typeof fetch>().mockResolvedValueOnce(upload()).mockResolvedValueOnce(Response.json(body));
    expect(await transport(wire)(identity, envelope(), async () => identity)).toEqual({ status: "unknown" });
  });
});
