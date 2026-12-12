// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LeadHistory } from "@/components/leads/lead-history";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const row = (n: number, extra: object = {}) => ({ id: `call:c${n}`, at: `2026-10-0${n}T00:00:00.000Z`, outcome: "completed", recording: "none" as const, ...extra });

it("renders answered/not answered/unknown with connected time beside the date, and zero is not unknown", () => {
  render(<LeadHistory leadId="l" initial={{ attempts: [
    row(5, { answer: "answered", talkSeconds: 125 }),
    row(4, { answer: "answered", talkSeconds: 0 }),
    row(3, { answer: "not-answered", talkSeconds: null }),
    row(2),
  ], next: null }} />);
  expect(screen.getByText("Answered · Connected 2m 05s")).toBeTruthy();
  expect(screen.getByText("Answered · Connected 0s")).toBeTruthy();
  expect(screen.getByText("Not answered")).toBeTruthy();
  expect(screen.getByText("Answer status unknown")).toBeTruthy();
  expect(document.body.textContent).toContain("can include voicemail");
});

it("paginated readPage keeps the fields and treats malformed values as unknown", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ok({ next: null, attempts: [
    { ...row(2), answer: "answered", talkSeconds: 61, recordingUrl: "https://provider.example/x" },
    { ...row(1), answer: "human-conversation", talkSeconds: "99" },
  ] })));
  render(<LeadHistory leadId="l" initial={{ attempts: [row(4, { answer: "not-answered", talkSeconds: null })], next: { at: row(4).at, id: row(4).id } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Load older attempts" }));
  await screen.findByText("End of call history.");
  expect(screen.getByText("Answered · Connected 1m 01s")).toBeTruthy();
  expect(screen.getAllByText("Answer status unknown")).toHaveLength(1);
  expect(screen.getByText("Not answered")).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("provider.example");
});
