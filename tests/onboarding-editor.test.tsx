// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { OnboardingEditor, type OnboardingView } from "@/components/onboarding/onboarding-editor";
import { OnboardingGuide } from "@/components/onboarding/onboarding-guide";
import { EMPTY } from "@/lib/onboarding/model";

const lead = { id: "lead-1", businessName: "Sample Plumbing", contactName: "Alex Owner", phone: "+12155550100", email: "alex@example.test", website: "https://example.test" };
const res = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const view = (version: number, patch = {}): OnboardingView => ({
  record: { ...EMPTY, publicName: "Sample Plumbing", ownerName: "Alex Owner", ...patch, leadId: "lead-1", version, updatedAt: "2026-10-21T15:00:00.000Z" },
  stage: "intake", next: ["time zone"], warnings: [],
});
beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("new record is prefilled from the lead, saves, and shows the stage from the saved record", async () => {
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return res({ ...view(1, body.data), warnings: ["Do not promise a port date or zero downtime. The losing carrier controls timing."] }, 201);
  });
  vi.stubGlobal("fetch", fetch);
  render(<OnboardingEditor lead={lead} initial={null} />);
  expect(screen.getByText(/No onboarding record yet/)).toBeTruthy();
  expect((screen.getByLabelText("Public business name") as HTMLInputElement).value).toBe("Sample Plumbing");
  expect((screen.getByLabelText("Existing business phone") as HTMLInputElement).value).toBe("+12155550100");
  fireEvent.change(screen.getByLabelText("Route plan"), { target: { value: "port_later" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Missed-call text-back" }));
  fireEvent.click(screen.getByRole("button", { name: "Save onboarding" }));
  await screen.findByText("Saved.");
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("/api/leads/lead-1/onboarding");
  expect(init.method).toBe("PUT");
  const sent = JSON.parse(String(init.body));
  expect(sent.expectedVersion).toBeNull();
  expect(sent.data).toMatchObject({ routePlan: "port_later", services: ["mctb"], ownerEmail: "alex@example.test" });
  expect(Object.keys(sent.data)).toEqual(Object.keys(EMPTY));
  expect(screen.getByText("Stage: Intake")).toBeTruthy();
  expect(screen.getByText(/Do not promise a port date/)).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "Pipeline" })).getAllByRole("listitem")).toHaveLength(6);
  expect(sessionStorage.length).toBe(0);
});

it("field errors and failures keep the entries; edits survive a reload in the same tab", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockImplementationOnce(() => res({ error: "Some fields need attention.", fields: { ownerPhone: "Enter a 10-digit US phone number." } }, 400))
    .mockImplementationOnce(() => Promise.reject(new TypeError("offline")))
    .mockImplementationOnce(() => res({ error: "Not saved.", errors: ["Enter the date it went live."] }, 422)));
  const first = render(<OnboardingEditor lead={lead} initial={view(2)} />);
  fireEvent.change(screen.getByLabelText("Owner phone"), { target: { value: "123" } });
  fireEvent.change(screen.getByLabelText("Business hours"), { target: { value: "Mon-Fri 8-5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save onboarding" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a 10-digit US phone number.");
  expect((screen.getByLabelText("Business hours") as HTMLTextAreaElement).value).toBe("Mon-Fri 8-5");
  fireEvent.click(screen.getByRole("button", { name: "Save onboarding" }));
  await screen.findByText(/No response\. Your entries are kept/);
  fireEvent.click(screen.getByRole("button", { name: "Save onboarding" }));
  await screen.findByText("Enter the date it went live.");
  expect((screen.getByLabelText("Owner phone") as HTMLInputElement).value).toBe("123");

  first.unmount();
  render(<OnboardingEditor lead={lead} initial={view(2)} />);
  await screen.findByText("Restored unsaved changes from this tab.");
  expect((screen.getByLabelText("Business hours") as HTMLTextAreaElement).value).toBe("Mon-Fri 8-5");
  fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
  expect((screen.getByLabelText("Business hours") as HTMLTextAreaElement).value).toBe("");
  await waitFor(() => expect(sessionStorage.length).toBe(0));
});

it("conflict keeps my edits and offers to load the latest or save over it with the new version", async () => {
  const fetch = vi.fn()
    .mockImplementationOnce(() => res({ error: "Someone else saved this record first.", current: view(5, { businessHours: "Theirs" }) }, 409))
    .mockImplementationOnce((_u: string, init: RequestInit) => res(view(6, JSON.parse(String(init.body)).data)));
  vi.stubGlobal("fetch", fetch);
  render(<OnboardingEditor lead={lead} initial={view(4)} />);
  fireEvent.change(screen.getByLabelText("Business hours"), { target: { value: "Mine" } });
  fireEvent.click(screen.getByRole("button", { name: "Save onboarding" }));
  await screen.findByText(/Someone else saved this record first/);
  expect((screen.getByLabelText("Business hours") as HTMLTextAreaElement).value).toBe("Mine");
  fireEvent.click(screen.getByRole("button", { name: "Save mine over it" }));
  await screen.findByText("Saved.");
  expect(JSON.parse(String(fetch.mock.calls[1][1].body)).expectedVersion).toBe(5);
  expect(screen.getByText(/version 6/)).toBeTruthy();
});

it("guide is on the same screen with the routing, consent, separation and trial cautions; every section links to it", () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<><OnboardingEditor lead={lead} initial={null} /><OnboardingGuide /></>);
  const guide = screen.getByRole("region", { name: "Setup guide" }).textContent!;
  for (const text of [/Do not guess star codes/, /keep the original caller's number/, /voicemail .* answers before the forward/, /does not detect missed voice calls/,
    /cellular numbers are generally not eligible/, /do not promise a date or zero outage/, /minimum access needed/, /backup exists/, /record of each consent/,
    /inquiry form on its own does not justify texting every missed caller/, /must name the client's own brand and campaign/, /Never use the agency's campaign/,
    /cost the agency money even when the client's trial is free/, /confirmed usable at go-live/, /Nothing in the CRM starts, stops or bills a trial/]) expect(guide).toMatch(text);
  expect(guide).not.toMatch(/\*\d{2}|#\d{2}#/);
  const links = screen.getAllByRole("link", { name: "Guide for this step" }).map(a => a.getAttribute("href"));
  for (const href of links) expect(document.querySelector(href!)).not.toBeNull();
  expect(screen.getByRole("link", { name: "Open setup guide" }).getAttribute("href")).toBe("#guide");
  for (const input of screen.getAllByRole("checkbox")) expect(input.closest("label")!.className).toMatch(/min-h-11/);
  expect(document.querySelector("input[type=password], input[type=file]")).toBeNull();
});
