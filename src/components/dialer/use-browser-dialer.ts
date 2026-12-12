"use client";
import { useEffect, useRef, useState } from "react";
import { BrowserDialer } from "./browser-dialer";
import { browserDependencies } from "./voice-sdk-adapter";
import { misconfiguredVoiceDependencies, telnyxBrowserDependencies } from "./telnyx-sdk-adapter";
import { bindDialerPageLifecycle } from "./page-lifecycle";

export function useBrowserDialer(provider: "twilio" | "telnyx" | "invalid" = "twilio") {
  const controller = useRef<BrowserDialer | null>(null);
  const [snapshot, setSnapshot] = useState(() => new BrowserDialer(browserDependencies).snapshot);
  useEffect(() => {
    // A fresh controller per effect also handles React StrictMode remounts.
    const dependencies = provider === "telnyx" ? telnyxBrowserDependencies : provider === "invalid" ? misconfiguredVoiceDependencies : browserDependencies;
    const dialer = new BrowserDialer(dependencies);
    controller.current = dialer;
    const unsubscribe = dialer.subscribe(() => setSnapshot(dialer.snapshot));
    const lifecycle = bindDialerPageLifecycle(dialer);
    void dialer.recover();
    return () => {
      lifecycle.dispose(); unsubscribe(); dialer.dispose(); controller.current = null;
    };
  }, [provider]);
  return { snapshot, controller };
}
