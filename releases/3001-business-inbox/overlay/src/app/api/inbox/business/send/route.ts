import { businessSmsConfig } from "@/lib/sms/business-config";
import { requireBusinessAdmin } from "@/lib/sms/business-access";
import { sendBusinessSms, sendSchema } from "@/lib/sms/business-send";
import { prismaSendStore } from "@/lib/sms/business-store";
import { json, strictSameOrigin } from "@/lib/sequences/view";

// The only route that can send. Needs: admin, strict same-origin, an explicit `confirmed: true`,
// and a durable request id. The sender is fixed server-side and is not an accepted field.
export async function POST(request: Request) {
  if (!strictSameOrigin(request)) return json({ error: "Forbidden" }, 403);
  const access = await requireBusinessAdmin();
  if ("error" in access) return access.error;
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid request" }, 400);
  const outcome = await sendBusinessSms({ config: businessSmsConfig(), store: prismaSendStore }, access.profile, parsed.data);
  return json(outcome.body, outcome.status);
}
