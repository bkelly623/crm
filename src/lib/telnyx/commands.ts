import "server-only";
import { TelnyxFlowError, isTelnyxControlId } from "./config";
import { telnyxFetch } from "./http";

// Official CallHangup.hangup_cause union from telnyx SDK 7.25.0, mapped onto the
// CRM status vocabulary the existing dialer already understands. Unknown causes
// are terminal failures so a lease is not left open and the session does not retry.
const hangupStatus = {
  normal_clearing: "completed",
  originator_cancel: "canceled",
  user_busy: "busy",
  call_rejected: "busy",
  no_answer: "no-answer",
  timeout: "no-answer",
  time_limit: "completed",
  not_found: "failed",
  unspecified: "failed",
} as const;

export function mapHangupCause(cause: string | undefined) {
  if (cause && Object.hasOwn(hangupStatus, cause)) return hangupStatus[cause as keyof typeof hangupStatus];
  return "failed" as const;
}

export function pstnDialBody(input: { connectionId: string; to: string; from: string; linkTo: string; webhookUrl: string; intentId: string }) {
  if (!isTelnyxControlId(input.linkTo)) throw new TelnyxFlowError("unavailable");
  return {
    connection_id: input.connectionId,
    to: input.to,
    from: input.from,
    link_to: input.linkTo,
    bridge_on_answer: true,
    bridge_intent: false,
    timeout_secs: 30,
    time_limit_secs: 3600,
    webhook_url: input.webhookUrl,
    webhook_url_method: "POST" as const,
    client_state: Buffer.from(input.intentId, "utf8").toString("base64"),
    command_id: input.intentId,
  };
}

export type DialedLeg = { callControlId: string; callLegId: string; callSessionId: string };

const legId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function allowlistedProviderCode(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("errors" in payload)) return undefined;
  const errors = (payload as { errors?: unknown }).errors;
  const first = Array.isArray(errors) ? errors[0] : undefined;
  if (!first || typeof first !== "object" || !("code" in first)) return undefined;
  const raw = (first as { code?: unknown }).code;
  const code = typeof raw === "number" && Number.isInteger(raw) ? String(raw) : typeof raw === "string" ? raw : "";
  return /^[0-9]{4,6}$/.test(code) ? code : undefined;
}

async function commandFailure(response: Response): Promise<never> {
  let providerCode: string | undefined;
  try { providerCode = allowlistedProviderCode(await response.json()); } catch { /* status alone is still safe */ }
  const error = new TelnyxFlowError(response.status === 408 || response.status === 429 || response.status >= 500 ? "uncertain" : "rejected");
  error.providerStatus = response.status;
  if (providerCode) error.providerCode = providerCode;
  console.error(JSON.stringify({ event: "telnyx_command_rejected", status: response.status, code: providerCode ?? null }));
  throw error;
}

// A successful Dial returns call_control_id, call_leg_id and call_session_id.
// is_alive is required by the schema and documented as false because dialing is
// asynchronous, but the schema example is also true. Either boolean is a
// successful command acceptance. The session id is the one in this response.
// link_to may share the parent session; a different id is still this child.
export function verifiedDialLeg(body: unknown, parentControlId: string): DialedLeg {
  const record = body && typeof body === "object" && "data" in body ? (body as { data?: unknown }).data : body;
  if (!record || typeof record !== "object") throw new TelnyxFlowError("uncertain");
  const row = record as { call_control_id?: unknown; call_leg_id?: unknown; call_session_id?: unknown; is_alive?: unknown };
  if (row.is_alive != null && typeof row.is_alive !== "boolean") throw new TelnyxFlowError("uncertain");
  if (typeof row.call_control_id !== "string" || !isTelnyxControlId(row.call_control_id) || row.call_control_id === parentControlId) throw new TelnyxFlowError("uncertain");
  if (typeof row.call_leg_id !== "string" || !legId.test(row.call_leg_id) || row.call_control_id === row.call_leg_id) throw new TelnyxFlowError("uncertain");
  if (typeof row.call_session_id !== "string" || !legId.test(row.call_session_id)) throw new TelnyxFlowError("uncertain");
  return { callControlId: row.call_control_id, callLegId: row.call_leg_id, callSessionId: row.call_session_id };
}

export async function dialPstn(body: ReturnType<typeof pstnDialBody>, parentControlId: string) {
  let response: Response;
  try {
    response = await telnyxFetch("/calls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new TelnyxFlowError("uncertain");
  }
  if (!response.ok) await commandFailure(response);
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new TelnyxFlowError("uncertain"); }
  return verifiedDialLeg(payload, parentControlId);
}

export async function answerIncoming(callControlId: string, commandId: string) {
  if (!isTelnyxControlId(callControlId)) throw new TelnyxFlowError("unavailable");
  let response: Response;
  try {
    response = await telnyxFetch(`/calls/${encodeURIComponent(callControlId)}/actions/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command_id: commandId }),
    });
  } catch {
    throw new TelnyxFlowError("uncertain");
  }
  if (!response.ok) await commandFailure(response);
}

export function inboundTransferBody(input: { to: string; from: string; commandId: string; webhookUrl: string }) {
  return {
    to: input.to,
    from: input.from,
    command_id: input.commandId,
    webhook_url: input.webhookUrl,
    webhook_url_method: "POST" as const,
  };
}

export async function transferInbound(callControlId: string, body: ReturnType<typeof inboundTransferBody>) {
  if (!isTelnyxControlId(callControlId)) throw new TelnyxFlowError("unavailable");
  let response: Response;
  try {
    response = await telnyxFetch(`/calls/${encodeURIComponent(callControlId)}/actions/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new TelnyxFlowError("uncertain");
  }
  if (!response.ok) await commandFailure(response);
}

// Retrieve-call-status read. Only a matching record with is_alive=false proves the
// leg ended; Telnyx keeps the record about ten minutes after hangup, so a 404,
// any other failure or an unexpected body is unknown and never a terminal proof.
export async function telnyxLegState(callControlId: string): Promise<"alive" | "ended" | "unknown"> {
  if (!isTelnyxControlId(callControlId)) return "unknown";
  let response: Response;
  try { response = await telnyxFetch(`/calls/${encodeURIComponent(callControlId)}`); } catch { return "unknown"; }
  if (!response.ok) return "unknown";
  let body: unknown;
  try { body = await response.json(); } catch { return "unknown"; }
  const record = body && typeof body === "object" && "data" in body ? (body as { data?: unknown }).data : undefined;
  if (!record || typeof record !== "object") return "unknown";
  const row = record as { call_control_id?: unknown; is_alive?: unknown };
  if (row.call_control_id !== callControlId || typeof row.is_alive !== "boolean") return "unknown";
  return row.is_alive ? "alive" : "ended";
}

export async function hangupLeg(callControlId: string, commandId: string) {
  if (!isTelnyxControlId(callControlId)) throw new TelnyxFlowError("unavailable");
  let response: Response;
  try {
    response = await telnyxFetch(`/calls/${encodeURIComponent(callControlId)}/actions/hangup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command_id: commandId }),
    });
  } catch {
    throw new TelnyxFlowError("uncertain");
  }
  if (!response.ok) {
    if (response.status === 422) {
      let code: string | undefined;
      try { code = allowlistedProviderCode(await response.clone().json()); } catch { /* status alone still fails closed */ }
      if (code === "90018") return;
    }
    await commandFailure(response);
  }
}
