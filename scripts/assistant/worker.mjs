import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,mkdirSync,statSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {HermesRpc} from './hermes-rpc.mjs';
import {buildCrmPrompt} from './fast-context.mjs';
import {appendVisibleText} from './progress.mjs';
const home='/home/precision_focused_solutions/.hermes/profiles/dirtyharry';
const dir=home+'/workspace/crm-assistant';
const configFile=dir+'/worker-config.json';
if((statSync(configFile).mode&0o777)!==0o600)throw new Error('Worker config must be private');
const config=JSON.parse(readFileSync(configFile,'utf8'));
if(config.origin!=='https://crm-sepia-xi.vercel.app'||!/^\w{64,}$/.test(config.token))throw new Error('Invalid worker configuration');
const instance=randomUUID();mkdirSync(dir+'/jobs',{recursive:true,mode:0o700});
let job=null,runtimeSession=null,pending=null,answering=false,stopping=false;
let liveText='',publishedText='',progressTask=Promise.resolve(),progressTimer=null;
function flushProgress(){
 if(!job||!liveText.trim()||liveText===publishedText)return;
 const text=liveText,id=job.id;publishedText=text;
 progressTask=progressTask.then(()=>api({action:'progress',jobId:id,text})).catch(()=>{publishedText='';});
}
const env={...process.env,HERMES_HOME:home,HERMES_PROFILE:'dirtyharry'};
for(const key of Object.keys(env))if(/YOLO|^ASSISTANT_WORKER_TOKEN$|^HERMES_(SESSION_ID|UI_SESSION_ID|GATEWAY_SESSION_KEY)$/.test(key))delete env[key];
const child=spawn('/home/precision_focused_solutions/.local/bin/hermes',['--run-module','tui_gateway.entry'],{cwd:dir,env,stdio:['pipe','pipe','ignore']});
function journal(value){if(!job)return;const file=dir+'/jobs/'+job.id+'.json';writeFileSync(file+'.tmp',JSON.stringify({instance,jobId:job.id,...value}),{mode:0o600});renameSync(file+'.tmp',file);}
async function api(payload){
 const response=await fetch(config.origin+'/api/assistant/worker',{method:'POST',headers:{authorization:'Bearer '+config.token,'content-type':'application/json'},body:JSON.stringify({instance,...payload}),signal:AbortSignal.timeout(18000),redirect:'error'});
 if(!response.ok){const error=new Error('CRM worker HTTP '+response.status);error.status=response.status;throw error;}
 const data=await response.json();if(data.blocked)throw new Error('Execution held for reconciliation');return data;
}
async function request(frame){
 if(!job || frame.params?.session_id!==runtimeSession || !['approval','clarify'].includes(frame.method)){
  rpc.write({jsonrpc:'2.0',id:frame.id,error:{code:-32601,message:'This CRM surface cannot collect credentials or handle this setup request. Use the supported secure authorization surface; do not request secrets in chat.'}});return;
 }
 if(pending){rpc.write({jsonrpc:'2.0',id:frame.id,error:{code:-32000,message:'Another response is pending; ask sequentially.'}});return;}
 const p=frame.params;
 const data=frame.method==='approval'?{id:frame.id,method:'approval',command:String(p.command||p.description||'Approval requested'),reason:String(p.reason||p.risk||'Review this action before allowing it.')}:{id:frame.id,method:'clarify',questions:(p.questions||[]).map(q=>({qid:q.qid,question:q.question,choices:Array.isArray(q.choices)?q.choices:[],multi_select:!!q.multi_select}))};
 pending={frame,answered:false};
 try{await api({action:'request',jobId:job.id,request:data});}
 catch{pending=null;rpc.write({jsonrpc:'2.0',id:frame.id,error:{code:-32000,message:'Could not deliver approval/question; no permission granted.'}});}
}
const rpc=new HermesRpc(child,{onRequest:f=>{void request(f).catch(()=>{});},onEvent:e=>{
 if(job){const next=appendVisibleText(liveText,e,runtimeSession);if(next!==liveText){liveText=next;if(!progressTimer)progressTimer=setTimeout(()=>{progressTimer=null;flushProgress();},800);}}
 if(e.type==='request.cancel'&&pending?.frame.id===e.payload?.id){const id=pending.frame.id;pending=null;if(job)void api({action:'clear',jobId:job.id,requestId:id}).catch(()=>{});}
}});
async function heartbeat(){
 if(!job||answering)return;answering=true;
 try{const data=await api({action:'heartbeat'});if(data.interrupt && runtimeSession)await rpc.call('session.interrupt',{session_id:runtimeSession},15000);const answer=data.answer;
  if(answer && pending?.frame.id===answer.requestId){
   if(!pending.answered){pending.answered=true;rpc.write({jsonrpc:'2.0',id:pending.frame.id,result:pending.frame.method==='approval'?{choice:answer.choice}:{answers:answer.answers,outcome:'submitted'}});}
   await api({action:'clear',jobId:job.id,requestId:answer.requestId});pending=null;
  }
 }catch(e){console.error(e.message);}finally{answering=false;}
}
const heartbeatTimer=setInterval(()=>{void heartbeat();},5000);
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{stopping=true;rpc.close();child.kill('SIGTERM');});
try{
 await rpc.call('client.capabilities',{server_requests:true});
 console.log('CRM Hermes worker started; profile dirtyharry');
 while(!stopping){
  let item;
  try{item=await api({action:'claim'});}catch(e){console.error(e.message);await sleep(8000);continue;}
  if(!item.job){await sleep(5000);continue;}
  job=item.job;liveText='';publishedText='';journal({status:'claimed'});
  if(!runtimeSession){
   const session=await rpc.call(item.storedSessionId?'session.resume':'session.create',item.storedSessionId?{profile:'dirtyharry',session_id:item.storedSessionId}:{profile:'dirtyharry',cwd:dir,title:'Brendan — CRM onboarding',idempotency_key:'crm-d5a4b2ae-60d1-486b-a6d7-faddadece184'});
   if(!session.session_id || session.info?.profile_name!=='dirtyharry')throw new Error('Hermes session identity mismatch');
   runtimeSession=session.session_id;
   if(!item.storedSessionId){if(!session.stored_session_id)throw new Error('Missing durable session identity');await api({action:'session',jobId:job.id,storedSessionId:session.stored_session_id});}
  }
  const final=rpc.waitForTurn(runtimeSession);final.catch(()=>{});
  journal({status:'submitting',runtimeSession});
  await rpc.call('prompt.submit',{session_id:runtimeSession,text:buildCrmPrompt({page:job.page,text:job.text,briefs:JSON.parse(readFileSync(dir+'/lead-briefs.json','utf8'))})});
  journal({status:'running',runtimeSession});
  const result=await final;
  if(progressTimer){clearTimeout(progressTimer);progressTimer=null;}
  await progressTask;
  const completion={action:'finish',jobId:job.id,text:result.text||'The turn stopped without a response. No automatic retry was made.',status:result.status==='complete'?'complete':'error'};
  journal({status:'result_received',runtimeSession,completion});
  // Completion is idempotent. Never re-submit a prompt after transport failure.
  for(;;){try{await api(completion);break;}catch(e){if(e.status===409)throw e;console.error(e.message);await sleep(5000);}}
  console.log('CRM turn persisted',job.id,completion.status);journal({status:'persisted',runtimeSession,completion});job=null;pending=null;
 }
}catch(e){console.error(e.message);journal({status:'uncertain',runtimeSession});process.exitCode=1;}
finally{clearInterval(heartbeatTimer);if(progressTimer)clearTimeout(progressTimer);rpc.close();child.kill('SIGTERM');}
