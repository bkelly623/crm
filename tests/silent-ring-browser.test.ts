import { createServer, get as httpGet } from "node:http";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import * as esbuild from "esbuild";

const chrome = "/home/precision_focused_solutions/.cache/puppeteer/chrome/linux-152.0.7977.75/chrome-linux64/chrome";
const root = fileURLToPath(new URL("..", import.meta.url));

// Chrome's default autoplay policy (no --autoplay-policy override): a page
// without user activation cannot start an AudioContext, and resume() then stays pending.
it("never reports a silent calling tone as playing, and recovers it with one real tap", async () => {
  const result = await probe("tests/silent-ring-browser.entry.ts");
  console.info("silent-ring probe", JSON.stringify(result));
  expect(result.error ?? null).toBeNull();
  expect(result.userActivationAtLoad).toBe(false);
  // No activation: the context cannot run, so the UI must offer Enable calling tone, not claim a tone.
  expect(result.noActivationContextState).toBe("suspended");
  expect(result.noActivationEnergy).toBe(0);
  expect(result.noActivationLocalTone).toBe(false);
  expect(result.noActivationLocalToneBlocked).toBe(true);
  // One real tap on Enable calling tone resumes the same call's tone; it does not redial.
  expect(result.afterEnableContextState).toBe("running");
  expect(result.afterEnableLocalTone).toBe(true);
  expect(result.afterEnableLocalToneBlocked).toBe(false);
  expect(Number(result.afterEnableEnergy)).toBeGreaterThan(20);
  // A later call without a fresh tap (sequential auto-advance) reuses the unlocked context.
  expect(result.nextCallContextState).toBe("running");
  expect(result.nextCallLocalTone).toBe(true);
  expect(Number(result.nextCallEnergy)).toBeGreaterThan(20);
  // Microphone capture, remote playback and browser-leg active do not silence the tone.
  expect(result.remotePlay).toBe("playing");
  expect(result.withMediaContextState).toBe("running");
  expect(result.withMediaLocalTone).toBe(true);
  expect(Number(result.withMediaEnergy)).toBeGreaterThan(20);
  // A provider-ended browser leg never keeps a simulated ring; the idle context is silent.
  expect(result.afterProviderHangupLocalTone).toBe(false);
  expect(result.afterProviderHangupLocalToneBlocked).toBe(false);
  expect(result.afterProviderHangupIdleEnergy).toBe(0);
  expect(result.disposedContextState).toBe("closed");
  expect(result.contexts).toBe(1);
}, 120000);

// Chromium starts a context on sticky activation even with
// --autoplay-policy=user-gesture-required, so it cannot show the WebKit refusal
// (the control controller is reported, not asserted). This verifies the reused context.
it("a Call tap followed by delayed preparation and automatic next calls rings on one reused context", async () => {
  const result = await probe("tests/auto-tone-unlock-browser.entry.ts", ["--autoplay-policy=user-gesture-required"]);
  console.info("auto-tone-unlock probe", JSON.stringify(result));
  expect(result.error ?? null).toBeNull();
  expect(result.userActivationAtLoad).toBe(false);
  expect(result.transientAtStart).toBe(false);
  expect(result.stickyAtStart).toBe(true);
  for (const prefix of ["first", "second", "third"]) {
    expect(result[`${prefix}ContextState`]).toBe("running");
    expect(result[`${prefix}LocalTone`]).toBe(true);
    expect(result[`${prefix}LocalToneBlocked`]).toBe(false);
    expect(Number(result[`${prefix}Energy`])).toBeGreaterThan(20);
  }
  expect(result.answeredPhase).toBe("connected");
  expect(result.answeredLocalTone).toBe(false);
  expect(result.answeredEnergy).toBe(0);
  expect(result.fixedContexts).toBe(1);
  expect(result.disposedContextState).toBe("closed");
}, 120000);

