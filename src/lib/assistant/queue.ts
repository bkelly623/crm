import type { PendingRequest } from "./requests";
import { prisma } from "@/lib/prisma";
import { ASSISTANT_OWNER_ID } from "./access";
export class ChatError extends Error { constructor(public status: number, message: string) {super(message);} }
export function json(data: unknown, status = 200) { return Response.json(data,{status,headers:{"Cache-Control":"no-store"}}); }
export function failure(error: unknown) { return json({error:error instanceof ChatError ? error.message : "Chat unavailable"},error instanceof ChatError ? error.status : 503); }
export async function getFeed() {
 const messages = await prisma.$queryRaw<{id:string;role:string;text:string;status:string}[]>`SELECT id::text,role,text,status FROM (SELECT id,role,text,status,created_at FROM assistant_chat_messages WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid ORDER BY created_at DESC,id DESC LIMIT 100) m ORDER BY created_at,id`;
 const state = await prisma.$queryRaw<{connected:boolean;blocked:boolean;pending:PendingRequest|null}[]>`SELECT CASE WHEN request_answer IS NULL AND NOT blocked THEN pending_request ELSE NULL END AS pending,(heartbeat_at > now()-interval '30 seconds') AS connected,blocked FROM assistant_chat_state WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
 return {messages,pending:state[0]?.pending??null,connected:!!state[0]?.connected && !state[0]?.blocked,blocked:!!state[0]?.blocked};
}
