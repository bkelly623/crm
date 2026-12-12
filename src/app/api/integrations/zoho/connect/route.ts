import { startZohoConnect } from "@/lib/zoho/oauth";

export const dynamic = "force-dynamic";
export const POST = (request: Request) => startZohoConnect(request);
