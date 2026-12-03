// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { InboxTabs } from "@/components/inbox/inbox-tabs";
import { BusinessInbox, REFRESH_MS } from "@/components/inbox/business-inbox";

const REMOTE = "+12025550123";
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const send = { enabled: true };
const party = { remote: REMOTE, lastAt: "2026-12-01T12:00:01.000Z", lastDirection: "outbound", lastStatus: "delivered", preview: "see you then", count: 2, lastSid: "SM" + "2".repeat(32) };
const msg = (over: Record<string, unknown>) => ({ sid: "SM" + "1".repeat(32), direction: "inbound", from: REMOTE, to: "+16103003001", body: "hello", at: "2026-12-01T12:00:00.000Z", dateSent: null, dateCreated: null, status: "received", errorCode: null, errorMessage: null, numMedia: 0, numSegments: 1, ...over });
const out = msg({ sid: "SM" + "2".repeat(32), direction: "outbound", from: "+16103003001", to: REMOTE, body: "see you then", at: "2026-12-01T12:00:01.000Z", status: "undelivered", errorCode: 30007, errorMessage: "Carrier violation" });
const meta = { number: "+16103003001", automation: "Automation off — manual only", configured: true, send };

function router(extra: (url: string, init?: RequestInit) => Response | undefined = () => undefined, sendCapability = send) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const custom = extra(url, init); if (custom) return custom;
    if (url.startsWith("/api/inbox/business/conversations")) return ok({ ...meta, send: sendCapability, parties: [party], next: null });
    if (url.startsWith("/api/inbox/business/messages")) return ok({ ...meta, send: sendCapability, remote: REMOTE, messages: [out, msg({})], next: null });
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const posts = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(c => (c[1] as RequestInit | undefined)?.method === "POST");

