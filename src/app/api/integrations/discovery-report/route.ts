import { handler } from "@/lib/discovery-report/core";
import { ledger } from "@/lib/discovery-report/ledger";
import { transport } from "@/lib/discovery-report/transport";
import { zohoAccessToken } from "@/lib/zoho/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = handler({
  ledger,
  enabled: () => process.env.DISCOVERY_REPORT_BRIDGE_ENABLED === "true",
  secret: () => process.env.DISCOVERY_REPORT_BRIDGE_SECRET,
  identity: async () => {
    const result = await zohoAccessToken();
    return result.kind === "ok" ? result : null;
  },
  transport: transport(),
});
// No GET handler: Next returns 405. Never a browser sender/status shortcut.
