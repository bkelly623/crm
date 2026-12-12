import type { BrowserDialer } from "./browser-dialer";

export interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener?(type: "release", listener: () => void): void;
}
export interface WakeLockApi { request(type: "screen"): Promise<WakeLockSentinelLike> }
export type WakeLockStatus = "unsupported" | "idle" | "requesting" | "held" | "refused";

// A screen wake lock only keeps a visible page from dimming or locking. The
// browser drops it whenever the page is hidden; it never keeps a background tab alive.
// Only a local call leg or an issuance in flight counts; a recovered or
// cached connected phase without local audio does not.
export function holdsScreen(voice: BrowserDialer["snapshot"]) {
  return voice.hasCall || (voice.locked && voice.phase === "dialing");
}

function quietRelease(sentinel: WakeLockSentinelLike) {
  try { void Promise.resolve(sentinel.release()).catch(() => undefined); } catch { /* already released */ }
}

export class CallWakeLock {
  status: WakeLockStatus = "idle";
  private sentinel?: WakeLockSentinelLike;
  private ticket = 0;
  private pending = false;
  // A refusal is not retried until the call ends or the page becomes visible again.
  private refused = false;
  private wanted = false;
  private dead = false;
  constructor(private api: () => WakeLockApi | undefined, private visible: () => boolean) {}
  update(active: boolean) {
    if (this.dead) return;
    if (!active) this.refused = false;
    this.wanted = active;
    if (!active || !this.visible()) { this.drop(); return; }
    if (this.sentinel || this.pending || this.refused) return;
    const api = this.api();
    if (!api || typeof api.request !== "function") { this.status = "unsupported"; return; }
    const ticket = ++this.ticket;
    this.pending = true; this.status = "requesting";
    let request: Promise<WakeLockSentinelLike>;
    try { request = Promise.resolve(api.request("screen")); } catch (error) { request = Promise.reject(error); }
    request.then(sentinel => {
      if (ticket !== this.ticket || this.dead || !this.wanted || !this.visible()) { quietRelease(sentinel); return; }
      this.pending = false;
      this.sentinel = sentinel; this.status = "held";
      sentinel.addEventListener?.("release", () => {
        if (this.sentinel !== sentinel) return;
        this.sentinel = undefined;
        if (!this.dead) this.status = "idle";
      });
    }, () => {
      if (ticket !== this.ticket || this.dead) return;
      this.pending = false; this.refused = true; this.status = "refused";
    });
  }
  // Called when the page returns to the foreground so one fresh request may follow.
  visibleAgain(active: boolean) {
    if (this.dead) return;
    this.refused = false;
    this.update(active);
  }
  private drop() {
    ++this.ticket;
    this.pending = false;
    const sentinel = this.sentinel;
    this.sentinel = undefined;
    if (sentinel) quietRelease(sentinel);
    if (this.status !== "unsupported") this.status = this.refused ? "refused" : "idle";
  }
  dispose() {
    if (this.dead) return;
    this.wanted = false; this.drop(); this.dead = true;
  }
}
