import type { BrowserDialer } from "./browser-dialer";
import { CallWakeLock, holdsScreen, type WakeLockApi } from "./call-wake-lock";

// Hidden (tab/app switch, screen off) keeps the call; offline and pagehide
// (navigation, unload, back/forward cache) still interrupt local state.
export function bindDialerPageLifecycle(dialer: BrowserDialer, scope: { window: Window; document: Document; navigator: Navigator } = { window, document, navigator }) {
  const { window: win, document: doc } = scope;
  const visible = () => doc.visibilityState === "visible";
  const wakeLock = new CallWakeLock(() => (scope.navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock, visible);
  const sync = () => wakeLock.update(holdsScreen(dialer.snapshot));
  const unsubscribe = dialer.subscribe(sync);
  const interrupt = () => dialer.interrupt();
  const visibility = () => {
    if (visible()) { dialer.pageVisible(); wakeLock.visibleAgain(holdsScreen(dialer.snapshot)); }
    else { dialer.pageHidden(); sync(); }
  };
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (dialer.snapshot.locked) { event.preventDefault(); event.returnValue = ""; }
  };
  win.addEventListener("offline", interrupt);
  win.addEventListener("pagehide", interrupt);
  win.addEventListener("beforeunload", beforeUnload);
  doc.addEventListener("visibilitychange", visibility);
  sync();
  return {
    wakeLock,
    dispose() {
      unsubscribe(); wakeLock.dispose();
      win.removeEventListener("offline", interrupt);
      win.removeEventListener("pagehide", interrupt);
      win.removeEventListener("beforeunload", beforeUnload);
      doc.removeEventListener("visibilitychange", visibility);
    },
  };
}
