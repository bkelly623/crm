import "server-only";
import Telnyx from "telnyx";
import { TelnyxFlowError } from "./config";

export type TelnyxEvent = {
  data?: {
    id?: string;
    event_type?: string;
    occurred_at?: string;
    record_type?: string;
    payload?: Record<string, unknown>;
  };
};

export async function authenticateTelnyxWebhook(request: Request): Promise<{ ok: true; event: TelnyxEvent; raw: string } | { ok: false; status: number }> {
  const publicKey = process.env.TELNYX_PUBLIC_KEY;
  if (!publicKey || /\s/.test(publicKey) || Buffer.from(publicKey, "base64").length !== 32) return { ok: false, status: 503 };
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return { ok: false, status: 415 };
  const headers: Record<string, string> = {};
  for (const [key, value] of request.headers) {
    if (Object.hasOwn(headers, key)) return { ok: false, status: 400 };
    headers[key] = value;
  }
  let raw: string;
  try { raw = await request.text(); } catch { return { ok: false, status: 400 }; }
  if (!raw || raw.length > 1_000_000) return { ok: false, status: 400 };
  try {
    const client = new Telnyx({ apiKey: process.env.TELNYX_API_KEY || "webhook-verification-only", publicKey });
    const event = await client.webhooks.unwrap(raw, { headers }) as TelnyxEvent;
    return { ok: true, event, raw };
  } catch {
    return { ok: false, status: 403 };
  }
}
