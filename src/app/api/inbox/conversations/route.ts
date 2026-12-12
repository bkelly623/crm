import { getCurrentProfile } from "@/lib/auth";
import { conversationScope, listConversations, parseCursor, unreadTotal } from "@/lib/sms/inbox";
import { smsInboxConfig, smsReplyCapability } from "@/lib/sms/config";
import { json } from "@/lib/sequences/view";

export async function GET(request: Request) {
  const profile = await getCurrentProfile();
  if (!profile) return json({ error: "Unauthorized" }, 401);
  const scope = conversationScope(profile);
  if (!scope) return json({ error: "Forbidden" }, 403);
  const params = new URL(request.url).searchParams;
  const cursor = parseCursor(params.get("beforeAt"), params.get("beforeId"));
  if (cursor === "invalid") return json({ error: "Invalid cursor" }, 400);
  const receiving = smsInboxConfig() !== null;
  try {
    const [page, unread] = await Promise.all([listConversations(scope, cursor), unreadTotal(scope)]);
    return json({ ...page, unread, receiving, reply: smsReplyCapability() }, 200);
  } catch { return json({ error: "The text inbox is not set up yet.", receiving }, 503); }
}
