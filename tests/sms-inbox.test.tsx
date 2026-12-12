// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { consentKeyword, smsInboxConfig, smsReplyCapability } from "@/lib/sms/config";
import { parseReceived } from "@/lib/sms/inbound";
import { InboxView } from "@/components/inbox/inbox-view";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const PROFILE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const env = (extra: Record<string, string> = {}) => ({ TELNYX_SMS_INBOX_ENABLED: "true", TELNYX_MESSAGING_PROFILE_ID: PROFILE, TELNYX_SMS_NUMBERS: "+13125550100", ...extra }) as unknown as NodeJS.ProcessEnv;

it("settings fail closed unless enabled with a profile id and valid owned numbers; keyword lists are exact", () => {
  expect(smsInboxConfig(env())).toMatchObject({ messagingProfileId: PROFILE, numbers: ["+13125550100"], optOut: expect.arrayContaining(["STOP"]), optIn: ["START", "UNSTOP"] });
  const bads: Record<string, string>[] = [{ TELNYX_SMS_INBOX_ENABLED: "1" }, { TELNYX_MESSAGING_PROFILE_ID: "" }, { TELNYX_MESSAGING_PROFILE_ID: "PROFILE" }, { TELNYX_SMS_NUMBERS: "" }, { TELNYX_SMS_NUMBERS: "3125550100" }, { TELNYX_SMS_OPT_OUT_KEYWORDS: "stop" }, { TELNYX_SMS_OPT_OUT_KEYWORDS: "STOP,START" }];
  for (const bad of bads)
    expect(smsInboxConfig(env(bad))).toBeNull();
  expect(smsInboxConfig({} as NodeJS.ProcessEnv)).toBeNull();
  const config = smsInboxConfig(env({ TELNYX_SMS_OPT_OUT_KEYWORDS: "STOP,ARRET" }))!;
  expect(consentKeyword(" stop\n", config)).toEqual({ state: "opted_out", keyword: "STOP" });
  expect(consentKeyword("Arret", config)).toEqual({ state: "opted_out", keyword: "ARRET" });
  expect(consentKeyword("UNSUBSCRIBE", config)).toBeNull();
  for (const generic of ["please stop", "stop it", "STOP!", "start over", "yes"]) expect(consentKeyword(generic, config)).toBeNull();
  expect(smsReplyCapability()).toEqual({ enabled: false, reason: expect.stringContaining("not enabled") });
});

it("parses only inbound messages for the configured profile and exactly one owned destination", () => {
  const config = smsInboxConfig(env({ TELNYX_SMS_NUMBERS: "+13125550100,+13125550101" }))!;
  const event = (payload: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => ({ data: { id: "evt-1", event_type: "message.received", occurred_at: "2026-10-16T12:00:00.000Z", ...data, payload: { record_type: "message", direction: "inbound", id: "msg-1", messaging_profile_id: PROFILE, from: { phone_number: "+12025550101" }, to: [{ phone_number: "+13125550100" }], text: "hi", media: [{ url: "https://media.example/x" }], received_at: "2026-10-16T11:59:59.000Z", ...payload } } });
  expect(parseReceived(event(), config)).toEqual({ eventId: "evt-1", occurredAt: new Date("2026-10-16T12:00:00.000Z"), messageId: "msg-1", owned: "+13125550100", remote: "+12025550101", text: "hi", mediaCount: 1, receivedAt: new Date("2026-10-16T11:59:59.000Z") });
  expect(parseReceived(event({ messaging_profile_id: "11111111-1111-4111-8111-111111111111" }), config)).toBe("wrong_profile");
  expect(parseReceived(event({ to: [{ phone_number: "+13125559999" }] }), config)).toBe("wrong_destination");
  expect(parseReceived(event({ to: [{ phone_number: "+13125550100" }, { phone_number: "+13125550101" }] }), config)).toBe("wrong_destination");
  expect(parseReceived(event({ direction: "outbound" }), config)).toBe("malformed");
  expect(parseReceived(event({ from: { phone_number: "+13125550100" } }), config)).toBe("malformed");
  expect(parseReceived(event({ text: "x".repeat(20001) }), config)).toBe("malformed");
  expect(parseReceived(event({}, { id: "" }), config)).toBe("malformed");
  expect(parseReceived(event({}, { occurred_at: "yesterday" }), config)).toBe("malformed");
});

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conversation = { id: "11111111-1111-4111-8111-111111111111", ownedNumber: "+13125550100", remoteNumber: "+12025550103", leadId: null, linkState: "unlinked", businessName: null, contactName: null, lastMessageAt: "2026-10-16T12:00:00.000Z", unread: 2, preview: "wrong number?", consent: null };

it("inbox shows the not-configured banner, real conversations, unread badges, and an empty state without fakes", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({ conversations: [], next: null, unread: 0, receiving: false })));
  render(<InboxView />);
  await screen.findByText("No text messages yet.");
  expect(screen.getByRole("note").textContent).toContain("Receiving is not configured");
  cleanup();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({ error: "The text inbox is not set up yet.", receiving: false }, 503)));
  render(<InboxView />);
  expect((await screen.findByRole("alert")).textContent).toContain("not set up yet");
  expect(screen.getByRole("note")).toBeTruthy();
});

it("opening a thread loads persisted messages oldest-first, marks read once, pages older, and keeps reply blocked", async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/inbox/conversations") return ok({ conversations: [conversation], next: null, unread: 2, receiving: true });
    if (init?.method === "POST") return ok({ marked: 2 });
    if (url.includes("beforeAt")) return ok({ messages: [{ id: "m0", body: "earliest", mediaCount: 0, receivedAt: "2026-10-16T10:00:00.000Z", read: true }], next: null, reply: { enabled: false, reason: "Replies are not enabled yet: outbound messaging and number registration have not been verified." } });
    return ok({ conversation, messages: [{ id: "m2", body: "wrong number?", mediaCount: 1, receivedAt: "2026-10-16T12:00:00.000Z", read: false }, { id: "m1", body: "hello", mediaCount: 0, receivedAt: "2026-10-16T11:00:00.000Z", read: false }], next: { at: "2026-10-16T11:00:00.000Z", id: "m1" }, reply: { enabled: false, reason: "Replies are not enabled yet: outbound messaging and number registration have not been verified." } });
  });
  vi.stubGlobal("fetch", fetch);
  render(<InboxView />);
  expect((await screen.findByLabelText("2 unread")).textContent).toBe("2");
  expect(screen.getByText("Unknown number — not linked to a lead")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /\+12025550103/ }));
  await screen.findByText("wrong number?");
  expect(screen.getAllByRole("listitem").map(li => li.textContent?.split("Received")[0])).toEqual(["hello", "wrong number?1 attachment not shown"]);
  await waitFor(() => expect(fetch.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1));
  expect(JSON.parse(String(fetch.mock.calls.find(c => c[1]?.method === "POST")![1]!.body))).toEqual({ action: "read", upTo: "2026-10-16T12:00:00.000Z" });
  fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
  await screen.findByText("earliest");
  expect(fetch.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1);
  expect((screen.getByRole("button", { name: "Send reply" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("Reply text") as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.getByText(/Replies are not enabled yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
  expect(screen.getByLabelText("Unread messages").textContent).toBe("0");
});
