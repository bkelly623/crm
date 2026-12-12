import { prisma } from "@/lib/prisma";
import { authenticateTelnyxWebhook, type TelnyxEvent } from "@/lib/telnyx/webhook";
import { consentKeyword, smsInboxConfig, type SmsInboxConfig } from "./config";

// Telnyx message.received, per https://developers.telnyx.com/docs/messaging/messages/receiving-webhooks
// data.id is the event idempotency key; data.payload.id is the message id.
const e164 = /^\+[1-9][0-9]{7,14}$/;
export type InboundMessage = { eventId: string; occurredAt: Date; messageId: string; owned: string; remote: string; text: string; mediaCount: number; receivedAt: Date };
type Rejection = "wrong_profile" | "wrong_destination" | "malformed";

const isoDate = (value: unknown) => {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};
const id = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_:-]{1,128}$/.test(value) ? value : null;

export function parseReceived(event: TelnyxEvent, config: SmsInboxConfig): InboundMessage | Rejection {
  const data = event.data;
  const payload = data?.payload as Record<string, unknown> | undefined;
  const eventId = id(data?.id);
  const occurredAt = isoDate(data?.occurred_at);
  if (!payload || !eventId || !occurredAt || payload.record_type !== "message" || payload.direction !== "inbound") return "malformed";
  if (payload.messaging_profile_id !== config.messagingProfileId) return "wrong_profile";
  const to = Array.isArray(payload.to) ? payload.to.map(entry => (entry as { phone_number?: unknown })?.phone_number) : [];
  const owned = to.filter((n): n is string => typeof n === "string" && config.numbers.includes(n));
  if (owned.length !== 1) return "wrong_destination";
  const remote = (payload.from as { phone_number?: unknown } | undefined)?.phone_number;
  const messageId = id(payload.id);
  const text = payload.text ?? "";
  const media = payload.media ?? [];
  const receivedAt = isoDate(payload.received_at) ?? occurredAt;
  if (typeof remote !== "string" || !e164.test(remote) || remote === owned[0] || !messageId || typeof text !== "string" || text.length > 20000 || !Array.isArray(media)) return "malformed";
  return { eventId, occurredAt, messageId, owned: owned[0], remote, text, mediaCount: media.length, receivedAt };
}

// Same canonical form the dialer accepts (dialablePhone): "+", country code, and only
// spaces, dashes or parentheses besides digits. Several matching leads leave it unlinked
// as "ambiguous" so it never appears under any one rep's assignment.
async function leadLink(tx: Pick<typeof prisma, "$queryRaw">, remote: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM leads WHERE phone ~ '^[+][0-9 ()-]+$' AND regexp_replace(phone, '[ ()-]', '', 'g') = ${remote} ORDER BY id LIMIT 2`;
  return rows.length === 1 ? { leadId: rows[0].id, state: "linked" } : { leadId: null, state: rows.length ? "ambiguous" : "unlinked" };
}

export async function ingestInbound(message: InboundMessage, config: SmsInboxConfig) {
  const consent = consentKeyword(message.text, config);
  return prisma.$transaction(async tx => {
    const fresh = await tx.$queryRaw<{ event_id: string }[]>`
      INSERT INTO sms_provider_events (event_id, event_type, occurred_at) VALUES (${message.eventId}, 'message.received', ${message.occurredAt})
      ON CONFLICT (event_id) DO NOTHING RETURNING event_id`;
    if (!fresh.length) return { duplicate: true } as const;
    const link = await leadLink(tx, message.remote);
    const [conversation] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO sms_conversations (owned_number, remote_number, lead_id, link_state, last_message_at)
      VALUES (${message.owned}, ${message.remote}, ${link.leadId}, ${link.state}, ${message.receivedAt})
      ON CONFLICT (owned_number, remote_number) DO UPDATE SET
        last_message_at = GREATEST(sms_conversations.last_message_at, EXCLUDED.last_message_at),
        lead_id = EXCLUDED.lead_id, link_state = EXCLUDED.link_state
      RETURNING id::text AS id`;
    const inserted = await tx.$executeRaw`
      INSERT INTO sms_messages (conversation_id, direction, provider_message_id, body, media_count, received_at)
      VALUES (${conversation.id}::uuid, 'inbound', ${message.messageId}, ${message.text}, ${message.mediaCount}, ${message.receivedAt})
      ON CONFLICT (provider_message_id) DO NOTHING`;
    if (consent && inserted) {
      // Newer event wins; an older STOP/START delivered late never overrides a newer one.
      await tx.$executeRaw`
        INSERT INTO sms_consent (owned_number, remote_number, state, keyword, occurred_at, provider_message_id)
        VALUES (${message.owned}, ${message.remote}, ${consent.state}, ${consent.keyword}, ${message.receivedAt}, ${message.messageId})
        ON CONFLICT (owned_number, remote_number) DO UPDATE SET state = EXCLUDED.state, keyword = EXCLUDED.keyword, occurred_at = EXCLUDED.occurred_at, provider_message_id = EXCLUDED.provider_message_id
        WHERE sms_consent.occurred_at < EXCLUDED.occurred_at`;
    }
    return { duplicate: inserted === 0, conversationId: conversation.id } as const;
  });
}

// Never responds with a text and never forwards. Fails closed when not configured.
export async function handleTelnyxMessagingWebhook(request: Request) {
  const config = smsInboxConfig();
  if (!config) return Response.json({ error: "SMS receiving is not configured" }, { status: 503 });
  const auth = await authenticateTelnyxWebhook(request);
  if (!auth.ok) return Response.json({ error: "Rejected" }, { status: auth.status });
  if (auth.event.data?.event_type !== "message.received") return Response.json({ ignored: true }, { status: 200 });
  const parsed = parseReceived(auth.event, config);
  if (parsed === "malformed") return Response.json({ error: "Malformed message" }, { status: 400 });
  if (typeof parsed === "string") return Response.json({ error: "Not an inbox number" }, { status: 403 });
  try {
    const result = await ingestInbound(parsed, config);
    return Response.json({ received: true, duplicate: result.duplicate }, { status: 200 });
  } catch {
    return Response.json({ error: "Could not store message" }, { status: 503 });
  }
}
