"use client";
import { useState } from "react";
import type { PendingRequest } from "@/lib/assistant/requests";
export function AssistantRequest({request,onDone}:{request:PendingRequest;onDone:()=>void}){
 const [answers,setAnswers]=useState<Record<string,string>>({});const [busy,setBusy]=useState(false);const [error,setError]=useState("");
 async function respond(choice?:"once"|"deny"){
  if(busy)return;setBusy(true);setError("");
  try{const body=request.method==='approval'?{requestId:request.id,choice}:{requestId:request.id,answers:Object.fromEntries(request.questions.map(q=>[q.qid,answers[q.qid]?.trim()||null]))};
   const r=await fetch('/api/assistant/respond',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw new Error();onDone();
  }catch{setError('Answer not confirmed. Retry or refresh the chat.');}finally{setBusy(false);}
 }
 return <section aria-label="Hermes needs your response" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
 {request.method==='approval'?<><p className="font-semibold">Permission required</p><p>{request.reason}</p><pre className="my-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">{request.command}</pre><div className="flex gap-2"><button type="button" disabled={busy} onClick={()=>void respond('once')} className="min-h-11 rounded border bg-white px-3">Allow once</button><button type="button" disabled={busy} onClick={()=>void respond('deny')} className="min-h-11 rounded border bg-white px-3">Deny</button></div></>:<form onSubmit={e=>{e.preventDefault();void respond();}}>{request.questions.map(q=><label className="mb-3 block" key={q.qid}>{q.question}{q.choices.length>0&&<span className="my-1 block text-xs">{q.choices.join(' · ')}{q.multi_select?' — choose any that apply':''}</span>}<textarea value={answers[q.qid]||''} onChange={e=>setAnswers(a=>({...a,[q.qid]:e.target.value}))} maxLength={6000} rows={2} className="mt-1 w-full rounded border bg-white p-2 text-base"/></label>)}<button disabled={busy} className="min-h-11 rounded border bg-white px-3">Send answers</button></form>}
 {error&&<p role="alert" className="mt-2 text-red-800">{error}</p>}
 </section>;
}
