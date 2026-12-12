// Reference shown beside (desktop) or below a jump link (mobile) on every onboarding screen.
// Guidance only: it never dials, texts, changes routing, or bills.
const SECTIONS: { id: string; title: string; items: string[] }[] = [
  { id: "guide-call", title: "Setup-call checklist", items: [
    "Confirm the legal and public business names, business postal address, time zone and website.",
    "Confirm the owner's name and best phone or email for setup questions.",
    "Record the existing business number, its provider and whether it is a landline, VoIP or cellular line.",
    "Agree the route plan and who receives replies (the inbox recipient or operator).",
    "Record current business hours and how voicemail is set up today.",
    "Draft the reply text together and record the client's approval.",
    "Agree which services start first and schedule testing.",
    "Never collect passwords, card numbers, full EIN or document uploads here.",
  ] },
  { id: "guide-routing", title: "Phone routing: verify with the provider", items: [
    "Get forwarding instructions from the client's own provider (support article, portal or support line). Do not guess star codes or dial codes; they differ by carrier and plan.",
    "The client or their provider changes forwarding on their line. The CRM does not change phone routing.",
    "Conditional (no-answer) forwarding must keep the original caller's number. Test it from an outside phone before relying on it.",
    "If voicemail (carrier or desk phone) answers before the forward happens, the missed call may never be detected. Check the ring timeout and voicemail order.",
    "Hosting SMS on an existing number does not detect missed voice calls. Unanswered calls still need forwarding to a number that can detect them.",
    "Existing cellular numbers are generally not eligible for split hosting (texts on one provider, voice on another).",
    "Porting: do not promise a date or zero outage. The losing carrier controls timing; a port is a later, separate decision.",
  ] },
  { id: "guide-website", title: "Website access and forms", items: [
    "Ask the client to invite a user with the minimum access needed. Record only the invitation status here, never a password.",
    "Make only the changes the client approved, and confirm a backup exists before editing.",
    "An optional SMS opt-in form needs clear consent wording, links to the SMS terms and privacy policy, and a record of each consent.",
    "A general inquiry form on its own does not justify texting every missed caller.",
  ] },
  { id: "guide-registration", title: "Business separation and registration", items: [
    "A client's number may sit under the agency's provider account, but its texting registration must name the client's own brand and campaign.",
    "Never use the agency's campaign, or one client's campaign, to cover an unrelated client.",
    "Record the provider's registration status and reference ID only.",
  ] },
  { id: "guide-trial", title: "Trial timing and cost", items: [
    "Numbers, registration and usage cost the agency money even when the client's trial is free.",
    "Recommended: start the 30-day trial when the service is confirmed usable at go-live, not at number purchase or registration.",
    "Trial dates here are a record entered by the operator. Nothing in the CRM starts, stops or bills a trial.",
  ] },
];

export function OnboardingGuide() {
  return <section id="guide" aria-labelledby="guide-title" className="space-y-2 rounded-xl border border-border bg-white p-4 text-sm">
    <h2 id="guide-title" className="font-semibold">Setup guide</h2>
    {SECTIONS.map(s => <details key={s.id} id={s.id} className="rounded-lg border border-border p-3" open={s.id === "guide-call"}>
      <summary className="min-h-11 cursor-pointer font-medium">{s.title}</summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">{s.items.map(item => <li key={item}>{item}</li>)}</ul>
    </details>)}
  </section>;
}
