import { createRoot } from 'react-dom/client';
import '../../src/app/globals.css';
import Layout from '../../src/app/dashboard/layout';
import Dialer from '../../src/app/dashboard/dialer/page';
import CallLead from '../../src/app/dashboard/call/[id]/page';
import Leads from '../../src/app/dashboard/leads/page';
import Detail from '../../src/app/dashboard/leads/[id]/page';
import Home from '../../src/app/dashboard/page';
import Users from '../../src/app/dashboard/users/page';
import Settings from '../../src/app/dashboard/settings/page';
import Tasks from '../../src/app/dashboard/tasks/page';
import Calls from '../../src/app/dashboard/call-history/page';
import { lead } from './server';
import { request as sessionRequest } from './session-fixture';
// Isolated harness only: no real authentication, SDK, provider or API requests.
window.fetch = async (input, init) => {
 const synthetic = await sessionRequest(input, init);
 if (synthetic) return synthetic;
 const url = String(input);
 if (init?.method && init.method !== 'GET') return Response.json({error:'Harness blocks writes'}, {status:403});
 if (url.includes('/api/dialer/intents')) return Response.json({intent:null});
 if (url.includes('/api/dialer/next-lead')) return Response.json({lead});
 if (url.includes('/api/dialer/leads/')) {
  const id = decodeURIComponent(url.split('/api/dialer/leads/')[1]?.split('?')[0] || lead.id);
  const numbers = [{sid:'2060000000000000002',phoneNumber:'+12065550102',friendlyName:'SYNTHETIC WA'},{sid:'6100000000000000001',phoneNumber:'+16105550101',friendlyName:'SYNTHETIC PA'}];
  return Response.json({lead:{...lead, id, location:'Pennsylvania'}, reason:null, message:null, numbers, caller:{...numbers[1], source:'locality'}});
 }
 if (url.includes('/api/dialer/numbers')) return Response.json({numbers:[{sid:'PN'+'1'.repeat(32),phoneNumber:'+12025550101',friendlyName:'SYNTHETIC office'}], nextPage:null,hasMore:false,truncated:false});
 if (url.includes('/api/lead-organizers/')) return Response.json({items:[],nextCursor:null});
 if (url.startsWith('/api/leads?')) return Response.json({leads:[lead],nextCursor:null});
 return Response.json({error:'Harness blocks unknown request'}, {status:403});
};
const query = new URLSearchParams(location.search);
const pages = { dialer: () => Dialer({ searchParams: Promise.resolve({}) }), call: () => CallLead({ params: Promise.resolve({ id: query.get("lead") || lead.id }) }), leads: () => Leads({searchParams:Promise.resolve({})}), detail: () => Detail({params:Promise.resolve({id:lead.id})}), home: () => Home(), users: () => Users(), settings: () => Settings(), tasks: () => Tasks(), calls: () => Calls() };
const key = new URLSearchParams(location.search).get('screen') as keyof typeof pages || 'dialer';
const page = await pages[key]();
createRoot(document.getElementById('root')!).render(<><div style={{background:'#ffe58f',padding:4,fontSize:12}}>SYNTHETIC COMPONENT HARNESS — no live account or calls</div>{await Layout({children:page})}</>);
