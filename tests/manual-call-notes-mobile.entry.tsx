import { createRoot } from "react-dom/client";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";
import { browserDependencies } from "@/components/dialer/voice-sdk-adapter";

const longUrl = "https://example.com/" + "very-long-unbroken-segment-".repeat(12);
let callNotes: string | null = `Asked for pricing.\nSee ${longUrl}`;
const calls: { url: string; method: string }[] = [];
window.fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push({ url, method });
  const path = new URL(url, "http://127.0.0.1").pathname;
  if (path === "/api/dialer/leads/lead-1") return Response.json({ lead: { id: "lead-1", businessName: "Alpha Plumbing and Heating of Greater Allentown", contactName: "Ada", phone: "+12025550102", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null }, reason: null, message: null, numbers: [{ sid: "PN" + "1".repeat(32), phoneNumber: "+12025550101" }], caller: { sid: "PN" + "1".repeat(32), phoneNumber: "+12025550101", source: "default" } });
  if (path === "/api/leads/lead-1" && method === "PATCH") {
    callNotes = JSON.parse(String(init?.body)).callNotes ?? null;
    return Response.json({ lead: { id: "lead-1", callNotes } });
  }
  if (path === "/api/leads/lead-1") return Response.json({ lead: { id: "lead-1", notes: "Imported provenance", callNotes } });
  if (url.includes("token")) return Response.json({ token: "synthetic-not-a-real-token" });
  if (path === "/api/dialer/intents" && method === "POST") return Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" });
  if (path.startsWith("/api/dialer/intents/")) return Response.json({ intent: { id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2099-01-01", finishedAt: null } });
  if (path === "/api/dialer/intents") return Response.json({ intent: null });
  return Response.json({ error: "synthetic harness blocked this request" }, { status: 403 });
};

let disconnects = 0;
let connects = 0;
const device = { on() {}, destroy() {}, updateToken() {}, connect: async () => { connects += 1; return { on() {}, disconnect() { disconnects += 1; }, mute() {}, sendDigits() {} }; } };
Object.assign(browserDependencies, {
  fetch: (...args: Parameters<typeof fetch>) => window.fetch(...args),
  microphone: async () => undefined,
  createDevice: async () => device,
  schedule: (callback: () => void, delay: number) => window.setTimeout(callback, delay),
  cancel: (timer: number) => window.clearTimeout(timer),
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === name) as HTMLButtonElement | undefined;
}
async function waitFor(name: string) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const found = button(name);
    if (found && !found.disabled) return found;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Missing ${name}`);
}
function overflow() {
  const width = window.innerWidth;
  const wide = [...document.querySelectorAll("body *")].filter(node => node.getBoundingClientRect().right > width + 0.5).map(node => `${node.tagName}.${String((node as HTMLElement).className).slice(0, 40)}`);
  return { scrollWidth: document.documentElement.scrollWidth, wide: wide.slice(0, 5) };
}
const result: Record<string, unknown> = { viewport: 0, kind: "synthetic-manual-call-notes" };
(window as unknown as { __workflowResult?: Record<string, unknown> }).__workflowResult = result;
createRoot(document.getElementById("root")!).render(<div className="min-w-0 p-4 pb-8 sm:p-6 lg:p-8">
  <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Call this lead</h1>
  <SingleLeadCall leadId="lead-1" voiceProvider="twilio" />
</div>);
void (async () => {
  try {
    result.viewport = window.innerWidth;
    (await waitFor("Call Alpha Plumbing and Heating of Greater Allentown")).click();
    await waitFor("Hang up");
    for (let attempt = 0; attempt < 80 && !document.querySelector("[aria-label='Saved notes']"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    result.idle = overflow();
    result.showsImported = document.body.innerText.includes("Imported provenance");
    (await waitFor("Add to notes")).click();
    await new Promise(resolve => setTimeout(resolve, 100));
    const editor = document.querySelector("textarea[aria-label='Notes draft']") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(editor, editor.value + "Demo booked Friday " + "x".repeat(120));
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
    result.editing = overflow();
    const hang = button("Hang up call");
    const rect = hang?.getBoundingClientRect();
    result.hangUpInPanel = Boolean(hang && !hang.disabled && rect && rect.height >= 44 && rect.right <= window.innerWidth);
    (await waitFor("Save notes")).click();
    for (let attempt = 0; attempt < 80 && !document.body.innerText.includes("Notes saved and confirmed."); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    result.saved = document.body.innerText.includes("Notes saved and confirmed.");
    result.readback = callNotes?.endsWith("x".repeat(120)) ?? false;
    result.afterSave = overflow();
    result.connects = connects;
    result.disconnects = disconnects;
    result.stillConnected = Boolean(button("Hang up"));
    result.nextLead = calls.some(call => call.url.includes("next-lead"));
    result.intentPosts = calls.filter(call => call.method === "POST").length;
    result.done = true;
  } catch (error) { result.error = error instanceof Error ? error.message : String(error); }
})();
