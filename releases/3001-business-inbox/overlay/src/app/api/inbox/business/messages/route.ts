import { BUSINESS_AUTOMATION_LABEL, BUSINESS_NUMBER, businessSendCapability, businessSmsConfig, e164 } from "@/lib/sms/business-config";
import { requireBusinessAdmin, onlyParams } from "@/lib/sms/business-access";
import { decodeCursor, encodeCursor, fetchHistory } from "@/lib/sms/business-twilio";
import { json } from "@/lib/sequences/view";

// Read-only: one conversation's history with a single remote party. Never sends.
export async function GET(request: Request) {
  const access = await requireBusinessAdmin();
  if ("error" in access) return access.error;
  const url = new URL(request.url);
  if (!onlyParams(url, ["remote", "cursor"])) return json({ error: "Invalid request" }, 400);
  const remote = url.searchParams.get("remote") ?? "";
  if (!e164.test(remote) || remote === BUSINESS_NUMBER) return json({ error: "Invalid number" }, 400);
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  if (cursor === "invalid") return json({ error: "Invalid cursor" }, 400);
  const config = businessSmsConfig();
  const meta = { number: BUSINESS_NUMBER, automation: BUSINESS_AUTOMATION_LABEL, send: businessSendCapability(config) };
  if (!config) return json({ ...meta, configured: false, error: "The business line is not configured on the server." }, 503);
  try {
    const page = await fetchHistory(config, { remote, cursor });
    return json({ ...meta, configured: true, remote, messages: page.messages, next: page.next ? encodeCursor(page.next) : null }, 200);
  } catch { return json({ ...meta, configured: true, error: "Could not read provider history." }, 502); }
}
