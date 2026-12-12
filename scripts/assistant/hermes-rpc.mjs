import {createInterface} from 'node:readline';
export class HermesRpc {
 constructor(child,{onRequest=()=>{},onEvent=()=>{}}={}) {
  this.child=child;this.pending=new Map();this.turns=new Map();this.nextId=0;this.dead=false;
  this.lines=createInterface({input:child.stdout});
  this.lines.on('line',line=>{
   let frame;try{frame=JSON.parse(line);}catch{return;}
   if(frame.method && frame.id!==undefined){onRequest(frame);return;}
   if(frame.id!==undefined){const p=this.pending.get(frame.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(frame.id);frame.error?p.reject(new Error('Hermes RPC rejected '+p.method)):p.resolve(frame.result);return;}
   if(frame.method!=='event')return;const event=frame.params||{};onEvent(event);
   if(event.type==='message.complete'){
    const turn=this.turns.get(event.session_id);if(!turn)return;
    this.turns.delete(event.session_id);clearTimeout(turn.timer);
    const payload=event.payload||{};
    if(typeof payload.text!=='string'||!['complete','error','interrupted'].includes(payload.status))turn.reject(new Error('Unknown Hermes terminal result'));
    else turn.resolve({text:payload.text,status:payload.status});
   }
  });
  child.on('exit',()=>this.fail(new Error('Hermes disconnected; execution outcome may be uncertain')));
  child.on('error',()=>this.fail(new Error('Hermes disconnected before startup')));
 }
 write(frame){if(this.dead)throw new Error('Hermes disconnected');this.child.stdin.write(JSON.stringify(frame)+'\n');}
 call(method,params={},timeout=120000){
  if(this.dead)return Promise.reject(new Error('Hermes disconnected'));
  const id=++this.nextId;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Hermes RPC timeout; do not replay'));},timeout);
   this.pending.set(id,{resolve,reject,timer,method});
   try{this.write({jsonrpc:'2.0',id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}
  });
 }
 waitForTurn(sessionId,timeout=1800000){
  if(this.dead)return Promise.reject(new Error('Hermes disconnected'));
  if(this.turns.has(sessionId))throw new Error('Only one active turn');
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.turns.delete(sessionId);reject(new Error('Hermes turn outcome uncertain; do not replay'));},timeout);this.turns.set(sessionId,{resolve,reject,timer});});
 }
 fail(error){this.dead=true;for(const p of [...this.pending.values(),...this.turns.values()]){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.turns.clear();}
 close(){this.fail(new Error('Hermes disconnected'));this.lines.close();}
}
