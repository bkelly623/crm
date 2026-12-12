import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {HermesRpc} from '../scripts/assistant/hermes-rpc.mjs';
test('correlates RPC replies and accepts only terminal events for the exact runtime session',async()=>{
 const child=new EventEmitter();child.stdout=new PassThrough();let sent=[];child.stdin={write:s=>sent.push(JSON.parse(s))};
 const rpc=new HermesRpc(child);const create=rpc.call('session.create',{profile:'dirtyharry'});
 child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:sent[0].id,result:{session_id:'runtime',stored_session_id:'stored'}})+'\n');
 assert.equal((await create).stored_session_id,'stored');
 const final=rpc.waitForTurn('runtime');
 child.stdout.write(JSON.stringify({method:'event',params:{type:'message.complete',session_id:'other',payload:{text:'wrong',status:'complete'}}})+'\n');
 child.stdout.write(JSON.stringify({method:'event',params:{type:'message.delta',session_id:'runtime',payload:{text:'partial'}}})+'\n');
 child.stdout.write(JSON.stringify({method:'event',params:{type:'message.complete',session_id:'runtime',payload:{text:'real final',status:'complete'}}})+'\n');
 assert.deepEqual(await final,{text:'real final',status:'complete'});rpc.close();
});
test('rejects an interrupted transport instead of silently replaying the prompt',async()=>{
 const child=new EventEmitter();child.stdout=new PassThrough();child.stdin={write:()=>{}};
 const rpc=new HermesRpc(child);const final=rpc.waitForTurn('runtime');const assertion=assert.rejects(final,/disconnected/);child.emit('exit',1);await assertion;rpc.close();
});
