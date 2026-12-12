import { expect, it, vi } from "vitest";
import { CallWakeLock, holdsScreen, type WakeLockSentinelLike } from "@/components/dialer/call-wake-lock";
import { BrowserDialer } from "@/components/dialer/browser-dialer";

function sentinel() {
  const listeners: Array<() => void> = [];
  const value: WakeLockSentinelLike & { fire: () => void; release: ReturnType<typeof vi.fn> } = {
    release: vi.fn(async () => undefined),
    addEventListener: (_type, listener) => { listeners.push(listener); },
    fire: () => listeners.forEach(listener => listener()),
  };
  return value;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function harness() {
  let visible = true;
  const requests: Array<ReturnType<typeof deferred<WakeLockSentinelLike>>> = [];
  const request = vi.fn(() => { const next = deferred<WakeLockSentinelLike>(); requests.push(next); return next.promise; });
  const lock = new CallWakeLock(() => ({ request }), () => visible);
  return { lock, request, requests, setVisible: (value: boolean) => { visible = value; } };
}

it("acquires once while a call is active and releases when the call ends", async () => {
  const h = harness(); const s = sentinel();
  h.lock.update(true); h.lock.update(true);
  expect(h.request).toHaveBeenCalledTimes(1);
  expect(h.request).toHaveBeenCalledWith("screen");
  h.requests[0].resolve(s); await flush();
  expect(h.lock.status).toBe("held");
  h.lock.update(true);
  expect(h.request).toHaveBeenCalledTimes(1);
  h.lock.update(false);
  expect(s.release).toHaveBeenCalledOnce();
  expect(h.lock.status).toBe("idle");
});

it("a denied request is contained, not retried in a loop, and retried once after returning visible", async () => {
  const h = harness();
  h.lock.update(true);
  h.requests[0].reject(new DOMException("denied", "NotAllowedError")); await flush();
  expect(h.lock.status).toBe("refused");
  h.lock.update(true); h.lock.update(true);
  expect(h.request).toHaveBeenCalledTimes(1);
  h.lock.visibleAgain(true);
  expect(h.request).toHaveBeenCalledTimes(2);
});

it("a synchronous throw and an unsupported browser never throw into the call", () => {
  const throwing = new CallWakeLock(() => ({ request: () => { throw new TypeError("bad"); } }), () => true);
  expect(() => throwing.update(true)).not.toThrow();
  const unsupported = new CallWakeLock(() => undefined, () => true);
  expect(() => unsupported.update(true)).not.toThrow();
  expect(unsupported.status).toBe("unsupported");
});

it("a late grant after the call ended, the page hid, or disposal is released immediately", async () => {
  for (const cancel of ["ended", "hidden", "disposed"] as const) {
    const h = harness(); const s = sentinel();
    h.lock.update(true);
    if (cancel === "ended") h.lock.update(false);
    if (cancel === "hidden") { h.setVisible(false); h.lock.update(true); }
    if (cancel === "disposed") h.lock.dispose();
    h.requests[0].resolve(s); await flush();
    expect(s.release).toHaveBeenCalledOnce();
    expect(h.lock.status).not.toBe("held");
  }
});

it("a stale grant cannot replace a newer one after end and restart", async () => {
  const h = harness(); const old = sentinel(); const current = sentinel();
  h.lock.update(true); h.lock.update(false); h.lock.update(true);
  expect(h.request).toHaveBeenCalledTimes(2);
  h.requests[1].resolve(current); await flush();
  h.requests[0].resolve(old); await flush();
  expect(old.release).toHaveBeenCalledOnce();
  expect(current.release).not.toHaveBeenCalled();
  expect(h.lock.status).toBe("held");
});

it("reacquires after the browser drops the lock while hidden", async () => {
  const h = harness(); const first = sentinel(); const second = sentinel();
  h.lock.update(true); h.requests[0].resolve(first); await flush();
  h.setVisible(false); first.fire(); h.lock.update(true);
  expect(h.request).toHaveBeenCalledTimes(1);
  h.setVisible(true); h.lock.visibleAgain(true);
  expect(h.request).toHaveBeenCalledTimes(2);
  h.requests[1].resolve(second); await flush();
  expect(h.lock.status).toBe("held");
  h.lock.dispose();
  expect(second.release).toHaveBeenCalledOnce();
});

it("holds the screen only for an actual call, not idle, prepared or settled wrap-up", () => {
  const base = new BrowserDialer({} as never).snapshot;
  expect(holdsScreen({ ...base, locked: false, phase: "ready" })).toBe(false);
  expect(holdsScreen({ ...base, locked: true, phase: "recovering" })).toBe(false);
  expect(holdsScreen({ ...base, locked: true, phase: "wrapup", hasCall: false })).toBe(false);
  expect(holdsScreen({ ...base, locked: true, phase: "dialing" })).toBe(true);
  expect(holdsScreen({ ...base, locked: true, phase: "connected", hasCall: true })).toBe(true);
  expect(holdsScreen({ ...base, locked: true, phase: "connected", hasCall: false })).toBe(false);
  expect(holdsScreen({ ...base, locked: true, phase: "reconciling", hasCall: true })).toBe(true);
});
