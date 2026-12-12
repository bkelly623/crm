import { ZOHO_MAIL_API } from "@/lib/zoho/config";
import { FILENAME, SENDER, type Dependencies, type Identity, type Receipt } from "./core";

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader(); const chunks: Buffer[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 16384) return null;
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return null; } finally { await reader.cancel().catch(() => {}); }
}
type ProviderBody = { status?: { code?: unknown }; data?: Record<string, unknown> | Record<string, unknown>[] };
// No retry: even an unparseable 2xx send is held forever pending reconciliation.
// Docs: https://www.zoho.com/mail/help/api/post-upload-attachments.html
// https://www.zoho.com/mail/help/api/post-send-email-attachment.html
export function transport(fetchImpl: typeof fetch = fetch): Dependencies["transport"] {
  return async (initial, envelope, recheck): Promise<Receipt> => {
    if (ZOHO_MAIL_API !== "https://mail.zoho.com" || initial.sender !== SENDER) return { status: "failed" };
    const options = (identity: Identity, contentType: string): RequestInit => ({
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { Accept: "application/json", "Content-Type": contentType, Authorization: `Zoho-oauthtoken ${identity.token}` },
    });
    let attachment: { storeName: string; attachmentPath: string; attachmentName: string };
    try {
      // Recheck even before upload: disabled bridge must not write to the provider.
      const current = await recheck();
      if (!current) return { status: "failed" };
      const upload = await fetchImpl(`${ZOHO_MAIL_API}/api/accounts/${current.accountId}/messages/attachments?fileName=${FILENAME}&isInline=false`, {
        ...options(current, "application/pdf"), body: new Uint8Array(Buffer.from(envelope.attachments[0].content, "base64")),
      });
      const result = await boundedJson(upload) as ProviderBody | null;
      const data = Array.isArray(result?.data) ? (result.data.length === 1 ? result.data[0] : null) : result?.data;
      if (!upload.ok || result?.status?.code !== 200 || !data || data.attachmentName !== FILENAME
        || typeof data.storeName !== "string" || !data.storeName || data.storeName.length > 2048
        || typeof data.attachmentPath !== "string" || !data.attachmentPath || data.attachmentPath.length > 2048) return { status: "failed" };
      attachment = { storeName: data.storeName, attachmentPath: data.attachmentPath, attachmentName: FILENAME };
    } catch { return { status: "failed" }; }
    let current: Identity | null;
    try { current = await recheck(); } catch { return { status: "failed" }; }
    if (!current) return { status: "failed" };
    try {
      const sent = await fetchImpl(`${ZOHO_MAIL_API}/api/accounts/${current.accountId}/messages`, {
        ...options(current, "application/json"),
        body: JSON.stringify({ fromAddress: SENDER, toAddress: envelope.to[0], subject: envelope.subject,
          content: envelope.text, mailFormat: "plaintext", encoding: "UTF-8", askReceipt: "no", isSchedule: false, attachments: [attachment] }),
      });
      const result = await boundedJson(sent) as ProviderBody | null;
      const data = !Array.isArray(result?.data) ? result?.data : null;
      if (sent.ok && result?.status?.code === 200 && typeof data?.messageId === "string" && /^[0-9]{1,30}$/.test(data.messageId)) {
        return { status: "accepted", providerId: data.messageId };
      }
      return { status: "unknown" };
    } catch { return { status: "unknown" }; }
  };
}
