import "server-only";
import { TelnyxFlowError } from "./config";

export async function telnyxFetch(path: string, init: RequestInit = {}) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || /\s/.test(apiKey)) throw new TelnyxFlowError("misconfigured");
  if (!path.startsWith("/")) throw new TelnyxFlowError("unavailable");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    return await fetch(`https://api.telnyx.com/v2${path}`, {
      ...init,
      redirect: "error",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...init.headers },
    });
  } finally {
    clearTimeout(timer);
  }
}
