import { timingSafeEqual,randomUUID } from "node:crypto";
import { z } from "zod";
import { pendingSchema } from "@/lib/assistant/requests";
import { prisma } from "@/lib/prisma";
import { ASSISTANT_OWNER_ID } from "@/lib/assistant/access";
import { ChatError,failure,json } from "@/lib/assistant/queue";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const base={instance:z.string().uuid()};
const schema=z.discriminatedUnion("action",[
 z.object({...base,action:z.literal("progress"),jobId:z.string().uuid(),text:z.string().min(1).max(50000)}).strict(),
 z.object({...base,action:z.literal("request"),jobId:z.string().uuid(),request:pendingSchema}).strict(),
 z.object({...base,action:z.literal("clear"),jobId:z.string().uuid(),requestId:z.string().min(1).max(100)}).strict(),
 z.object({...base,action:z.literal("claim")}).strict(),
 z.object({...base,action:z.literal("heartbeat")}).strict(),
 z.object({...base,action:z.literal("session"),jobId:z.string().uuid(),storedSessionId:z.string().min(1).max(150)}).strict(),
 z.object({...base,action:z.literal("finish"),jobId:z.string().uuid(),text:z.string().min(1).max(50000),status:z.enum(["complete","error"])}).strict(),
]);
type State={interrupt_requested:boolean;worker_id:string|null;heartbeat_at:Date|null;blocked:boolean;stored_session_id:string|null;pending_request:{id:string}|null;request_answer:unknown};
type Job={id:string;text:string;page:string};
export async function POST(request:Request) {
 try {
  const expected=process.env.ASSISTANT_WORKER_TOKEN||"",provided=request.headers.get("authorization")?.replace(/^Bearer /,"")||"";
  if(expected.length<64 || provided.length!==expected.length || !timingSafeEqual(Buffer.from(expected),Buffer.from(provided)))throw new ChatError(401,"Not authorized");
  const raw=await request.text();if(raw.length>220000)throw new ChatError(413,"Payload too large");
  let v;try{v=JSON.parse(raw);}catch{throw new ChatError(400,"Invalid JSON");}
  const parsed=schema.safeParse(v);if(!parsed.success)throw new ChatError(400,"Invalid request");const d=parsed.data;
  const result=await prisma.$transaction(async tx=>{
   await tx.$executeRaw`INSERT INTO assistant_chat_state(owner_id) VALUES(${ASSISTANT_OWNER_ID}::uuid) ON CONFLICT DO NOTHING`;
   const [s]=await tx.$queryRaw<State[]>`SELECT worker_id::text,heartbeat_at,blocked,stored_session_id,pending_request,request_answer,interrupt_requested FROM assistant_chat_state WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid FOR UPDATE`;
   if(s.worker_id && s.worker_id!==d.instance && s.heartbeat_at && Date.now()-s.heartbeat_at.getTime()<30000)throw new ChatError(409,"Another worker owns this conversation");
   const running=await tx.$queryRaw<{id:string;worker_id:string}[]>`SELECT id::text,worker_id::text FROM assistant_chat_messages WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid AND status='running' AND role='user' FOR UPDATE`;
   if(running.some(j=>j.worker_id!==d.instance)){
    await tx.$executeRaw`UPDATE assistant_chat_messages SET status='uncertain',updated_at=now() WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid AND status='running'`;
    await tx.$executeRaw`UPDATE assistant_chat_state SET blocked=true WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    return {blocked:true,job:null};
   }
   await tx.$executeRaw`UPDATE assistant_chat_state SET worker_id=${d.instance}::uuid,heartbeat_at=now() WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
   if(s.blocked)return {blocked:true,job:null};
   if(d.action==='heartbeat')return {ok:true,answer:s.request_answer,interrupt:s.interrupt_requested};
   if(d.action==='claim'){
    if(running.length)return {job:null};
    const jobs=await tx.$queryRaw<Job[]>`SELECT id::text,text,page FROM assistant_chat_messages WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid AND status='queued' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if(!jobs.length)return {job:null};const job=jobs[0];
    await tx.$executeRaw`UPDATE assistant_chat_state SET interrupt_requested=false WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    await tx.$executeRaw`UPDATE assistant_chat_messages SET status='running',worker_id=${d.instance}::uuid,updated_at=now() WHERE id=${job.id}::uuid`;
    return {job,storedSessionId:s.stored_session_id};
   }
   if(!running.some(j=>j.id===d.jobId)){
    if(d.action==='finish'){
     const existing=await tx.$queryRaw<{text:string;status:string}[]>`SELECT text,status FROM assistant_chat_messages WHERE parent_id=${d.jobId}::uuid AND owner_id=${ASSISTANT_OWNER_ID}::uuid`;
     if(existing[0]?.text===d.text && existing[0]?.status===d.status)return {ok:true};
    }
    throw new ChatError(409,"Job is not owned by this worker");
   }
   if(d.action==='progress'){
    await tx.$executeRaw`INSERT INTO assistant_chat_messages(id,owner_id,role,text,status,parent_id) VALUES(${randomUUID()}::uuid,${ASSISTANT_OWNER_ID}::uuid,'assistant',${d.text},'running',${d.jobId}::uuid) ON CONFLICT(parent_id) DO UPDATE SET text=EXCLUDED.text,updated_at=now() WHERE assistant_chat_messages.status='running'`;
    return {ok:true};
   }
   if(d.action==='request'){
    if(s.pending_request && s.pending_request.id!==d.request.id)throw new ChatError(409,"Another approval is pending");
    if(!s.pending_request)await tx.$executeRaw`UPDATE assistant_chat_state SET pending_request=${JSON.stringify(d.request)}::jsonb,request_answer=NULL WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    return {ok:true};
   }
   if(d.action==='clear'){
    if(s.pending_request?.id===d.requestId)await tx.$executeRaw`UPDATE assistant_chat_state SET pending_request=NULL,request_answer=NULL WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    return {ok:true};
   }
   if(d.action==='session'){
    await tx.$executeRaw`UPDATE assistant_chat_state SET stored_session_id=${d.storedSessionId} WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
    return {ok:true};
   }
   await tx.$executeRaw`UPDATE assistant_chat_state SET pending_request=NULL,request_answer=NULL WHERE owner_id=${ASSISTANT_OWNER_ID}::uuid`;
   await tx.$executeRaw`INSERT INTO assistant_chat_messages(id,owner_id,role,text,status,parent_id) VALUES(${randomUUID()}::uuid,${ASSISTANT_OWNER_ID}::uuid,'assistant',${d.text},${d.status},${d.jobId}::uuid) ON CONFLICT(parent_id) DO UPDATE SET text=EXCLUDED.text,status=EXCLUDED.status,updated_at=now()`;
   await tx.$executeRaw`UPDATE assistant_chat_messages SET status=${d.status},updated_at=now() WHERE id=${d.jobId}::uuid`;
   return {ok:true};
  });return json(result);
 }catch(e){return failure(e);}
}
