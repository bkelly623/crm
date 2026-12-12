import "server-only";
import { NextResponse } from "next/server";
import { inboundForwardConfig, loadTelnyxConfig, TelnyxFlowError, isTelnyxControlId } from "./config";
import { authenticateTelnyxWebhook } from "./webhook";
import { answerIncoming, dialPstn, hangupLeg, inboundTransferBody, pstnDialBody, transferInbound, type DialedLeg } from "./commands";
import { acceptParkedDispatch, applyTelnyxLeg, bindParkedTelnyxLeg, intentForExactParentLeg, legStatus, reconcileObservedChild } from "./call-lifecycle";
import { ownedTelnyxNumberByPhone } from "./numbers";
import { handleRecordingWebhookEvent, settleRecordingsForIntent } from "./recordings";
import { prisma } from "@/lib/prisma";
import { recordingSchemaReady } from "@/lib/voice/recording-policy";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const e164 = /^\+[1-9][0-9]{7,14}$/;
type Deps = {
  hangup?: (callControlId: string, commandId: string) => Promise<void>;
  dial?: (body: ReturnType<typeof pstnDialBody>, parentControlId: string) => Promise<DialedLeg>;
  answer?: (callControlId: string, commandId: string) => Promise<void>;
  transfer?: (callControlId: string, body: ReturnType<typeof inboundTransferBody>) => Promise<void>;
  ownedByPhone?: (phone: string) => Promise<{ phoneNumber: string } | null>;
};

function headerIntent(headers: unknown) {
  if (!Array.isArray(headers)) return null;
  for (const header of headers) {
    if (!header || typeof header !== "object") continue;
    const row = header as { header_name?: unknown; header_value?: unknown; name?: unknown; value?: unknown };
    const name = typeof row.header_name === "string" ? row.header_name : typeof row.name === "string" ? row.name : "";
    const value = typeof row.header_value === "string" ? row.header_value : typeof row.value === "string" ? row.value : "";
    if (name.toLowerCase() === "x-crm-intent-id" && uuid.test(value)) return value;
  }
  return null;
}

