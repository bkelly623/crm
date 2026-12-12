// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailSentMarker } from "@/components/leads/email-sent-marker";
import { LeadHistory } from "@/components/leads/lead-history";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const activity = { id: "act-1", kind: "email_sent_manual", at: "2026-10-15T23:00:00.000Z", mine: true };

it("marks once, reads the persisted marker back, and labels it as not sent by the CRM", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(ok({ activities: [] }))
    .mockResolvedValueOnce(ok({ activity }, 201))
    .mockResolvedValueOnce(ok({ activities: [activity] }));
  vi.stubGlobal("fetch", fetch);
  render(<EmailSentMarker leadId="lead-1" />);
  await screen.findByText("No manual email markers yet.");
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
  await screen.findByText("Marked: you emailed this lead outside the CRM.");
  expect(screen.getByText(/Email sent elsewhere — marked manually \(not sent by the CRM\) by you/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/email was sent by the CRM|delivered/i);
  expect(fetch.mock.calls.map(c => c[0])).toEqual(["/api/leads/lead-1/activities", "/api/leads/lead-1/activities", "/api/leads/lead-1/activities"]);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ kind: "email_sent_manual", clientKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});

it("a lost response keeps the draft click: retry replays the same key and never duplicates", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(ok({ activities: [] }))
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce(ok({ error: "boom" }, 500))
    .mockResolvedValueOnce(ok({ activity }, 200))
    .mockResolvedValueOnce(ok({ activities: [activity] }));
  vi.stubGlobal("fetch", fetch);
  render(<EmailSentMarker leadId="lead-1" />);
  await screen.findByText("No manual email markers yet.");
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Retrying will not add a duplicate");
  fireEvent.click(screen.getByRole("button", { name: "Retry marking email sent" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  fireEvent.click(await screen.findByRole("button", { name: "Retry marking email sent" }));
  await screen.findByText("Marked: you emailed this lead outside the CRM.");
  const keys = [1, 2, 3].map(i => JSON.parse(fetch.mock.calls[i][1].body).clientKey);
  expect(new Set(keys).size).toBe(1);
  expect(fetch.mock.calls.every(c => String(c[0]).startsWith("/api/leads/lead-1/activities"))).toBe(true);
  // The next click is a new statement with a new key.
  fetch.mockResolvedValueOnce(ok({ activity: { ...activity, id: "act-2" } }, 201)).mockResolvedValueOnce(ok({ activities: [activity, { ...activity, id: "act-2" }] }));
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(7));
  expect(JSON.parse(fetch.mock.calls[5][1].body).clientKey).not.toBe(keys[0]);
});

it("does not claim success when the read-back misses the marker, and reports an uninstalled table", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(ok({ activities: [] }))
    .mockResolvedValueOnce(ok({ activity }, 201))
    .mockResolvedValueOnce(ok({ activities: [] }));
  vi.stubGlobal("fetch", fetch);
  render(<EmailSentMarker leadId="lead-1" />);
  await screen.findByText("No manual email markers yet.");
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not read the marker back");
  expect(screen.queryByRole("status")).toBeNull();
  cleanup();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ error: "Manual email marking is not available yet." }, 503)));
  render(<EmailSentMarker leadId="lead-1" />);
  await screen.findByText("Manual email marking is not available yet.");
  expect((screen.getByRole("button", { name: "Mark email sent (manually)" }) as HTMLButtonElement).disabled).toBe(true);
});

it("load failure offers a retry", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(ok({ activities: [activity] })));
  render(<EmailSentMarker leadId="lead-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry loading email activity" }));
  await screen.findByText(/marked manually \(not sent by the CRM\)/);
});

const attempt = (i: number) => ({ id: `call:c${i}`, at: `2026-10-0${i}T00:00:00.000Z`, outcome: "no_answer", recording: "none" as const });
it("history continues only from the server cursor, retries a failed page, and drops unknown fields", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(ok({ attempts: [{ ...attempt(2), recordingUrl: "https://provider.example/x" }], next: null }));
  vi.stubGlobal("fetch", fetch);
  render(<LeadHistory leadId="lead-1" initial={{ attempts: [attempt(4), attempt(3)], next: { at: attempt(3).at, id: attempt(3).id } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Load older attempts" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load older attempts.");
  fireEvent.click(screen.getByRole("button", { name: "Retry loading older attempts" }));
  await screen.findByText("End of call history.");
  expect(fetch.mock.calls.map(c => c[0])).toEqual(Array(2).fill("/api/leads/lead-1/history?beforeAt=2026-10-03T00%3A00%3A00.000Z&beforeId=call%3Ac3"));
  expect(screen.getAllByText("no answer")).toHaveLength(3);
  expect(document.body.innerHTML).not.toContain("provider.example");
});

it("history that failed server-side loads its first page from the same API", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({ attempts: [attempt(1)], next: null })));
  render(<LeadHistory leadId="lead-1" initial={null} />);
  expect(screen.getByText("Call history is unavailable.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading history" }));
  await screen.findByText("End of call history.");
  expect(screen.getByText("no answer")).toBeTruthy();
});

