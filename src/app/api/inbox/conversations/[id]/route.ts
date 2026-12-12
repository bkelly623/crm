import { z } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { conversationScope, getConversation, listMessages, markRead, parseCursor } from "@/lib/sms/inbox";
import { smsReplyCapability } from "@/lib/sms/config";
import { json, sameSite } from "@/lib/sequences/view";

const uuid = z.string().uuid();
type Visible = { error: Response } | { conversation: NonNullable<Awaited<ReturnType<typeof getConversation>>> };
async function visible(id: string): Promise<Visible> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: json({ error: "Unauthorized" }, 401) };
  const scope = conversationScope(profile);
  if (!scope) return { error: json({ error: "Forbidden" }, 403) };
  if (!uuid.safeParse(id).success) return { error: json({ error: "Not found" }, 404) };
  const conversation = await getConversation(scope, id);
  if (!conversation) return { error: json({ error: "Not found" }, 404) };
  return { conversation };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const params = new URL(request.url).searchParams;
  const cursor = parseCursor(params.get("beforeAt"), params.get("beforeId"));
  if (cursor === "invalid") return json({ error: "Invalid cursor" }, 400);
  try {
    const result = await visible(id);
    if ("error" in result) return result.error;
    const page = await listMessages(result.conversation.id, cursor);
    return json({ conversation: result.conversation, ...page, reply: smsReplyCapability() }, 200);
  } catch { return json({ error: "The text inbox is not set up yet." }, 503); }
}

const readBody = z.object({ action: z.literal("read"), upTo: z.string().datetime() }).strict();
const replyBody = z.object({ action: z.literal("reply"), text: z.string().min(1).max(1600) }).strict();

// read: idempotent. reply: always refused while the capability is blocked; nothing is sent.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!sameSite(request)) return json({ error: "Forbidden" }, 403);
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const read = readBody.safeParse(body);
  const reply = replyBody.safeParse(body);
  if (!read.success && !reply.success) return json({ error: "Invalid request" }, 400);
  try {
    const result = await visible(id);
    if ("error" in result) return result.error;
    if (reply.success) {
      if (result.conversation.consent === "opted_out") return json({ error: "This contact texted STOP. Replies are blocked." }, 409);
      return json({ error: smsReplyCapability().reason }, 409);
    }
    const marked = await markRead(result.conversation.id, new Date(read.data!.upTo));
    return json({ marked }, 200);
  } catch { return json({ error: "The text inbox is not set up yet." }, 503); }
}
