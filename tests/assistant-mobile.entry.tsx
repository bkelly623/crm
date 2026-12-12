import React from "react";
import {createRoot} from "react-dom/client";
import {AssistantChat} from "../src/components/assistant/assistant-chat";
import "../src/app/globals.css";
const messages:{id:string;role:string;text:string;status:string}[]=[];
window.fetch=async (_url,init)=>{if(init?.method==='POST'){messages.push({id:'u',role:'user',text:JSON.parse(String(init.body)).text,status:'complete'},{id:'a',role:'assistant',text:'Synthetic UI fixture — no call placed.\n1. Confirm greeting permission.\n2. Confirm carrier and notification destination.\n3. Say Proceed when ready.',status:'complete'});}return Response.json({connected:true,messages,pending:null});};
createRoot(document.getElementById('root')!).render(<><main className="p-5"><p>UI fixture · no real call</p><h1 className="text-xl">Individual calling page</h1><button className="my-4 rounded bg-red-700 p-3 text-white">Hang up (fixture)</button></main><AssistantChat/></>);