it("in the dialer it makes no request until asked, so dialing traffic is unchanged", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(ok({ activities: [activity] }));
  vi.stubGlobal("fetch", fetch);
  render(<EmailSentMarker leadId="lead-1" loadOnMount={false} />);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show email activity" }));
  await screen.findByText(/marked manually \(not sent by the CRM\)/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("a save still in flight when the lead changes never shows on the new lead, and the new lead gets a new key", async () => {
  let finishPost: (r: Response) => void = () => {};
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.includes("lead-a")) return new Promise<Response>(resolve => { finishPost = resolve; });
    if (init?.method === "POST") return Promise.resolve(ok({ activity: { ...activity, id: "act-b" } }, 201));
    return Promise.resolve(ok({ activities: url.includes("lead-a") ? [activity] : url.includes("lead-b") && fetch.mock.calls.some(c => c[1]?.method === "POST" && String(c[0]).includes("lead-b")) ? [{ ...activity, id: "act-b" }] : [] }));
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(<EmailSentMarker leadId="lead-a" />);
  await screen.findByText(/marked manually/);
  fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
  await waitFor(() => expect(fetch.mock.calls.some(c => c[1]?.method === "POST")).toBe(true));
  view.rerender(<EmailSentMarker leadId="lead-b" />);
  await screen.findByText("No manual email markers yet.");
  finishPost(ok({ activity }, 201));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(screen.queryByText(/marked manually/)).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  const button = screen.getByRole("button", { name: "Mark email sent (manually)" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await screen.findByText("Marked: you emailed this lead outside the CRM.");
  const posts = fetch.mock.calls.filter(c => c[1]?.method === "POST");
  expect(posts.map(c => c[0])).toEqual(["/api/leads/lead-a/activities", "/api/leads/lead-b/activities"]);
  expect(JSON.parse(String(posts[0][1]?.body)).clientKey).not.toBe(JSON.parse(String(posts[1][1]?.body)).clientKey);
});

it("a POST that times out is aborted at 10s and the retry replays the same key", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const fetch = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Promise.resolve(ok({ activities: fetch.mock.calls.filter(c => c[1]?.method === "POST").length > 1 ? [activity] : [] }));
      if (fetch.mock.calls.filter(c => c[1]?.method === "POST").length === 1) return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      return Promise.resolve(ok({ activity }, 200));
    });
    vi.stubGlobal("fetch", fetch);
    render(<EmailSentMarker leadId="lead-1" />);
    await screen.findByText("No manual email markers yet.");
    fireEvent.click(screen.getByRole("button", { name: "Mark email sent (manually)" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await screen.findByRole("alert")).textContent).toContain("Retrying will not add a duplicate");
    fireEvent.click(screen.getByRole("button", { name: "Retry marking email sent" }));
    await screen.findByText("Marked: you emailed this lead outside the CRM.");
    const keys = fetch.mock.calls.filter(c => c[1]?.method === "POST").map(c => JSON.parse(String(c[1]?.body)).clientKey);
    expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
  } finally { vi.useRealTimers(); }
});

it("two clicks in the same tick send one POST", async () => {
  const fetch = vi.fn((_url: string, init?: RequestInit) => Promise.resolve(init?.method === "POST" ? ok({ activity }, 201) : ok({ activities: fetch.mock.calls.some(c => c[1]?.method === "POST") ? [activity] : [] })));
  vi.stubGlobal("fetch", fetch);
  render(<EmailSentMarker leadId="lead-1" />);
  await screen.findByText("No manual email markers yet.");
  const button = screen.getByRole("button", { name: "Mark email sent (manually)" });
  fireEvent.click(button); fireEvent.click(button);
  await screen.findByText("Marked: you emailed this lead outside the CRM.");
  expect(fetch.mock.calls.filter(c => c[1]?.method === "POST")).toHaveLength(1);
});
