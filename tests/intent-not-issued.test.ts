import { afterEach, expect, it, vi } from "vitest";
import { BrowserDialer, type VoiceDevice } from "@/components/dialer/browser-dialer";
import { SequentialSession } from "@/components/dialer/sequential-session";

const reply = (data: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => data } as Response);
const held = { id: "11111111-1111-4111-8111-111111111111", leadId: "lead-1", state: "ringing", expiresAt: "2026-10-13T00:01:00.000Z", parentStatus: "in-progress", childStatus: "ringing", finishedAt: null, locked: true, canStartNewIntent: false, recording: "do-not-record" };
const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); });

function harness(post: unknown, status = 409) {
  const posts: string[] = [];
  const connect = vi.fn();
  const device = { on: vi.fn(), connect, updateToken: vi.fn(), destroy: vi.fn() } as unknown as VoiceDevice;
  const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (init?.method === "POST" && String(url) === "/api/dialer/intents") { posts.push(String(url)); return reply(post, status); }
    if (String(url).includes("token")) return reply({ token: "synthetic-token" });
    return reply({ intent: null });
  });
  const dialer = new BrowserDialer({ fetch: fetcher as typeof fetch, microphone: async () => undefined, createDevice: async () => device, schedule: () => 1 as unknown as ReturnType<typeof setTimeout>, cancel: () => undefined });
  const next = vi.fn(async () => "lead-1");
  const session = new SequentialSession(dialer, { selection: () => ({ listId: "list-1", callerIdSid: "6100000000000000001", passId: "11111111-1111-4111-8111-111111111111", passVersion: 1 }), next });
  cleanups.push(() => { session.dispose(); dialer.dispose(); });
  return { dialer, session, posts, connect, next };
}

it("unlocks a definite rejection and does not redial when the snapshot is empty", async () => {
  const { dialer, session, posts, connect, next } = harness({ issued: false, reason: "forbidden" });
  await dialer.recover();
  await session.start();
  expect(dialer.snapshot.locked).toBe(false);
  expect(dialer.snapshot.error).toBe("This lead cannot be called.");
  expect(session.snapshot.active).toBe(false);
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(next).toHaveBeenCalledTimes(1);
  expect(connect).not.toHaveBeenCalled();
  await dialer.check();
  expect(dialer.snapshot.locked).toBe(false);
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(connect).not.toHaveBeenCalled();
});

it("keeps a generic 409 held after an empty snapshot", async () => {
  const { dialer, session, posts, connect } = harness({ error: "Call reservation unavailable" });
  await dialer.recover();
  await session.start();
  expect(dialer.snapshot.locked).toBe(true);
  expect(dialer.snapshot.error).toMatch(/Call state uncertain/);
  await dialer.check();
  expect(dialer.snapshot.locked).toBe(true);
  expect(dialer.snapshot.error).toMatch(/Call state uncertain/);
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(connect).not.toHaveBeenCalled();
  expect(session.snapshot.active).toBe(false);
});

it("keeps an unknown 503 held after an empty snapshot", async () => {
  const { dialer, posts, connect } = harness({ error: "Call reservation unavailable" }, 503);
  await dialer.recover();
  await dialer.prepare();
  await dialer.start("lead-1", "6100000000000000001");
  expect(dialer.snapshot.locked).toBe(true);
  await dialer.check();
  expect(dialer.snapshot.locked).toBe(true);
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(connect).not.toHaveBeenCalled();
});

it("applies the existing lease when the server says reserved", async () => {
  const { dialer, session, posts, connect, next } = harness({ issued: false, reason: "reserved", intent: held });
  await dialer.recover();
  await session.start();
  expect(dialer.snapshot.locked).toBe(true);
  expect(dialer.snapshot.phase).toBe("ringing");
  expect(dialer.snapshot.error).toBe("");
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(next).toHaveBeenCalledTimes(1);
  expect(connect).not.toHaveBeenCalled();
  expect(session.snapshot.active).toBe(true);
});

it("does not issue a second intent from a double click", async () => {
  let release: (value: Response) => void = () => undefined;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const posts: string[] = [];
  const connect = vi.fn();
  const dialer = new BrowserDialer({
    fetch: async (url, init) => {
      if (init?.method === "POST") { posts.push(String(url)); return pending; }
      if (String(url).includes("token")) return reply({ token: "synthetic-token" });
      return reply({ intent: null });
    },
    microphone: async () => undefined,
    createDevice: async () => ({ on: vi.fn(), connect, updateToken: vi.fn(), destroy: vi.fn() }) as unknown as VoiceDevice,
    schedule: () => 1 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => undefined,
  });
  cleanups.push(() => dialer.dispose());
  await dialer.recover();
  await dialer.prepare();
  const first = dialer.start("lead-1", "6100000000000000001");
  const second = dialer.start("lead-1", "6100000000000000001");
  release({ ok: false, status: 409, json: async () => ({ issued: false, reason: "forbidden" }) } as Response);
  await Promise.all([first, second]);
  expect(posts).toEqual(["/api/dialer/intents"]);
  expect(connect).not.toHaveBeenCalled();
  expect(dialer.snapshot.locked).toBe(false);
});
