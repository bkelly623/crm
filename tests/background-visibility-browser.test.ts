import { createServer, get as httpGet } from "node:http";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import * as esbuild from "esbuild";

// Desktop headless Chrome tab switch via DevTools. This is a real browser
// visibility transition, not Android app switching or screen-off suspension.
const chrome = "/home/precision_focused_solutions/.cache/puppeteer/chrome/linux-152.0.7977.75/chrome-linux64/chrome";
const root = fileURLToPath(new URL("..", import.meta.url));

it("a real Chrome tab switch keeps the connected loopback call, audio element and controller; foreground reads once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "crm-visibility-"));
  const browserDir = await mkdtemp(join(tmpdir(), "crm-chrome-"));
  const shortTemp = join(homedir(), `.cv-${process.pid}`);
  await symlink(directory, shortTemp);
  let chromeProcess: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  try {
    await esbuild.build({
      absWorkingDir: root, entryPoints: ["tests/background-visibility-browser.entry.ts"], bundle: true, format: "iife",
      outfile: join(directory, "harness.js"), alias: { "@": join(root, "src") }, define: { "process.env.NODE_ENV": '"test"' },
    });
    await writeFile(join(directory, "index.html"), "<!doctype html><html><body><script src=\"/harness.js\"></script></body></html>");
    const files = new Map([["/", "index.html"], ["/harness.js", "harness.js"]]);
    server = createServer(async (request, response) => {
      const name = files.get(new URL(request.url ?? "/", "http://127.0.0.1").pathname) ?? "";
      if (!name) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { "content-type": name.endsWith(".js") ? "text/javascript" : "text/html" });
      response.end(await readFile(join(directory, name)));
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("harness port unavailable");
    const stderr: string[] = [];
    chromeProcess = spawn(chrome, [
      "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream",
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
    const result = await drive(version.webSocketDebuggerUrl, `http://127.0.0.1:${address.port}/`);
    console.info("background-visibility-browser", JSON.stringify(result));
    expect(result.failure ?? null).toBeNull();
    expect(result.hiddenObserved).toBe("hidden");
    expect(result.visibilityLog).toEqual(["hidden", "visible"]);
    expect(result.phaseWhileHidden).toBe("connected");
    expect(result.phaseAfterVisible).toBe("connected");
    expect(result.error).toBeNull();
    expect(result.hasCall).toBe(true);
    expect(result.elementConnected).toBe(true);
    expect(result.elementPaused).toBe(false);
    expect(result.trackState).toBe("live");
    expect(Number(result.rtpBytesWhileHidden)).toBeGreaterThan(0);
    expect(result.newCalls).toBe(1);
    expect(result.posts).toBe(1);
    expect(result.hangups).toBe(0);
    expect(result.clientDisconnects).toBe(0);
    expect(Number(result.readsSinceHide)).toBeGreaterThanOrEqual(1);
    // Headless Chrome may refuse the wake lock; when granted, hiding must drop it and return must reacquire it.
    const wake = result.wakeEvents as string[];
    if (result.wakeLockSupported && wake[1] === "granted") {
      expect(wake).toEqual(["request:visible", "granted", "released:hidden", "request:visible", "granted"]);
      expect((result.wakeEventsAfterHangup as string[]).at(-1)).toBe("released:visible");
    }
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
}, 120000);

function drive(debuggerUrl: string, pageUrl: string) {
  const socket = new WebSocket(debuggerUrl);
  let sequence = 0;
  const pending = new Map<number, (value: unknown) => void>();
  const send = (method: string, params?: unknown, sessionId?: string) => {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise(resolve => pending.set(id, resolve));
  };
  const read = async (expression: string, sessionId: string) => {
    const evaluated = await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId) as { result?: { value?: unknown } };
    return evaluated.result?.value;
  };
  const until = async (expression: string, sessionId: string, attempts = 200) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const value = await read(expression, sessionId);
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return undefined;
  };
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Visibility harness timed out")), 100000);
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown };
      if (message.id && pending.has(message.id)) { pending.get(message.id)?.(message.result); pending.delete(message.id); }
    });
    socket.addEventListener("open", async () => {
      try {
        const call = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        const session = (await send("Target.attachToTarget", { targetId: call.targetId, flatten: true }) as { sessionId: string }).sessionId;
        await send("Page.enable", {}, session); await send("Runtime.enable", {}, session);
        await send("Page.navigate", { url: pageUrl }, session);
        const connected = await until("window.__result ? 'failed' : window.__phase === 'connected' ? 'connected' : ''", session);
        if (connected !== "connected") { clearTimeout(timer); resolve((await read("window.__result ? JSON.parse(JSON.stringify(window.__result)) : { failure: 'not connected' }", session)) as Record<string, unknown>); return; }
        const other = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        await send("Target.activateTarget", { targetId: other.targetId });
        const hiddenObserved = await until("document.visibilityState === 'hidden' ? 'hidden' : ''", session, 50) ?? await read("document.visibilityState", session);
        await new Promise(resolveDelay => setTimeout(resolveDelay, 4000));
        await send("Target.activateTarget", { targetId: call.targetId });
        const value = await until("window.__result ? JSON.stringify(window.__result) : ''", session, 150);
        clearTimeout(timer);
        resolve({ hiddenObserved, ...(value ? JSON.parse(String(value)) as Record<string, unknown> : { failure: "no result" }) });
      } catch (error) { clearTimeout(timer); reject(error); }
    });
    socket.addEventListener("error", () => reject(new Error("Chrome debugging socket failed")));
  });
}
