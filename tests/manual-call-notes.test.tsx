// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";

const rtc = vi.hoisted(() => ({ newCall: vi.fn(), disconnect: vi.fn(), hangup: vi.fn() }));
vi.mock("@telnyx/webrtc", () => ({
  TelnyxRTC: class {
    on(event: string, listener: () => void) { if (event === "telnyx.ready") queueMicrotask(listener); }
    connect() {}
    disconnect() { rtc.disconnect(); }
    newCall(options: unknown) { return rtc.newCall(options); }
  },
}));

const pa = { sid: "6100000000000000001", phoneNumber: "+16105550101", friendlyName: "PA office" };
const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: "Ada", phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: "Pennsylvania", website: null };
const intentId = "11111111-1111-4111-8111-111111111111";
const issued = { id: intentId, leadId: "lead-owned", state: "issued", expiresAt: "2099-01-01T00:00:00.000Z", parentStatus: null, childStatus: null, finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };
const imported = "Imported from Outscraper row 12 — provenance only";

type Store = { callNotes: string | null; patch?: (body: Record<string, unknown>) => Response | null; read?: () => Response | null; hold?: Promise<void> };
let store: Store;

beforeEach(() => {
  store = { callNotes: "Asked for pricing.\nCall back Tuesday." };
  rtc.newCall.mockReset(); rtc.disconnect.mockReset(); rtc.hangup.mockReset();
  rtc.newCall.mockReturnValue({ on() {}, hangup: rtc.hangup, muteAudio() {}, unmuteAudio() {} });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) } });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

function install() {
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null, numbers: [pa], caller: { ...pa, source: "default" } });
    if (url === "/api/telnyx/token") return Response.json({ token: "synthetic-token", provider: "telnyx", parkDestination: "sip:crm@sip.telnyx.com" });
    if (url === "/api/dialer/intents" && init?.method === "POST") return Response.json({ intent: { id: intentId }, callingAvailable: true, recording: "do-not-record" }, { status: 201 });
    if (url === "/api/leads/lead-owned" && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const override = store.patch?.(body);
      if (override) return override;
      store.callNotes = typeof body.callNotes === "string" ? body.callNotes : null;
      return Response.json({ lead: { id: "lead-owned", callNotes: store.callNotes } });
    }
    if (url === "/api/leads/lead-owned") {
      if (store.hold) await store.hold;
      const override = store.read?.();
      if (override) return override;
      return Response.json({ lead: { ...lead, email: "ada@example.com", notes: imported, callNotes: store.callNotes, tasks: [], calls: [] } });
    }
    if (url.startsWith("/api/dialer/intents/")) return Response.json({ intent: issued });
    return Response.json({ intent: null });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const notesPanel = () => screen.getByRole("region", { name: "Lead notes" });
const posts = (fetcher: ReturnType<typeof install>) => fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/dialer/intents" && init?.method === "POST");
const recovers = (fetcher: ReturnType<typeof install>) => fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/dialer/intents" && !init?.method);
const tokens = (fetcher: ReturnType<typeof install>) => fetcher.mock.calls.filter(([url]) => String(url) === "/api/telnyx/token");

async function connect(fetcher: ReturnType<typeof install>) {
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  fireEvent.click(await screen.findByRole("button", { name: "Call Owned fixture" }));
  await screen.findByRole("button", { name: "Hang up" });
  await waitFor(() => expect(rtc.newCall).toHaveBeenCalledOnce());
  expect(posts(fetcher)).toHaveLength(1);
}

it("shows existing human notes on the manual call screen without navigating, and never shows imported provenance", async () => {
  install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  await screen.findByRole("button", { name: "Call Owned fixture" });
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  await waitFor(() => expect(within(panel).getByLabelText("Saved notes").textContent).toBe("Asked for pricing.\nCall back Tuesday."));
  expect(screen.queryByText(imported)).toBeNull();
  expect(document.body.textContent).not.toContain("Outscraper");
  expect(within(panel).getByRole("button", { name: "Edit notes" })).toBeTruthy();
  expect(within(panel).getByRole("button", { name: "Add to notes" })).toBeTruthy();
});