function clientIntent(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    return uuid.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

async function remember(eventId: string, eventType: string, occurredAt: string | undefined, intentId: string | null) {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO telnyx_webhook_events (id, event_type, occurred_at, intent_id)
    VALUES (${eventId}::uuid, ${eventType}, ${occurredAt ?? null}::timestamptz, ${intentId}::uuid)
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  return rows.length === 1;
}

function durationSeconds(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export async function handleTelnyxVoiceWebhook(request: Request, overrides: Deps = {}) {
  const deps = {
    hangup: hangupLeg,
    dial: dialPstn,
    answer: answerIncoming,
    transfer: transferInbound,
    ownedByPhone: ownedTelnyxNumberByPhone,
    ...overrides,
  };
  const authenticated = await authenticateTelnyxWebhook(request);
  if (!authenticated.ok) return NextResponse.json({ error: "Webhook rejected" }, { status: authenticated.status });
  const data = authenticated.event.data;
  const eventId = data?.id;
  const eventType = data?.event_type ?? "";
  if (eventType.startsWith("message.")) return NextResponse.json({ error: "SMS is not enabled" }, { status: 422 });
  if (!eventType.startsWith("call.") || data?.record_type !== "event" || !eventId || !uuid.test(eventId)) {
    return NextResponse.json({ error: "Unsupported event" }, { status: 422 });
  }
  const payload = data.payload ?? {};
  const direction = payload.direction;
  const controlId = typeof payload.call_control_id === "string" ? payload.call_control_id : "";
  let config;
  try { config = loadTelnyxConfig(); }
  catch (error) {
    const code = error instanceof TelnyxFlowError ? error.code : "unavailable";
    return NextResponse.json({ error: "Telnyx calling unavailable", reason: code }, { status: 503 });
  }
  const reportedConnection = String(payload.connection_id ?? "");
  const onCredential = reportedConnection === config.connectionId;
  const onApp = reportedConnection === config.callControlAppId;
  if (!onCredential && !onApp) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  if (eventType.startsWith("call.recording.")) return handleRecordingWebhookEvent(data, config);
  const to = typeof payload.to === "string" ? payload.to : "";
  const from = typeof payload.from === "string" ? payload.from : "";
  const headerId = headerIntent(payload.custom_headers);
  const childIntent = clientIntent(payload.client_state);
  const parkedParent = eventType === "call.initiated" && payload.state === "parked" && Boolean(headerId);
  const inbound = direction === "incoming" && payload.state !== "parked" && !headerId;
  if (parkedParent || inbound || (headerId && !childIntent)) {
    if (!onCredential) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  } else if (childIntent) {
    if (!onApp) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  } else if (!onCredential) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  if (inbound && e164.test(to)) {
    if (!isTelnyxControlId(controlId) || !e164.test(to)) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
    let forward: ReturnType<typeof inboundForwardConfig>;
    try { forward = inboundForwardConfig(); }
    catch { return NextResponse.json({ error: "Telnyx calling unavailable", reason: "misconfigured" }, { status: 503 }); }
    const hangupIncoming = async () => {
      if (eventType === "call.initiated" || eventType === "call.answered" || eventType === "call.bridged") await deps.hangup(controlId, eventId);
    };
    if (!forward || !forward.numbers.includes(to)) {
      try { await hangupIncoming(); }
      catch { return NextResponse.json({ error: "Inbound block failed" }, { status: 503 }); }
      return NextResponse.json({ disposition: "inbound_blocked_pending_configuration" });
    }
    const owned = await deps.ownedByPhone(to);
    if (!owned || owned.phoneNumber !== to) {
      try { await hangupIncoming(); }
      catch { return NextResponse.json({ error: "Inbound block failed" }, { status: 503 }); }
      return NextResponse.json({ disposition: "inbound_not_owned" });
    }
    if (!e164.test(from) || from === to || from === forward.destination || forward.numbers.includes(from)) {
      try { await hangupIncoming(); }
      catch { return NextResponse.json({ error: "Inbound block failed" }, { status: 503 }); }
      return NextResponse.json({ disposition: "inbound_loop_blocked" });
    }
    if (eventType !== "call.initiated") return NextResponse.json({ disposition: "inbound_forwarded", recording: "do-not-record" });
    try {
      await deps.answer(controlId, `${eventId}:answer`);
      await deps.transfer(controlId, inboundTransferBody({
        to: forward.destination,
        from: to,
        commandId: `${eventId}:transfer`,
        webhookUrl: `${config.webhookOrigin}/api/telnyx/voice`,
      }));
      await remember(eventId, eventType, data.occurred_at, null);
      return NextResponse.json({ disposition: "inbound_forwarded", recording: "do-not-record" });
    } catch {
      return NextResponse.json({ error: "Inbound forward uncertain" }, { status: 503 });
    }
  }
  const sessionId = typeof payload.call_session_id === "string" ? payload.call_session_id : "";
  const legId = typeof payload.call_leg_id === "string" ? payload.call_leg_id : "";
  let intentId = clientIntent(payload.client_state) ?? headerId;
  if (!intentId && onCredential && isTelnyxControlId(controlId) && uuid.test(sessionId) && uuid.test(legId)) {
    intentId = await intentForExactParentLeg({ controlId, sessionId, legId, connectionId: reportedConnection });
  }
  if (!intentId || !isTelnyxControlId(controlId)) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
  try {
    const seen = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM telnyx_webhook_events WHERE id = ${eventId}::uuid`;
    if (seen.length) return NextResponse.json({ ok: true });
    if (parkedParent) {
      if (!uuid.test(sessionId) || !uuid.test(legId)) return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
      const bound = await bindParkedTelnyxLeg({ intentId, controlId, sessionId, legId });
      if (!bound.ok) {
        await deps.hangup(controlId, eventId);
        await remember(eventId, eventType, data.occurred_at, intentId);
        return NextResponse.json({ disposition: bound.reason === "revoked" ? "revoked" : "conflict" });
      }
      try {
        const dispatch = await acceptParkedDispatch({
          intentId,
          parentControlId: controlId,
          expectedSessionId: sessionId,
          dial: () => deps.dial(pstnDialBody({
            connectionId: config.callControlAppId,
            to: bound.destination,
            from: bound.callerNumber,
            linkTo: controlId,
            webhookUrl: `${config.webhookOrigin}/api/telnyx/voice`,
            intentId,
          }), controlId),
          reconcile: () => reconcileObservedChild(intentId, controlId, sessionId),
        });
        if (dispatch !== "accepted") throw new TelnyxFlowError("uncertain");
        await remember(eventId, eventType, data.occurred_at, intentId);
        return NextResponse.json({ ok: true, dispatch: "accepted" });
      } catch (error) {
        if (error instanceof TelnyxFlowError && error.code === "rejected") {
          await deps.hangup(controlId, eventId);
          await remember(eventId, eventType, data.occurred_at, intentId);
          return NextResponse.json({ disposition: "dispatch_rejected", ...(error.providerCode ? { providerCode: error.providerCode, providerStatus: error.providerStatus } : {}) }, { status: 409 });
        }
        return NextResponse.json({ error: "Dispatch uncertain" }, { status: 503 });
      }
    }
    if (headerId && eventType === "call.initiated" && payload.state !== "parked" && !clientIntent(payload.client_state)) {
      await deps.hangup(controlId, eventId);
      await remember(eventId, eventType, data.occurred_at, intentId);
      return NextResponse.json({ disposition: "parking_required" });
    }
    const status = legStatus(eventType, typeof payload.hangup_cause === "string" ? payload.hangup_cause : undefined);
    if (status) {
      const applied = await applyTelnyxLeg({
        intentId,
        controlId,
        sessionId: uuid.test(sessionId) ? sessionId : undefined,
        legId: uuid.test(legId) ? legId : undefined,
        status,
        hangupCause: typeof payload.hangup_cause === "string" ? payload.hangup_cause : undefined,
        durationSeconds: durationSeconds(payload.call_duration),
        occurredAt: typeof data.occurred_at === "string" ? new Date(data.occurred_at) : null,
      });
      if (applied.hangupControlId) await deps.hangup(applied.hangupControlId, eventId);
      if (recordingSchemaReady()) {
        try { await settleRecordingsForIntent(intentId); } catch { /* the sweep retries */ }
      }
    }
    await remember(eventId, eventType, data.occurred_at, intentId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TelnyxFlowError && error.code === "forbidden") return NextResponse.json({ error: "Webhook rejected" }, { status: 422 });
    return NextResponse.json({ error: "Call state unavailable" }, { status: 503 });
  }
}
