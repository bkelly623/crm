export type VoiceProvider = "twilio" | "telnyx" | "invalid";

// Unset stays on the existing Twilio dialer. Only the exact value "telnyx" switches.
export function voiceProvider(): VoiceProvider {
  const value = process.env.VOICE_PROVIDER;
  if (value == null || value === "" || value === "twilio") return "twilio";
  if (value === "telnyx") return "telnyx";
  return "invalid";
}
