import "server-only";

export type TelnyxCode = "disabled" | "misconfigured" | "schema_inactive" | "parking_required" | "forbidden" | "reserved" | "invalid_caller" | "unavailable" | "uncertain" | "rejected";

export class TelnyxFlowError extends Error {
  providerCode?: string;
  providerStatus?: number;
  constructor(readonly code: TelnyxCode) {
    super(code);
    this.name = "TelnyxFlowError";
  }
}

const connectionId = /^[0-9]{8,32}$/;
const phoneId = /^[0-9]{8,32}$/;
const controlId = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|v3:[A-Za-z0-9_-]{16,220})$/i;
const twilioSid = /^(?:AC|PN|CA)[0-9a-fA-F]{32}$/;
const parkUri = /^sip:[A-Za-z0-9._~-]+@[A-Za-z0-9.-]+$/;

export function isTelnyxPhoneId(value: string) {
  return phoneId.test(value) && !twilioSid.test(value);
}
export function isTelnyxControlId(value: string) {
  return controlId.test(value) && !twilioSid.test(value);
}

export function attemptTimezone(value = process.env.TELNYX_ATTEMPT_TIMEZONE) {
  if (!value || !Intl.supportedValuesOf("timeZone").includes(value)) return null;
  return value;
}

function publicKeyOk(value: string | undefined) {
  if (!value || /\s/.test(value) || value.length > 128) return false;
  const bytes = Buffer.from(value, "base64");
  return bytes.length === 32;
}

function origin(value: string | undefined) {
  if (!value || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || (value !== url.origin && value !== `${url.origin}/`)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export type TelnyxConfig = {
  apiKey: string;
  publicKey: string;
  connectionId: string;
  callControlAppId: string;
  credentialId: string;
  parkSipUri: string;
  webhookOrigin: string;
  timezone: string;
};

// Schema and call parking stay off until the parent applies the review SQL and
// sets the connection's outbound.call_parking_enabled. Missing timezone is a
// configuration error, never an implicit UTC day.
export function loadTelnyxConfig(): TelnyxConfig {
  if (process.env.TELNYX_CALLING_ENABLED !== "true") throw new TelnyxFlowError("disabled");
  if (process.env.TELNYX_SCHEMA_READY !== "true") throw new TelnyxFlowError("schema_inactive");
  if (process.env.TELNYX_CALL_PARKING_ENABLED !== "true") throw new TelnyxFlowError("parking_required");
  const apiKey = process.env.TELNYX_API_KEY;
  const publicKey = process.env.TELNYX_PUBLIC_KEY;
  const connection = process.env.TELNYX_CONNECTION_ID;
  const callControlAppId = process.env.TELNYX_CALL_CONTROL_APP_ID;
  const credentialId = process.env.TELNYX_TELEPHONY_CREDENTIAL_ID;
  const park = process.env.TELNYX_PARK_SIP_URI;
  const webhookOrigin = origin(process.env.TELNYX_WEBHOOK_BASE_URL);
  const timezone = attemptTimezone();
  if (!apiKey || /\s/.test(apiKey) || !publicKeyOk(publicKey) || !connection || !connectionId.test(connection) ||
      !callControlAppId || !connectionId.test(callControlAppId) || callControlAppId === connection ||
      !credentialId || /\s/.test(credentialId) || !park || !parkUri.test(park) || /[0-9]{8,}/.test(park) ||
      !webhookOrigin || !timezone) throw new TelnyxFlowError("misconfigured");
  return { apiKey, publicKey: publicKey!, connectionId: connection, callControlAppId, credentialId, parkSipUri: park, webhookOrigin, timezone };
}

const e164 = /^\+[1-9][0-9]{7,14}$/;

// Forwarding stays off until the parent sets a verified destination. The called
// numbers are an explicit allowlist, never a client-supplied value.
export function inboundForwardConfig(): { destination: string; numbers: string[] } | null {
  if (process.env.TELNYX_INBOUND_FORWARD_ENABLED !== "true") return null;
  const destination = process.env.TELNYX_INBOUND_FORWARD_TO ?? "";
  const numbers = [...new Set((process.env.TELNYX_INBOUND_NUMBERS ?? "").split(",").map(value => value.trim()).filter(Boolean))];
  if (!e164.test(destination) || numbers.length === 0 || numbers.some(number => !e164.test(number)) || numbers.includes(destination)) {
    throw new TelnyxFlowError("misconfigured");
  }
  return { destination, numbers };
}

export function telnyxMisconfiguredNames() {
  const missing: string[] = [];
  if (process.env.TELNYX_CALLING_ENABLED !== "true") missing.push("TELNYX_CALLING_ENABLED");
  if (process.env.TELNYX_SCHEMA_READY !== "true") missing.push("TELNYX_SCHEMA_READY");
  if (process.env.TELNYX_CALL_PARKING_ENABLED !== "true") missing.push("TELNYX_CALL_PARKING_ENABLED");
  if (!process.env.TELNYX_API_KEY) missing.push("TELNYX_API_KEY");
  if (!process.env.TELNYX_PUBLIC_KEY) missing.push("TELNYX_PUBLIC_KEY");
  if (!process.env.TELNYX_CONNECTION_ID) missing.push("TELNYX_CONNECTION_ID");
  if (!process.env.TELNYX_CALL_CONTROL_APP_ID || process.env.TELNYX_CALL_CONTROL_APP_ID === process.env.TELNYX_CONNECTION_ID || !connectionId.test(process.env.TELNYX_CALL_CONTROL_APP_ID)) missing.push("TELNYX_CALL_CONTROL_APP_ID");
  if (!process.env.TELNYX_TELEPHONY_CREDENTIAL_ID) missing.push("TELNYX_TELEPHONY_CREDENTIAL_ID");
  if (!process.env.TELNYX_PARK_SIP_URI) missing.push("TELNYX_PARK_SIP_URI");
  if (!process.env.TELNYX_WEBHOOK_BASE_URL) missing.push("TELNYX_WEBHOOK_BASE_URL");
  if (!attemptTimezone()) missing.push("TELNYX_ATTEMPT_TIMEZONE");
  return missing;
}