it("distinguishes loading, load failure and empty notes", async () => {
  let release: () => void = () => {};
  install();
  store.hold = new Promise<void>(resolve => { release = resolve; });
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  expect(await screen.findByText("Loading notes…")).toBeTruthy();
  expect(screen.queryByText("No notes yet.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit notes" })).toBeNull();
  store.read = () => Response.json({ error: "Could not load lead. Please retry." }, { status: 500 });
  release();
  expect(await screen.findByText(/Could not load notes/)).toBeTruthy();
  expect(screen.queryByText("No notes yet.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit notes" })).toBeNull();
  store.read = undefined; store.hold = undefined; store.callNotes = null;
  fireEvent.click(screen.getByRole("button", { name: "Retry loading notes" }));
  expect(await screen.findByText("No notes yet.")).toBeTruthy();
  expect(screen.queryByText(/Could not load notes/)).toBeNull();
  expect(screen.getByRole("button", { name: "Add to notes" })).toBeTruthy();
});

it("appends and saves notes during a connected call with exact readback, without reconnecting or disconnecting", async () => {
  const fetcher = install();
  await connect(fetcher);
  const recoverCount = recovers(fetcher).length;
  const tokenCount = tokens(fetcher).length;
  const panel = notesPanel();
  await waitFor(() => expect(within(panel).getByLabelText("Saved notes").textContent).toContain("Call back Tuesday."));
  fireEvent.click(within(panel).getByRole("button", { name: "Add to notes" }));
  const draft = within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement;
  expect(draft.value).toBe("Asked for pricing.\nCall back Tuesday.\n");
  fireEvent.change(draft, { target: { value: draft.value + "Owner wants a demo Friday." } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  expect(await within(panel).findByText("Notes saved and confirmed.")).toBeTruthy();
  const patch = fetcher.mock.calls.find(([url, init]) => String(url) === "/api/leads/lead-owned" && init?.method === "PATCH");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ callNotes: "Asked for pricing.\nCall back Tuesday.\nOwner wants a demo Friday." });
  expect(store.callNotes).toBe("Asked for pricing.\nCall back Tuesday.\nOwner wants a demo Friday.");
  expect(within(panel).getByLabelText("Saved notes").textContent).toBe("Asked for pricing.\nCall back Tuesday.\nOwner wants a demo Friday.");
  expect(within(panel).queryByLabelText("Notes draft")).toBeNull();
  expect(rtc.newCall).toHaveBeenCalledOnce();
  expect(rtc.hangup).not.toHaveBeenCalled();
  expect(rtc.disconnect).not.toHaveBeenCalled();
  expect(posts(fetcher)).toHaveLength(1);
  expect(recovers(fetcher)).toHaveLength(recoverCount);
  expect(tokens(fetcher)).toHaveLength(tokenCount);
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("next-lead"))).toBe(false);
});

it("keeps the draft and the call when the save fails or readback does not match", async () => {
  const fetcher = install();
  await connect(fetcher);
  const panel = notesPanel();
  await waitFor(() => expect(within(panel).getByLabelText("Saved notes").textContent).toContain("Tuesday"));
  fireEvent.click(within(panel).getByRole("button", { name: "Edit notes" }));
  const draft = within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "Rewritten during call" } });
  store.patch = () => Response.json({ error: "Could not save lead. Please retry." }, { status: 500 });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  expect((await within(panel).findByRole("alert")).textContent).toMatch(/draft is kept/);
  expect((within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement).value).toBe("Rewritten during call");
  expect(within(panel).getByLabelText("Saved notes").textContent).toBe("Asked for pricing.\nCall back Tuesday.");

  store.patch = () => Response.json({ lead: { id: "lead-owned" } });
  store.read = () => Response.json({ lead: { id: "lead-owned", callNotes: "Something else" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/leads/lead-owned" && init?.method === "PATCH")).toHaveLength(2));
  expect((await within(panel).findByRole("alert")).textContent).toMatch(/draft is kept/);
  expect((within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement).value).toBe("Rewritten during call");

  store.read = () => Response.json({ lead: { id: "lead-other", callNotes: "Rewritten during call" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url, init]) => String(url) === "/api/leads/lead-owned" && init?.method === "PATCH")).toHaveLength(3));
  expect((await within(panel).findByRole("alert")).textContent).toMatch(/draft is kept/);
  expect(within(panel).queryByText("Notes saved and confirmed.")).toBeNull();

  expect(rtc.hangup).not.toHaveBeenCalled();
  expect(rtc.disconnect).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Hang up" })).toBeTruthy();
});

