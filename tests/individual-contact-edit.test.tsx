// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IndividualLeadWorkspace } from "@/components/dialer/individual-lead-workspace";
vi.mock("@/components/leads/lead-organizers", () => ({ LeadOrganizers: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const initial = { id: "lead-1", businessName: "Fixture", contactName: null, phone: "+12025550123", email: null, website: null, revenue: null, location: null, industry: null, sicCode: null, market: null, type: null, sdrStatus: "no_contact", segment: "active", callNotes: "Keep original notes", notes: "import provenance", tasks: [] };
it("edits contact and notes, confirms persisted values and creates/completes a follow-up without calling", async () => {
  let stored = { ...initial };
  const task = { id: "task-1", userId: "user-1", note: "Send preview", dueAt: "2027-01-01T15:00:00Z", status: "open" };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/leads/lead-1") {
      if (init?.method === "PATCH") stored = { ...stored, ...JSON.parse(String(init.body)) };
      return Response.json({ lead: stored });
    }
    if (url === "/api/tasks") return Response.json(init?.method === "PATCH" ? { updated: 1 } : { task });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  const saved = vi.fn();
  render(<IndividualLeadWorkspace leadId="lead-1" currentUserId="user-1" onSaved={saved} />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "steve@example.com" } });
  fireEvent.change(screen.getByLabelText("Contact name"), { target: { value: "Steve" } });
  fireEvent.change(screen.getByLabelText("Call notes"), { target: { value: "Keep original notes\nSend site" } });
  fireEvent.click(screen.getByRole("button", { name: "Save lead" }));
  await screen.findByText("Lead saved.");
  expect(stored.email).toBe("steve@example.com"); expect(stored.contactName).toBe("Steve");
  expect(stored.notes).toBe("import provenance"); expect(saved).toHaveBeenCalledOnce();
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ contactName: "Steve", email: "steve@example.com", callNotes: "Keep original notes\nSend site" });
  fireEvent.change(screen.getByLabelText("Follow-up note"), { target: { value: "Send preview" } });
  fireEvent.change(screen.getByLabelText("Due date and time"), { target: { value: "2027-01-01T15:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Add follow-up" }));
  await screen.findByText("Follow-up created.");
  fireEvent.click(screen.getByRole("button", { name: "Complete Send preview" }));
  await screen.findByText("Follow-up completed.");
  expect(fetcher.mock.calls.every(([url]) => !url.includes("dialer"))).toBe(true);
});
it("retains edits and reports failure when readback does not confirm the save", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ lead: initial })));
  const saved = vi.fn();
  render(<IndividualLeadWorkspace leadId="lead-1" currentUserId="user-1" onSaved={saved} />);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "new@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Save lead" }));
  await screen.findByRole("alert");
  expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("new@example.com");
  expect(saved).not.toHaveBeenCalled();
});
it("does not expose editing on an inaccessible or mismatched lead", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ lead: { ...initial, id: "wrong" } })));
  render(<IndividualLeadWorkspace leadId="lead-1" currentUserId="user-1" onSaved={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(screen.queryByLabelText("Email")).toBeNull();
});
