import { createRoot } from "react-dom/client";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { browserDependencies } from "@/components/dialer/voice-sdk-adapter";

const pass = { id: "11111111-1111-4111-8111-111111111111", version: 1 };
const calls: { url: string; method: string; body: string }[] = [];
let names: Record<string, string | null> = { "lead-1": null };
window.fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? String(init.body) : "";
  calls.push({ url, method, body });
  if (url.includes("lead-organizers/lists")) return Response.json({ items: [{ id: "list-1", name: "Selected list" }], nextCursor: null });
  if (url.includes("numbers")) return Response.json({ numbers: [{ sid: "PN" + "1".repeat(32), phoneNumber: "+12025550101", friendlyName: "Office" }], hasMore: false, truncated: false, nextPage: null });
  if (url.includes("token")) return Response.json({ token: "synthetic-not-a-real-token" });
  if (url.includes("next-lead")) return Response.json({ lead: { id: "lead-1", businessName: "Alpha Co", contactName: names["lead-1"], phone: "+12025550102", sdrStatus: "no_contact" }, pass });
  if (url === "/api/leads/lead-1" && method === "PATCH") {
    names = { "lead-1": JSON.parse(body).contactName ?? null };
    return Response.json({ lead: { id: "lead-1", contactName: names["lead-1"] } });
  }
  if (url === "/api/leads/lead-1") return Response.json({ lead: { id: "lead-1", contactName: names["lead-1"], notes: "" } });
  const path = new URL(url, "http://127.0.0.1").pathname;
  if (path === "/api/dialer/intents" && method === "POST") return Response.json({ intent: { id: "intent-1" }, callingAvailable: true, recording: "do-not-record" });
  if (path.startsWith("/api/dialer/intents/")) return Response.json({ intent: { id: "intent-1", leadId: "lead-1", state: "connected", parentStatus: "in-progress", childStatus: "in-progress", locked: true, canStartNewIntent: false, recording: "do-not-record", expiresAt: "2099-01-01", finishedAt: null } });
  if (path === "/api/dialer/intents") return Response.json({ intent: null });
  if (url === "/api/dialer/list-passes") return Response.json({ skipped: true });
  return Response.json({ error: "synthetic harness blocked this request" }, { status: 403 });
};

const device = { on() {}, destroy() {}, updateToken() {}, connect: async () => ({ on() {}, disconnect() { calls.push({ url: "disconnect", method: "LOCAL", body: "" }); }, mute() {}, sendDigits() {} }) };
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
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const found = button(name);
    if (found && !found.disabled) return found;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Missing ${name}`);
}
const result: Record<string, unknown> = { viewport: 0, kind: "synthetic-browser-panel", started: true };
(window as unknown as { __workflowResult?: Record<string, unknown> }).__workflowResult = result;
createRoot(document.getElementById("root")!).render(<DialerPanel smartViews={[]} />);
void (async () => {
  try {
    result.viewport = window.innerWidth;
    (await waitFor("Load lists")).click();
    for (let attempt = 0; attempt < 50 && !document.body.innerText.includes("Selected list"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const [list, caller] = [...document.querySelectorAll("select")] as HTMLSelectElement[];
    const option = [...list.options].find(item => item.textContent === "Selected list");
    list.value = option?.value ?? "";
    list.dispatchEvent(new Event("change", { bubbles: true }));
    (await waitFor("Load numbers")).click();
    for (let attempt = 0; attempt < 50 && !document.body.innerText.includes("Office"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const office = [...caller.options].find(item => item.textContent?.includes("Office"));
    caller.value = office?.value ?? "";
    caller.dispatchEvent(new Event("change", { bubbles: true }));
    result.selection = { list: list.value, caller: caller.value };
    (await waitFor("Start session")).click();
    for (let attempt = 0; attempt < 50 && !document.body.innerText.includes("Alpha Co"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    (await waitFor("Add name")).click();
    let input: HTMLInputElement | null = null;
    for (let attempt = 0; attempt < 50 && !input; attempt += 1) {
      input = document.querySelector("[aria-label='Contact name input']");
      if (!input) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!input) throw new Error("Missing name input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Ada");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    (await waitFor("Save name")).click();
    for (let attempt = 0; attempt < 50 && !document.body.innerText.includes("Name: Ada"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    result.savedName = document.body.innerText.includes("Name: Ada");
    result.readback = names["lead-1"];
    result.disconnectedDuringSave = calls.some(call => call.url === "disconnect");
    const intent = calls.find(call => call.url === "/api/dialer/intents" && call.method === "POST");
    result.intent = intent ? JSON.parse(intent.body) : null;
    (await waitFor("Notes & follow-up")).click();
    let notes: HTMLTextAreaElement | null = null;
    for (let attempt = 0; attempt < 50 && (!notes || notes.disabled); attempt += 1) {
      notes = document.querySelector("textarea");
      if (!notes || notes.disabled) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!notes) throw new Error("Missing notes");
    const tracked = notes as HTMLTextAreaElement & { _valueTracker?: { setValue: (value: string) => void } };
    tracked._valueTracker?.setValue("");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(notes, "Draft");
    notes.dispatchEvent(new Event("input", { bubbles: true }));
    notes.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor("Discard note draft");
    await new Promise(resolve => setTimeout(resolve, 50));
    const link = document.createElement("a");
    link.href = "/dashboard/leads";
    link.textContent = "Leads";
    document.body.append(link);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    for (let attempt = 0; attempt < 20 && !button("Stay on call") && !button("Stay on this page"); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!button("Stay on call") && !button("Stay on this page")) throw new Error(`No stay choice :: ${document.body.innerText.includes("Choose Stay")} :: ${document.body.innerText.slice(-400)}`);
    result.stayVisible = Boolean(button("Stay on call"));
    button("Stay on call")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    for (let attempt = 0; attempt < 20 && button("Stay on call"); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
    result.stayClosed = !button("Stay on call");
    result.stillConnected = !calls.some(call => call.url === "disconnect");
    result.done = true;
  } catch (error) {
    result.error = `${error instanceof Error ? error.message : "workflow failed"} :: ${JSON.stringify(result.selection)} :: ${document.body.innerText.slice(0, 300)}`;
  }
  (window as unknown as { __workflowResult?: Record<string, unknown> }).__workflowResult = result;
})();
