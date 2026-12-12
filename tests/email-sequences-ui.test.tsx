// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EnrollInEmail } from "@/components/sequences/enrollment-controls";
import { SequencesList } from "@/components/sequences/sequences-list";
import { LeadsBoard } from "@/components/leads/leads-board";
import type { EnrollmentView } from "@/lib/sequences/view";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const view: EnrollmentView = { id: "33333333-3333-4333-8333-333333333333", leadId: "lead-1", businessName: "Acme", contactName: "Dana", email: "dana@acme.example", state: "active", stopReason: null, version: 1, currentStep: 1, totalSteps: 3, stepsSent: 0, lastSentAt: null, delivery: "pending_setup", nextDueAt: null };

it("enrolls from the card and shows the persisted pending-setup state, never a sent or due claim", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(ok({ enrollment: view, senderConfigured: false }, 201));
  vi.stubGlobal("fetch", fetch);
  render(<EnrollInEmail leadId="lead-1" businessName="Acme" initial={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Enroll in email" }));
  await screen.findByText(/Delivery pending setup: email delivery has not been released, so nothing has been sent/);
  expect(screen.getByText(/Email sequence: Active · Step 1 of 3 · v1/)).toBeTruthy();
  expect(screen.getByText("Last sent: nothing sent yet")).toBeTruthy();
  expect(screen.queryByText(/Next due/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/interested|demo|booked/i);
  expect(fetch.mock.calls[0][0]).toBe("/api/sequences/enrollments");
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ leadId: "lead-1", clientKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});

it("a lost response is retried with the same key; a server refusal shows its reason and starts fresh", async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(ok({ error: "Save a valid email on this lead first." }, 422))
    .mockResolvedValueOnce(ok({ enrollment: view }, 201));
  vi.stubGlobal("fetch", fetch);
  render(<EnrollInEmail leadId="lead-1" businessName="Acme" initial={null} />);
  fireEvent.click(screen.getByRole("button", { name: "Enroll in email" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Retrying will not enroll twice");
  fireEvent.click(screen.getByRole("button", { name: "Retry enroll in email" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Save a valid email on this lead first.");
  fireEvent.click(screen.getByRole("button", { name: "Enroll in email" }));
  await screen.findByText(/Step 1 of 3/);
  const keys = fetch.mock.calls.map(c => JSON.parse(c[1].body).clientKey);
  expect(keys[0]).toBe(keys[1]); expect(keys[2]).not.toBe(keys[1]);
});

it("pause and remove apply only the server's persisted row", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(ok({ enrollment: { ...view, state: "paused", delivery: "not_scheduled" } }))
    .mockResolvedValueOnce(ok({ error: "Email sequences are not set up yet." }, 503))
    .mockResolvedValueOnce(ok({ enrollment: { ...view, state: "removed", delivery: "not_scheduled" } }));
  vi.stubGlobal("fetch", fetch);
  render(<EnrollInEmail leadId="lead-1" businessName="Acme" initial={view} />);
  fireEvent.click(screen.getByRole("button", { name: "Pause sequence" }));
  await screen.findByText(/Email sequence: Paused/);
  fireEvent.click(screen.getByRole("button", { name: "Remove from sequence" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Email sequences are not set up yet.");
  expect(screen.getByText(/Email sequence: Paused/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
  await screen.findByRole("button", { name: "Enroll in email" });
  expect(fetch.mock.calls.map(c => [c[0], c[1].method, JSON.parse(c[1].body)])).toEqual([
    [`/api/sequences/enrollments/${view.id}`, "PATCH", { action: "pause" }],
    [`/api/sequences/enrollments/${view.id}`, "PATCH", { action: "remove" }],
    [`/api/sequences/enrollments/${view.id}`, "PATCH", { action: "remove" }],
  ]);
});

it("lead cards show enrollment after a reload from one status read per page", async () => {
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith("/api/leads?")) return ok({ leads: [{ id: "lead-1", businessName: "Acme", contactName: "Dana", phone: null, sdrStatus: "callback", source: "csv", attempts: [], historyStatus: "ready" }, { id: "lead-2", businessName: "Beta", contactName: null, phone: null, sdrStatus: "no_contact", source: "csv", attempts: [], historyStatus: "ready" }], nextCursor: null });
    if (url.startsWith("/api/sequences/enrollments?")) return ok({ enrollments: [view], senderConfigured: false });
    return ok({ items: [], nextCursor: null });
  });
  vi.stubGlobal("fetch", fetch);
  render(<AppRouterContext.Provider value={router}><LeadsBoard initial={{ segment: "active" } as never} /></AppRouterContext.Provider>);
  await screen.findByText(/Email sequence: Active · Step 1 of 3/);
  expect(screen.getAllByRole("button", { name: "Enroll in email" })).toHaveLength(1);
  const statusCalls = fetch.mock.calls.filter(c => String(c[0]).startsWith("/api/sequences/"));
  expect(statusCalls.map(c => c[0])).toEqual(["/api/sequences/enrollments?leadIds=lead-1%2Clead-2"]);
});

it("Sequences list: mobile cards with business, contact, email, status, step and last send; next due only when scheduled", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({ senderConfigured: false, enrollments: [view, { ...view, id: "44444444-4444-4444-8444-444444444444", leadId: "lead-2", businessName: "Beta", state: "stopped", stopReason: "bounce", delivery: "not_scheduled" }] }))
    .mockRejectedValueOnce(new Error("offline")));
  render(<SequencesList />);
  await screen.findByText("Acme");
  expect(screen.getByRole("note").textContent).toContain("no email is sent until delivery is set up");
  expect(screen.getAllByText(/Dana · dana@acme.example/)).toHaveLength(2);
  expect(screen.getByText(/Email sequence: Stopped \(bounced\)/)).toBeTruthy();
  expect(screen.queryByText(/Next due/)).toBeNull();
  cleanup();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(ok({ senderConfigured: true, enrollments: [{ ...view, delivery: "scheduled", nextDueAt: "2026-10-21T15:00:00.000Z", lastSentAt: "2026-10-16T15:00:00.000Z", currentStep: 2, stepsSent: 1 }] })));
  render(<SequencesList />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText(/Next due/);
  expect(screen.queryByRole("note")).toBeNull();
  await waitFor(() => expect(screen.getByText(/Step 2 of 3/)).toBeTruthy());
});
