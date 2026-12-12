import { completeZohoConnect } from "@/lib/zoho/oauth";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => completeZohoConnect(request);
