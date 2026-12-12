export function appendVisibleText(current,event,sessionId){
 if(event.session_id!==sessionId || typeof event.payload?.text!=='string')return current;
 if(event.type==='message.delta')return (current+event.payload.text).slice(0,50000);
 if(event.type==='message.interim')return (current+(event.payload.already_streamed?'':event.payload.text)+'\n\n').slice(0,50000);
 return current;
}
