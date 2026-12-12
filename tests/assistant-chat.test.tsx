// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { AssistantChat } from "@/components/assistant/assistant-chat";
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/call/lead-1" }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("shows an explicit approval without authorizing automatically", async () => {
 const fetcher=vi.fn<typeof fetch>(async (_url,init)=>Response.json(init?.method==='POST'?{ok:true}:{connected:true,messages:[],pending:{id:"srq-1",method:"approval",command:"bounded command",reason:"Permission required"}}));
 vi.stubGlobal("fetch",fetcher);render(<AssistantChat />);fireEvent.click(screen.getByRole("button",{name:"Chat with Hermes"}));
 await screen.findByText("bounded command");expect(fetcher.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(0);
 fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
 await waitFor(()=>expect(fetcher.mock.calls.some(([u,i])=>String(u)==='/api/assistant/respond'&&JSON.parse(String(i?.body)).choice==='once')).toBe(true));
});
it("opens, sends and reads the assistant without remounting or controlling the active call", async () => {
  const mount = vi.fn(), teardown = vi.fn(), getUserMedia = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  function CallFixture() { useEffect(() => { mount(); return teardown; }, []); return <div>Active call fixture</div>; }
  const messages: { id: string; role: string; text: string; status: string }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === "POST") { const body = JSON.parse(String(init.body)); messages.push({ id: body.requestId, role: "user", text: body.text, status: "queued" }); messages.push({ id: "reply-1", role: "assistant", text: "Ask for permission to copy the greeting.", status: "complete" }); }
    return Response.json({ messages, connected: true });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<><CallFixture /><AssistantChat /></>);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Hermes" }));
  await screen.findByText("Connected to Hermes");
  fireEvent.change(screen.getByLabelText("Message Hermes"), { target: { value: "We're onboarding Electric City" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Ask for permission to copy the greeting.");
  fireEvent.click(screen.getByRole("button", { name: "Minimize chat" }));
  expect(mount).toHaveBeenCalledOnce(); expect(teardown).not.toHaveBeenCalled(); expect(getUserMedia).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.every(([url]) => String(url) === "/api/assistant/messages")).toBe(true);
  expect(JSON.parse(String(fetcher.mock.calls.find(([,init]) => init?.method === "POST")?.[1]?.body))).toMatchObject({ text: "We're onboarding Electric City", page: "/dashboard/call/lead-1" });
  fireEvent.click(screen.getByRole("button", { name: "Chat with Hermes" }));
  await waitFor(() => expect(screen.getByText("Ask for permission to copy the greeting.")).toBeTruthy());
});