it("rejects notes over the existing 20000 character limit before writing", async () => {
  const fetcher = install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Edit notes" }));
  fireEvent.change(within(panel).getByLabelText("Notes draft"), { target: { value: "x".repeat(20001) } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  expect((await within(panel).findByRole("alert")).textContent).toMatch(/20000/);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});

it("cancel restores the saved notes without writing", async () => {
  const fetcher = install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Edit notes" }));
  fireEvent.change(within(panel).getByLabelText("Notes draft"), { target: { value: "discard me" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel notes" }));
  expect(within(panel).queryByLabelText("Notes draft")).toBeNull();
  expect(within(panel).getByLabelText("Saved notes").textContent).toBe("Asked for pricing.\nCall back Tuesday.");
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});

it("Hang up stays usable while a notes draft is open, keeps the draft, and the manual path never loads a next lead", async () => {
  const fetcher = install();
  await connect(fetcher);
  const panel = notesPanel();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add to notes" }));
  const draft = within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: draft.value + "Hung up mid-sentence" } });
  const hang = screen.getByRole("button", { name: "Hang up" }) as HTMLButtonElement;
  expect(hang.disabled).toBe(false);
  fireEvent.click(hang);
  await waitFor(() => expect(rtc.hangup).toHaveBeenCalled());
  expect((within(notesPanel()).getByLabelText("Notes draft") as HTMLTextAreaElement).value).toContain("Hung up mid-sentence");
  fireEvent.click(within(notesPanel()).getByRole("button", { name: "Save notes" }));
  expect(await within(notesPanel()).findByText("Notes saved and confirmed.")).toBeTruthy();
  expect(store.callNotes).toContain("Hung up mid-sentence");
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(screen.getByText("Owned fixture")).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("next-lead"))).toBe(false);
  expect(posts(fetcher)).toHaveLength(1);
  expect(rtc.newCall).toHaveBeenCalledOnce();
});

it("offers Hang up call beside the open notes editor only while a call is live", async () => {
  const fetcher = install();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const idle = await screen.findByRole("region", { name: "Lead notes" });
  fireEvent.click(await within(idle).findByRole("button", { name: "Edit notes" }));
  expect(within(idle).queryByRole("button", { name: "Hang up call" })).toBeNull();
  fireEvent.click(within(idle).getByRole("button", { name: "Cancel notes" }));
  fireEvent.click(screen.getByRole("button", { name: "Call Owned fixture" }));
  await screen.findByRole("button", { name: "Hang up" });
  fireEvent.click(within(notesPanel()).getByRole("button", { name: "Edit notes" }));
  fireEvent.change(within(notesPanel()).getByLabelText("Notes draft"), { target: { value: "keep me" } });
  fireEvent.click(within(notesPanel()).getByRole("button", { name: "Hang up call" }));
  await waitFor(() => expect(rtc.hangup).toHaveBeenCalledOnce());
  expect((within(notesPanel()).getByLabelText("Notes draft") as HTMLTextAreaElement).value).toBe("keep me");
  expect(posts(fetcher)).toHaveLength(1);
});

it("a fresh load of the manual call screen shows the persisted notes", async () => {
  install();
  const first = render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const panel = await screen.findByRole("region", { name: "Lead notes" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Add to notes" }));
  const draft = within(panel).getByLabelText("Notes draft") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: draft.value + "Persist me" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Save notes" }));
  await within(panel).findByText("Notes saved and confirmed.");
  first.unmount();
  render(<SingleLeadCall leadId="lead-owned" voiceProvider="telnyx" />);
  const again = await screen.findByRole("region", { name: "Lead notes" });
  await waitFor(() => expect(within(again).getByLabelText("Saved notes").textContent).toBe("Asked for pricing.\nCall back Tuesday.\nPersist me"));
  expect(rtc.newCall).not.toHaveBeenCalled();
});
