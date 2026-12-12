import { handleTelnyxMessagingWebhook } from "@/lib/sms/inbound";

export async function POST(request: Request) {
  return handleTelnyxMessagingWebhook(request);
}
