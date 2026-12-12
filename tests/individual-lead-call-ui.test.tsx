// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderReviewDialer } from "./support/render-review-dialer";
import { DialerPanel } from "@/components/dialer/dialer-panel";
import { SingleLeadCall } from "@/components/dialer/single-lead-call";

const lead = { id: "lead-owned", businessName: "Owned fixture", contactName: null, phone: "+12025550109", sdrStatus: "no_contact", industry: null, location: null, website: null };
afterEach(cleanup);

it("opens the selected lead without a list and does not dial on load or refresh", async () => {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/dialer/leads/lead-owned") return Response.json({ lead, reason: null, message: null });
    if (String(url) === "/api/dialer/intents" && init?.method === "POST") return Response.json({ id: "should-not-issue" });
    return Response.json({ numbers: [], nextPage: null, hasMore: false, truncated: false });
  });
  vi.stubGlobal("fetch", fetcher);
  const view = await renderReviewDialer(<SingleLeadCall leadId="lead-owned" />);
  await screen.findByText("Owned fixture");
  expect(screen.getByText(/does not place a call/)).toBeTruthy();
  expect(fetcher.mock.calls.some(([url, init]) => String(url).includes("/api/dialer/intents") && init?.method === "POST")).toBe(false);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("next-lead"))).toBe(false);
  view.rerender(<SingleLeadCall leadId="lead-owned" />);
  await screen.findByText("Owned fixture");
  expect(fetcher.mock.calls.filter(([url, init]) => String(url).includes("/api/dialer/intents") && init?.method === "POST")).toHaveLength(0);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("next-lead"))).toBe(false);
  expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();
  expect((screen.getByRole("button", { name: "Call Owned fixture" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText("No caller number selected.")).toBeTruthy();
});

it("ignores a stale response for a different lead", async () => {
  let release: (value: Response) => void = () => {};
  const fetcher = vi.fn((url: string) => {
    if (String(url).endsWith("/lead-first")) return new Promise<Response>(resolve => { release = resolve; });
    if (String(url).endsWith("/lead-second")) return Promise.resolve(Response.json({ lead: { ...lead, id: "lead-second", businessName: "Second fixture" }, reason: null, message: null }));
    return Promise.resolve(Response.json({ numbers: [] }));
  });
  vi.stubGlobal("fetch", fetcher);
  const view = await renderReviewDialer(<SingleLeadCall leadId="lead-first" />);
  view.rerender(<SingleLeadCall leadId="lead-second" />);
  await screen.findByText("Second fixture");
  release(Response.json({ lead: { ...lead, id: "lead-first", businessName: "Stale fixture" }, reason: null, message: null }));
  await waitFor(() => expect(screen.queryByText("Stale fixture")).toBeNull());
  expect(screen.getByText("Second fixture")).toBeTruthy();
});

it("shows an ineligible reason and does not enable Call", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).includes("/api/dialer/leads/")
    ? Response.json({ lead, reason: "dnc", message: "This lead is marked DNC. It cannot be called." })
    : Response.json({ numbers: [] })));
  await renderReviewDialer(<SingleLeadCall leadId="lead-owned" />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toMatch(/DNC/);
  expect((screen.getByRole("button", { name: "Call Owned fixture" }) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps list loading available when no individual lead is selected", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).includes("next-lead")
    ? Response.json({ lead: { ...lead, businessName: "Queue fixture" } })
    : Response.json({ numbers: [], items: [], nextCursor: null })));
  await renderReviewDialer(<DialerPanel smartViews={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Load Lead" }));
  await screen.findByText("Queue fixture");
  expect(screen.queryByText(/This is one lead/)).toBeNull();
});