beforeEach(() => { vi.stubGlobal("crypto", { randomUUID: () => "55555555-5555-4555-8555-555555555555" }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("admin lands on the business tab; the other-number inbox is separately selectable; non-admin never sees the business tab", async () => {
  const f = router(url => url === "/api/inbox/conversations" ? ok({ conversations: [], next: null, unread: 0, receiving: true }) : undefined);
  render(<InboxTabs admin />);
  expect(screen.getByRole("tab", { name: "Business · 3001" }).getAttribute("aria-selected")).toBe("true");
  await screen.findByText("+12025550123");
  expect(screen.getByRole("status", { name: "Automation status" }).textContent).toBe("Automation off — manual only");
  expect(screen.queryByRole("button", { name: /enable|turn on|resume/i })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Other numbers" }));
  await screen.findByText("No text messages yet.");
  expect(f.mock.calls.some(c => c[0] === "/api/inbox/conversations")).toBe(true);
  cleanup();
  const g = router(url => url === "/api/inbox/conversations" ? ok({ conversations: [], next: null, unread: 0, receiving: true }) : undefined);
  render(<InboxTabs admin={false} />);
  await screen.findByText("No text messages yet.");
  expect(screen.queryByRole("tab")).toBeNull();
  expect(g.mock.calls.some(c => String(c[0]).startsWith("/api/inbox/business"))).toBe(false);
});

it("selecting a party and the new-message field only read: thread shows direction, from/to, status, error and SID; nothing is posted", async () => {
  const f = router();
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  const thread = screen.getByRole("region", { name: `Messages with ${REMOTE}` });
  expect(within(thread).getByText(/Sent · \+16103003001 → \+12025550123/)).toBeTruthy();
  expect(within(thread).getByText(/Received · \+12025550123 → \+16103003001/)).toBeTruthy();
  expect(thread.textContent).toContain("error 30007: Carrier violation");
  expect(thread.textContent).toContain("SM" + "2".repeat(32));
  fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
  fireEvent.change(screen.getByLabelText("New message number"), { target: { value: "(303) 555-0111" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await screen.findByRole("region", { name: "Messages with +13035550111" });
  fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
  fireEvent.change(screen.getByLabelText("New message number"), { target: { value: "12345" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect((await screen.findByRole("alert")).textContent).toContain("valid number");
  expect(posts(f)).toHaveLength(0);
});

it("refreshes on demand and automatically about every 15s while visible, picks up new replies, and never posts", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let reply = false;
  const f = router(url => url.startsWith("/api/inbox/business/messages") ? ok({ ...meta, remote: REMOTE, messages: reply ? [msg({ sid: "SM" + "3".repeat(32), body: "new reply", at: "2026-12-01T12:05:00.000Z" }), out, msg({})] : [out, msg({})], next: null }) : undefined);
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  const before = f.mock.calls.length;
  reply = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_MS + 100); });
  await screen.findByText("new reply");
  expect(f.mock.calls.length).toBeGreaterThan(before);
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  const hidden = f.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_MS * 2); });
  expect(f.mock.calls.length).toBe(hidden);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(f.mock.calls.length).toBeGreaterThan(hidden));
  expect(posts(f)).toHaveLength(0);
});

it("sending needs Review then an explicit confirm showing exact From, To and text; cancel sends nothing", async () => {
  const f = router(url => url === "/api/inbox/business/send" ? ok({ state: "sent", sid: "SM" + "9".repeat(32), requestId: "x" }) : undefined);
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  const text = screen.getByLabelText(/Message to/);
  fireEvent.change(text, { target: { value: "Line one\nLine two" } });
  expect(posts(f)).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  const confirm = screen.getByRole("group", { name: "Confirm send" });
  expect(confirm.textContent).toContain("+16103003001");
  expect(confirm.textContent).toContain(REMOTE);
  expect(confirm.textContent).toContain("Line one\nLine two");
  expect(posts(f)).toHaveLength(0);
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(posts(f)).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and send" }));
  await waitFor(() => expect(posts(f)).toHaveLength(1));
  const [url, init] = posts(f)[0] as [string, RequestInit];
  expect(url).toBe("/api/inbox/business/send");
  expect(JSON.parse(init.body as string)).toEqual({ requestId: "55555555-5555-4555-8555-555555555555", to: REMOTE, body: "Line one\nLine two", confirmed: true });
  await screen.findByText(/Sent \(SM9+\)/);
});

it("an unknown outcome is shown clearly and the same request id is reused, never a new one", async () => {
  const f = router(url => url === "/api/inbox/business/send" ? ok({ state: "unknown", error: "The request to the provider did not complete. The message may or may not have been sent; check history before sending again." }, 502) : undefined);
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  fireEvent.change(screen.getByLabelText(/Message to/), { target: { value: "hi" } });
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and send" }));
  await screen.findByText(/Outcome unknown — not retried/);
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Re-check this request" }));
  await waitFor(() => expect(posts(f)).toHaveLength(2));
  const ids = posts(f).map(c => JSON.parse((c[1] as RequestInit).body as string).requestId);
  expect(new Set(ids).size).toBe(1);
});

it("a lost response is treated as unknown and server refusals (STOP) are shown as not sent", async () => {
  let n = 0;
  router(url => { if (url === "/api/inbox/business/send") { if (n++ === 0) throw new Error("network"); return ok({ state: "failed", error: "This contact's latest keyword was STOP. Not sent." }, 409); } });
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  fireEvent.change(screen.getByLabelText(/Message to/), { target: { value: "hi" } });
  fireEvent.click(screen.getByRole("button", { name: "Review message" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and send" }));
  await screen.findByText(/Outcome unknown — not retried/);
  fireEvent.click(screen.getByRole("button", { name: "Re-check this request" }));
  await screen.findByText(/Not sent\. This contact's latest keyword was STOP/);
});

it("shows sending as unavailable and disables review when the server lacks credentials", async () => {
  router(undefined, { enabled: false, reason: "Sending is unavailable: business SMS provider credentials are not configured on the server." } as typeof send);
  render(<BusinessInbox />);
  fireEvent.click(await screen.findByText("+12025550123"));
  await screen.findByText("hello");
  expect(screen.getByText(/credentials are not configured/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Message to/), { target: { value: "hi" } });
  expect((screen.getByRole("button", { name: "Review message" }) as HTMLButtonElement).disabled).toBe(true);
});

it("surfaces a provider/config error instead of an empty inbox", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ok({ ...meta, configured: false, send: { enabled: false, reason: "n/a" }, error: "The business line is not configured on the server." }, 503)));
  render(<BusinessInbox />);
  expect((await screen.findByRole("alert")).textContent).toContain("not configured");
  expect(screen.getByRole("note").textContent).toContain("not configured");
});
