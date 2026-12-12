import { handleTelnyxVoiceWebhook } from "@/lib/telnyx/voice-webhook";

export async function POST(request: Request) {
  return handleTelnyxVoiceWebhook(request);
}
