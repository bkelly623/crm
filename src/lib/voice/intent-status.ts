import { readIntentStatus } from "@/lib/twilio/intent-status";
import { voiceProvider } from "./provider";

export async function readVoiceIntentStatus(userId: string, id?: string) {
  if (voiceProvider() === "telnyx" && process.env.TELNYX_SCHEMA_READY === "true") {
    const { readTelnyxIntentStatus } = await import("@/lib/telnyx/intent-status");
    return readTelnyxIntentStatus(userId, id);
  }
  return id === undefined ? readIntentStatus(userId) : readIntentStatus(userId, id);
}
