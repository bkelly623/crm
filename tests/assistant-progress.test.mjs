import {test} from 'node:test';import assert from 'node:assert/strict';
import {appendVisibleText} from '../scripts/assistant/progress.mjs';
test('shows actual assistant text while excluding reasoning, tool results and other sessions',()=>{
 const event=(type,text,session_id='s',extra={})=>({type,session_id,payload:{text,...extra}});
 assert.equal(appendVisibleText('',event('message.delta','Call script'),'s'),'Call script');
 for(const type of ['reasoning.delta','tool.complete'])assert.equal(appendVisibleText('safe',event(type,'secret'),'s'),'safe');
 assert.equal(appendVisibleText('safe',event('message.delta','wrong','other'),'s'),'safe');
 assert.equal(appendVisibleText('',event('message.interim','First instruction','s',{already_streamed:false}),'s'),'First instruction\n\n');
 assert.equal(appendVisibleText('First instruction',event('message.interim','First instruction','s',{already_streamed:true}),'s'),'First instruction\n\n');
});
