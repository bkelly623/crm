// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { BrowserDialer, type DialerDependencies } from "@/components/dialer/browser-dialer";
import { BrowserCallControls } from "@/components/dialer/browser-call-controls";

class Context {
  static latest: Context;
  state = "running"; destination = {}; resumes = 0;
  listeners = new Set<() => void>();
  constructor() { Context.latest = this; }
  addEventListener(_type: string, fn: () => void) { this.listeners.add(fn); }
  removeEventListener(_type: string, fn: () => void) { this.listeners.delete(fn); }
  emit(state: string) { this.state = state; this.listeners.forEach(fn => fn()); }
  resume() { this.resumes++; this.emit("running"); return Promise.resolve(); }
  close() { this.emit("closed"); return Promise.resolve(); }
  createOscillator() { return { frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
  createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
}
let dialer: BrowserDialer;
afterEach(() => { dialer?.dispose(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
async function ringing() {
  vi.useFakeTimers(); vi.stubGlobal("AudioContext", Context);
  dialer = new BrowserDialer({
    fetch: async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST" ? new Promise<Response>(() => undefined) : Response.json({ intent: null, token: "fixture" }),
    microphone: async () => undefined,
    createDevice: async () => ({ on() {}, connect: vi.fn(), updateToken() {}, destroy() {} }),
    schedule: (fn, ms) => setTimeout(fn, ms), cancel: clearTimeout,
  } as DialerDependencies);
  await dialer.recover(); dialer.unlockAudio(); await dialer.prepare();
  // Hold issuance so the production start owns a real ringing context, without external calls.
  void dialer.start("fixture", "PN" + "1".repeat(32));
  return Context.latest;
}
it("resumes an already-unlocked tone automatically after audio-focus suspension", async () => {
  const context = await ringing();
  context.emit("suspended");
  await vi.advanceTimersByTimeAsync(500);
  expect(context.state).toBe("running");
  expect(dialer.snapshot.localToneBlocked).toBe(false);
});
it("foreground recovery resumes the existing ringback context without another button", async () => {
  const context = await ringing(); context.state = "suspended";
  dialer.pageVisible(); await Promise.resolve();
  expect(context.state).toBe("running");
});
it("a genuinely blocked tone has no extra enable-tone button", () => {
  dialer = new BrowserDialer({} as DialerDependencies);
  render(<BrowserCallControls voice={{ ...dialer.snapshot, localToneBlocked: true }} controller={{ current: dialer }} disabled={false} />);
  expect(screen.queryByRole("button", { name: /enable calling tone/i })).toBeNull();
  expect(screen.getByRole("alert").textContent).not.toMatch(/tap enable/i);
});
