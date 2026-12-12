import { saveClientForm } from "@/lib/zoho/client";

export const dynamic = "force-dynamic";
export const POST = (request: Request) => saveClientForm(request);
