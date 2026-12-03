import "server-only";
import { z } from "zod";
import { BUSINESS_NUMBER, MAX_BODY_LENGTH, e164, type BusinessSmsConfig } from "./business-config";
import { defaultFetch, latestConsent, postMessage, type FetchLike } from "./business-twilio";

export type SendStatus = "pending" | "sent" | "failed" | "unknown";
export type SendRow = { requestId: string; actorId: string; recipient: string; body: string; status: SendStatus; providerSid: string | null; error: string | null };
export type ClaimInput = { requestId: string; actorId: string; recipient: string; body: string };
export type SendStore = {
  claim(input: ClaimInput): Promise<{ kind: "claimed" } | { kind: "existing"; row: SendRow } | { kind: "blocked" }>;
  finish(requestId: string, status: Exclude<SendStatus, "pending">, detail: { sid?: string | null; error?: string | null }): Promise<void>;
};

// Strict: sender, account, URLs or any other field are rejected, never ignored.
export const sendSchema = z.object({
  requestId: z.string().uuid(),
  to: z.string().regex(e164),
  body: z.string().min(1).max(MAX_BODY_LENGTH).refine(value => value.trim().length > 0, "empty"),
  confirmed: z.literal(true),
}).strict();

export type SendResult = { status: number; body: { state: SendStatus | "rejected"; requestId?: string; sid?: string | null; error?: string; replay?: boolean; from?: string; to?: string } };
const result = (status: number, body: SendResult["body"]): SendResult => ({ status, body });

export async function sendBusinessSms(
  deps: { config: BusinessSmsConfig | null; store: SendStore; fetchImpl?: FetchLike },
  actor: { id: string },
  input: z.infer<typeof sendSchema>,
): Promise<SendResult> {
  const { config, store } = deps;
  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  if (!config) return result(503, { state: "rejected", error: "Sending is unavailable: business SMS provider credentials are not configured on the server." });
  if (input.to === BUSINESS_NUMBER) return result(400, { state: "rejected", error: "Cannot send to the business number itself." });
  const claim: ClaimInput = { requestId: input.requestId, actorId: actor.id, recipient: input.to, body: input.body };

  let claimed;
  try { claimed = await store.claim(claim); } catch { return result(503, { state: "rejected", error: "Send ledger unavailable. Nothing was sent." }); }

  if (claimed.kind === "blocked") return result(409, { state: "unknown", error: "An earlier send of this exact text to this number is pending or has an unknown outcome. Check the history; it was not sent again." });
  if (claimed.kind === "existing") {
    const row = claimed.row;
    // Same id must mean the same actor, recipient and text. Never POST in this branch.
    if (row.actorId !== actor.id || row.recipient !== input.to || row.body !== input.body) return result(409, { state: "rejected", error: "This request id was already used for a different message." });
    const base = { requestId: row.requestId, sid: row.providerSid, replay: true, from: BUSINESS_NUMBER, to: row.recipient };
    if (row.status === "sent") return result(200, { ...base, state: "sent" });
    if (row.status === "failed") return result(409, { ...base, state: "failed", error: row.error ?? "This request failed earlier and was not sent." });
    if (row.status === "unknown") return result(409, { ...base, state: "unknown", error: row.error ?? "Outcome unknown. Check history; it will not be retried." });
    return result(409, { ...base, state: "pending", error: "This request is already in progress or its outcome was not recorded. It will not be sent again; check history." });
  }

  const fail = async (status: number, error: string): Promise<SendResult> => {
    await store.finish(input.requestId, "failed", { error }).catch(() => undefined);
    return result(status, { state: "failed", requestId: input.requestId, error, from: BUSINESS_NUMBER, to: input.to });
  };

  // STOP precheck from provider history, fail closed.
  try {
    const consent = await latestConsent(config, input.to, fetchImpl);
    if (consent.state === "opted_out") return fail(409, "This contact's latest keyword was STOP. Not sent. They must text START first.");
  } catch { return fail(503, "Could not verify this contact's STOP status from provider history. Nothing was sent."); }

  const outcome = await postMessage(config, { to: input.to, body: input.body }, fetchImpl);
  const meta = { requestId: input.requestId, from: BUSINESS_NUMBER, to: input.to };
  if (outcome.kind === "sent") {
    await store.finish(input.requestId, "sent", { sid: outcome.sid }).catch(() => undefined);
    return result(200, { ...meta, state: "sent", sid: outcome.sid });
  }
  if (outcome.kind === "rejected") {
    await store.finish(input.requestId, "failed", { error: outcome.error }).catch(() => undefined);
    return result(422, { ...meta, state: "failed", error: outcome.error });
  }
  await store.finish(input.requestId, "unknown", { error: outcome.error }).catch(() => undefined);
  return result(502, { ...meta, state: "unknown", error: outcome.error });
}
