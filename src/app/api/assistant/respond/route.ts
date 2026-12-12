import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentProfile } from "@/lib/auth";
import { ASSISTANT_OWNER_ID,canUseAssistant } from "@/lib/assistant/access";
import { ChatError,failure,json } from "@/lib/assistant/queue";
import { pendingSchema } from "@/lib/assistant/requests";
export const runtime="nodejs";
const schema=z.union([
 z.object({requestId:z.string().max(100),choice:z.enum(["once","deny"])}).strict(),
 z.object({requestId:z.string().max(100),answers:z.record(z.string().max(100),z.string().max(6000).nullable())}).strict()
]);
export async function POST(request:Request){try{
 const p=await getCurrentProfile();if(!p)throw new ChatError(401,"Sign in required");if(!canUseAssistant(p))throw new ChatError(403,"Not authorized");
 if(request.headers.get("origin")!==new URL(request.url).origin)throw new ChatError(403,"Invalid origin");
 const raw=await request.text();if(raw.length>35000)throw new ChatError(413,"Response too large");
 let value;try{value=JSON.parse(raw);}catch{throw new ChatError(400,"Invalid JSON");}const data=schema.safeParse(value);if(!data.success)throw new ChatError(400,"Invalid answer");
 await prisma.$transaction(async tx=>{
  const rows=await tx.$queryRaw<{pending_request:unknown;request_answer:unknown}[]>`SELECT pending_request,request_answer FROM assistant_chat_state WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid FOR UPDATE`;
  const pending=pendingSchema.safeParse(rows[0]?.pending_request);const d=data.data;
  if(!pending.success || pending.data.id!==d.requestId)throw new ChatError(409,"Request expired");
  if(pending.data.method==='approval' && !('choice' in d))throw new ChatError(400,"Approval choice required");
  if(pending.data.method==='clarify'){
   if(!('answers' in d) || Object.keys(d.answers).length!==pending.data.questions.length || pending.data.questions.some(q=>!Object.hasOwn(d.answers,q.qid)))throw new ChatError(400,"Question answers required");
  }
  if(rows[0].request_answer){if(!isDeepStrictEqual(rows[0].request_answer,d))throw new ChatError(409,"Already answered");return;}
  await tx.$executeRaw`UPDATE assistant_chat_state SET request_answer=${JSON.stringify(d)}::jsonb WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
 });return json({ok:true});
}catch(e){return failure(e);}}
