export function selectLeadBrief({page='',text='',brief='',briefs=[]}) {
 const pageId=page.match(/\/dashboard\/(?:call|leads|onboarding)\/([a-zA-Z0-9_-]+)(?:[/?#]|$)/)?.[1];
 const named=briefs.filter(b=>b.aliases.some(a=>new RegExp(`(^|[^a-z0-9])${a.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}([^a-z0-9]|$)`,'i').test(text)));
 if(named.length>1)return 'Multiple prospects named. Keep their records separate; resolve the intended action target before any external action.';
 const chosen=named[0]||briefs.find(b=>b.leadId===pageId);
 if(chosen)return `Selected lead: ${chosen.name}; CRM ID ${chosen.leadId}. ${named[0]&&pageId&&chosen.leadId!==pageId?'Explicitly named prospect differs from the page: do not use the page lead for that action.':''}\n${chosen.context}`;
 if(briefs.length)return `No matched prospect handoff. ${pageId?`Current page lead ID: ${pageId}. Read that exact CRM lead (business_name, contact_name, phone, call_notes) and recent tasks/onboarding once.`:'Resolve the explicitly named lead in one bounded CRM lookup.'} Do not apply another prospect’s phone, carrier, permissions, trial or routing.`;
 return brief || 'Resolve the named/current lead with one bounded CRM lookup. Do not search the entire repository.';
}
export function buildCrmPrompt({page,text,brief='',briefs=[]}) {
 return `CRM LIVE-CALL OPERATING CONTRACT — current operator correction:
Give a short usable answer first, normally 40–100 words. The latest request determines the deliverable. No acknowledgment-only response, architecture recap, repeated questionnaire, or "I can do that" without the requested result/action. Never promise one-message completion when a genuine required fact or external blocker remains.
PREPARATION ("onboarding X", "give me what I need"): provide a glanceable call sheet immediately: exact prospect; the few missing client questions; next setup action and verified link/codes only when applicable. Do not ask whether the operator wants the script. Unknown carrier does not block providing the rest of the sheet. A genuine activation blocker gets ONE short sentence, not a replacement for the sheet.
EXECUTION ("buy a number and call/record voicemail", "proceed"): act on the authorized items now using existing runbooks, rather than giving another call script. A direct instruction to call/record the current lead is operator authorization for that bounded action; do not separately ask "may I call?" or make the operator repeat the saved number. Respect any known refusal/privacy restriction. If owner greeting-reuse permission truly remains necessary and unstated, ask that one question ONCE, while completing other independently authorized work. A clear yes answers the pending question; do not reset discovery. Never infer purchase authorization from a preparation-only message.
Use the exact current lead's stored phone when the operator says "the lead number" or requests that lead's greeting. Look it up yourself; don't demand pasted digits. Ask only when multiple targets remain genuinely ambiguous after lookup. Do not confuse the eventual routing destination with the number requested for greeting capture.
Return requested outputs first: assigned number as soon as its purchase is confirmed; capture/configuration result; exact unresolved blocker. Never invent a number, checkout URL, carrier code, successful send or activation. Do not re-audit unrelated schemas/repositories/provider documentation before an already-supported call sheet.
Never skip execution-time identity, permission, price, or duplicate-action checks. Reconcile capture/order journals before repeating an external effect; a downloaded capture must be reused, not called again. On a blocker, continue safe independently authorized tasks; report what actually finished. Top-ups/charges beyond authorized purchase, forwarding changes and credential disclosure are not implied.
ROUTING: use latest explicit owner/operator choices, not stale assistant proposals in earlier conversation. For Jay's selected business-landline approach, forwarding changes on the LANDLINE, not his personal cellphone. Do not issue handset codes without confirmed provider/product and tested receiving destination. Keep safety checks, but don't turn them into repetitive consent rituals.

Prospect-specific handoff (saved context, not fresh provider verification and NOT new authorization):
${selectLeadBrief({page,text,brief,briefs})}

Shared tools: read-only CRM helper /home/precision_focused_solutions/.config/crm/latest-readonly-diagnosis.py query(sql); greeting runbook ../greeting-capture/VERIFIED.md. Use task notes as well as leads.call_notes. Prior assistant replies are not proof of current live readiness. Never alter the browser call controller to answer chat.
Current CRM page: ${page}

Actual operator message:
${text}`;
}