async function probe(entry: string, flags: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), "crm-ring-"));
  const browserDir = await mkdtemp(join(tmpdir(), "crm-chrome-"));
  const shortTemp = join(homedir(), `.cr-${process.pid}-${Date.now()}`);
  await symlink(directory, shortTemp);
  let chromeProcess: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  try {
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      format: "iife",
      outfile: join(directory, "harness.js"),
      alias: { "@": join(root, "src") },
      define: { "process.env.NODE_ENV": '"test"' },
    });
    await writeFile(join(directory, "index.html"), "<!doctype html><html><body><script src=\"/harness.js\"></script></body></html>");
    const files = new Map([["/", "index.html"], ["/harness.js", "harness.js"]]);
    server = createServer(async (request, response) => {
      const name = files.get(new URL(request.url ?? "/", "http://127.0.0.1").pathname) ?? "";
      if (!name) { response.writeHead(404); response.end(); return; }
      const body = await readFile(join(directory, name));
      response.writeHead(200, { "content-type": name.endsWith(".js") ? "text/javascript" : "text/html" });
      response.end(body);
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("harness port unavailable");
    const stderr: string[] = [];
    chromeProcess = spawn(chrome, [
      "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", ...flags,
      `--user-data-dir=${browserDir}`, "--remote-debugging-port=0", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: browserDir, TMPDIR: shortTemp, XDG_RUNTIME_DIR: shortTemp, XDG_CONFIG_HOME: browserDir, XDG_CACHE_HOME: browserDir } });
    const endpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chrome did not open a debugging port")), 15000);
      chromeProcess!.stderr!.on("data", chunk => {
        stderr.push(String(chunk));
        const match = String(chunk).match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chromeProcess!.once("exit", code => reject(new Error(`Chrome exited ${code} before debugging: ${stderr.join("")}`)));
    });
    const version = await new Promise<{ webSocketDebuggerUrl: string }>((resolve, reject) => {
      httpGet(endpoint.replace("ws://", "http://") + "/json/version", response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(chunk as Buffer));
        response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString()) as { webSocketDebuggerUrl: string }));
      }).on("error", reject);
    });
    return await evaluate(version.webSocketDebuggerUrl, `http://127.0.0.1:${address.port}/`);
  } finally {
    if (chromeProcess && chromeProcess.exitCode == null) {
      chromeProcess.kill("SIGKILL");
      await new Promise(resolve => chromeProcess!.once("exit", () => resolve(undefined)));
    }
    server?.close();
    await rm(shortTemp, { force: true });
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(browserDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function evaluate(debuggerUrl: string, pageUrl: string) {
  const socket = new WebSocket(debuggerUrl);
  let sequence = 0;
  const pending = new Map<number, (value: unknown) => void>();
  const send = (method: string, params?: unknown, sessionId?: string) => {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise(resolve => pending.set(id, resolve));
  };
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Silent ring harness timed out")), 100000);
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown };
      if (message.id && pending.has(message.id)) { pending.get(message.id)?.(message.result); pending.delete(message.id); }
    });
    socket.addEventListener("open", async () => {
      try {
        const created = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        const attached = await send("Target.attachToTarget", { targetId: created.targetId, flatten: true }) as { sessionId: string };
        const session = attached.sessionId;
        await send("Page.enable", {}, session);
        await send("Runtime.enable", {}, session);
        await send("Page.navigate", { url: pageUrl }, session);
        let value: Record<string, unknown> | undefined;
        let tapped = false;
        for (let attempt = 0; attempt < 360 && !value; attempt += 1) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
          const evaluated = await send("Runtime.evaluate", { expression: "JSON.stringify({ stage: window.__stage ?? '', result: window.__mediaResult ?? null })", returnByValue: true }, session) as { result?: { value?: string } };
          const state = JSON.parse(evaluated.result?.value ?? "{}") as { stage?: string; result?: Record<string, unknown> | null };
          if (state.result) value = state.result;
          else if (state.stage === "await-click" && !tapped) {
            tapped = true;
            // A trusted input event grants real user activation, unlike element.click().
            for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: 100, y: 50, button: "left", clickCount: 1 }, session);
          }
        }
        clearTimeout(timer);
        if (!value) reject(new Error("Harness did not report a result"));
        else resolve(value);
      } catch (error) { clearTimeout(timer); reject(error); }
    });
    socket.addEventListener("error", () => reject(new Error("Chrome debugging socket failed")));
  });
}
