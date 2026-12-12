import type { EmailSender, OutboundEmail, PreTransportGuard, SendOutcome, SenderIdentity } from "@/lib/sequences/sender";
import { ZOHO_MAIL_API } from "./config";
import { zohoAccessToken, type AccessToken } from "./oauth";

const SEND_TIMEOUT_MS = 15_000;

// POST https://mail.zoho.com/api/accounts/{accountId}/messages
// https://www.zoho.com/mail/help/api/post-send-an-email.html
// The documented page shows the request only. "accepted" requires status.code 200 and a
// numeric-string data.messageId; any other success shape is held as unknown, never "sent".
export async function zohoSend(token: Extract<AccessToken, { kind: "ok" }>, message: OutboundEmail): Promise<SendOutcome> {
  let response: Response;
  try {
    response = await fetch(`${ZOHO_MAIL_API}/api/accounts/${token.accountId}/messages`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Zoho-oauthtoken ${token.token}` },
      body: JSON.stringify({
        fromAddress: token.sender, toAddress: message.to, subject: message.subject,
        content: message.text, mailFormat: "plaintext", encoding: "UTF-8",
      }),
    });
  } catch {
    return { kind: "unknown" };
  }
  if (response.status === 401) return { kind: "not_sent", reason: "provider_auth" };
  if (response.status === 429) return { kind: "not_sent", reason: "rate_limited" };
  if (response.status >= 500) return { kind: "unknown" };
  if (response.status >= 400) return { kind: "rejected", code: `http_${response.status}` };
  const body = await response.json().catch(() => null) as { status?: { code?: unknown }; data?: { messageId?: unknown } } | null;
  const id = body?.data?.messageId;
  if (body?.status?.code === 200 && typeof id === "string" && /^[0-9]{1,30}$/.test(id)) return { kind: "accepted", providerMessageId: id };
  return { kind: "unknown" };
}

// Every send re-reads the connection, so a disconnected, changed or mismatched mailbox stops delivery.
export function zohoEmailSender(identity: SenderIdentity): EmailSender {
  return {
    identity,
    async send(message: OutboundEmail, guard: PreTransportGuard) {
      const token = await zohoAccessToken();
      if (token.kind !== "ok") return { kind: "not_sent", reason: token.reason };
      if (token.sender !== identity.senderEmail) return { kind: "not_sent", reason: "sender_mismatch" };
      // Token refresh can take seconds; re-check everything that could have changed meanwhile.
      const blocked = await guard();
      if (blocked) return { kind: "not_sent", reason: blocked };
      return zohoSend(token, message);
    },
  };
}
