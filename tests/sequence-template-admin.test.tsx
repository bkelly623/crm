// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TemplateAdmin } from "@/components/sequences/template-admin";
import { DEFAULT_STEPS, PROMOTION_STEPS, TRIAL_TERMS } from "@/lib/sequences/templates";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const v1 = { id: "11111111-1111-4111-8111-111111111111", version: 1, steps: DEFAULT_STEPS };
const ok = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

it("shows all three emails with terms, default phone and signature; demo line only when set; loading approved copy requires an explicit publish", async () => {
  const fetch = vi.fn((url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "/api/sequences/versions") return ok({ version: { id: "22222222-2222-4222-8222-222222222222", version: 2, steps: body.steps } }, 201);
    if (url === "/api/sequences/sender-profile") return ok({ profile: { signaturePhone: "(610) 300-3001", phoneIsDefault: true, demoPhone: body.demoPhone ? "(717) 555-0142" : null, postalAddress: body.postalAddress || null, releasedAt: null } });
    if (url === "/api/sequences/test-send") return ok({ status: "sent", recipient: "brendan@get247roi.com", providerMessageId: "1709887058769100001" });
    throw new Error(url);
  });
  vi.stubGlobal("fetch", fetch);
  render(<TemplateAdmin version={v1} profile={{ signaturePhone: "(610) 300-3001", phoneIsDefault: true, demoPhone: null, postalAddress: null, releasedAt: null }} senderEmail="brendan@get247roi.com" connected folderAccess={false} review={[]} />);
  expect(screen.getByRole("alert").textContent).toMatch(/cannot be released yet: add the postal address\. Zoho Mail has not granted mailbox folder access.*Test emails to yourself still work/);
  expect(screen.getByText(TRIAL_TERMS)).toBeTruthy();
  expect(screen.getAllByRole("article")).toHaveLength(3);

  fireEvent.click(screen.getByRole("button", { name: "Load approved promotion copy" }));
  expect(screen.getByText(/unpublished changes/)).toBeTruthy();
  const subjects = [];
  for (const i of [1, 2, 3]) {
    const preview = within(screen.getByLabelText(`Email ${i} preview`));
    expect(preview.queryByRole("alert")).toBeNull();
    const text = screen.getByLabelText(`Email ${i} preview`).textContent!;
    for (const part of ["Brendan", "247ROI", "(610) 300-3001", "https://www.get247roi.com", "brendan@get247roi.com", "[Postal address not set", "Alex"]) expect(text).toContain(part);
    expect(text).not.toMatch(/AI voice demo|\{\{|no commitment|no card|no automatic billing/i);
    subjects.push(preview.getByText(/.+/, { selector: "p.font-medium" }).textContent);
  }
  expect(screen.getByLabelText("Email 1 preview").textContent).toContain(TRIAL_TERMS);
  expect(subjects).toEqual(PROMOTION_STEPS.map(s => s.subject.replace("{{business_name}}", "Sample Plumbing Co")));
  for (const b of screen.getAllByRole("button", { name: /Send test to myself/ })) expect((b as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(screen.getByLabelText(/AI voice demo phone/), { target: { value: "717-555-0142" } });
  fireEvent.change(screen.getByLabelText(/Postal address/), { target: { value: "123 Main St, Lancaster, PA 17601" } });
  fireEvent.click(screen.getByRole("button", { name: "Save sender details" }));
  await screen.findByText("Sender details saved.");
  expect(JSON.parse(String(fetch.mock.calls.find(c => c[0] === "/api/sequences/sender-profile")![1].body))).toEqual({ action: "save", signaturePhone: "", demoPhone: "717-555-0142", postalAddress: "123 Main St, Lancaster, PA 17601" });
  expect(screen.getByLabelText("Email 1 preview").textContent).toContain("Call (717) 555-0142 to try our AI voice demo.");
  expect(screen.getByLabelText("Email 3 preview").textContent).toContain("You can also call (717) 555-0142 to try our AI voice demo.");
  expect(screen.getByLabelText("Email 2 preview").textContent).not.toContain("demo");
  expect(screen.getByLabelText("Email 1 preview").textContent).toContain("123 Main St");

  fireEvent.click(screen.getByRole("button", { name: "Publish as new version" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm publish version 2" }));
  await screen.findByText(/Published version 2\. Existing enrollments keep/);
  expect(JSON.parse(String(fetch.mock.calls.find(c => c[0] === "/api/sequences/versions")![1].body))).toEqual({ steps: PROMOTION_STEPS });

  fireEvent.click(screen.getAllByRole("button", { name: "Send test to myself (brendan@get247roi.com)" })[0]);
  await screen.findByText(/Test email 1 accepted by Zoho for brendan@get247roi.com/);
  const testBody = JSON.parse(String(fetch.mock.calls.find(c => c[0] === "/api/sequences/test-send")![1].body));
  expect(Object.keys(testBody).sort()).toEqual(["clientKey", "step"]);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
});

it("test buttons are disabled without a verified connection; release needs confirmation", () => {
  vi.stubGlobal("fetch", vi.fn());
  render(<TemplateAdmin version={v1} profile={{ signaturePhone: "(610) 300-3001", phoneIsDefault: true, demoPhone: null, postalAddress: "123 Main St, Lancaster, PA 17601", releasedAt: null }} senderEmail="brendan@get247roi.com" connected={false} folderAccess review={[]} />);
  expect(screen.queryByRole("alert")).toBeNull();
  for (const b of screen.getAllByRole("button", { name: /Send test to myself/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Release delivery" }));
  expect(screen.getByRole("button", { name: "Confirm release" })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});
