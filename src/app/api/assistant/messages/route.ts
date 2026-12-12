import { getCurrentProfile } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { ASSISTANT_OWNER_ID, canUseAssistant } from "@/lib/assistant/access";
import { ChatError, failure, getFeed, json } from "@/lib/assistant/queue";
export const runtime="nodejs";
export const dynamic="force-dynamic";
async function authorize() {const p=await getCurrentProfile();if(!p)throw new ChatError(401,"Sign in required");if(!canUseAssistant(p))throw new ChatError(403,"Not authorized");}
export async function GET() {try{await authorize();return json(await getFeed());}catch(e){return failure(e);}}
const input=z.object({requestId:z.string().uuid(),text:z.string().trim().min(1).max(6000),page:z.string().max(250).regex(/^\/dashboard(?:\/[a-zA-Z0-9_/-]*)?$/)}).strict();
export async function POST(request:Request) {
 try {
  await authorize();
  if(request.headers.get("origin")!==new URL(request.url).origin)throw new ChatError(403,"Invalid origin");
  if(!request.headers.get("content-type")?.startsWith("application/json"))throw new ChatError(400,"JSON required");
  const raw=await request.text();if(raw.length>26000)throw new ChatError(413,"Message too large");
  let value;try{value=JSON.parse(raw);}catch{throw new ChatError(400,"Invalid JSON");}
  const parsed=input.safeParse(value);if(!parsed.success)throw new ChatError(400,"Invalid message");
  const {requestId,text,page}=parsed.data;
  await prisma.$transaction(async tx=>{
   await tx.$executeRaw`INSERT INTO assistant_chat_state(owner_id) VALUES(${ASSISTANT_OWNER_ID}::uuid) ON CONFLICT DO NOTHING`;
   await tx.$queryRaw`SELECT owner_id FROM assistant_chat_state WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid FOR UPDATE`;
   const previous=await tx.$queryRaw<{text:string;owner_id:string;role:string}[]>`SELECT text,owner_id::text,role FROM assistant_chat_messages WHERE id=${requestId}::uuid`;
   if(previous.length){if(previous[0].text!==text || previous[0].owner_id!==ASSISTANT_OWNER_ID || previous[0].role!=="user")throw new ChatError(409,"Message ID already used");return;}
   const counts=await tx.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM assistant_chat_messages WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid AND role='user' AND created_at>now()-interval '1 minute'`;
   if(Number(counts[0].n)>=30)throw new ChatError(429,"Please wait before sending again");
   const stop=/^(stop|stop now|cancel)[.!]*$/i.test(text);
   if(stop){
    await tx.$executeRaw`UPDATE assistant_chat_state SET interrupt_requested=true WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    await tx.$executeRaw`UPDATE assistant_chat_messages SET status='error',updated_at=now() WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid AND status='queued'`;
   }
   await tx.$executeRaw`INSERT INTO assistant_chat_messages(id,owner_id,role,text,status,page) VALUES(${requestId}::uuid,${ASSISTANT_OWNER_ID}::uuid,'user',${text},${stop?'complete':'queued'},${page})`;
  });
  return json(await getFeed());
 }catch(e){return failure(e);}
}
