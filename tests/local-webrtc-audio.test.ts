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

it("plays generated audio through the adapter element on a local WebRTC loopback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "crm-webrtc-"));
  const browserDir = await mkdtemp(join(tmpdir(), "crm-chrome-"));
  // Chromium UNIX socket paths have a short limit. Actual files stay in TMPDIR.
  const shortTemp = join(homedir(), `.ct-${process.pid}`);
  await symlink(directory, shortTemp);
  let chromeProcess: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  try {
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: ["tests/local-webrtc-audio.entry.ts"],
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
    const result = await evaluate(version.webSocketDebuggerUrl, `http://127.0.0.1:${address.port}/`);
    expect(result.error ?? null).toBeNull();
    expect(result.kind).toBe("local-webrtc-loopback");
    expect(result.telnyxCall).toBe(false);
    expect(result.elementConnected).toBe(true);
    expect(result.remoteTrackLive).toBe("live");
    expect(Number(result.currentTimeDelta)).toBeGreaterThan(0.2);
    expect(Number(result.rtpBytes)).toBeGreaterThan(0);
    expect(Number(result.waveformEnergy)).toBeGreaterThan(20);
    expect(result.paused).toBe(false);
    expect(result.elementRemoved).toBe(true);
    expect(result.srcCleared).toBe(true);
    expect(result.senderClosed).toBe("closed");
    expect(result.sequentialCallsWithRealAudio).toBe(3);
    // One context is unlocked once and reused for every sequential call.
    expect(result.ringContexts).toBe(1);
    expect(result.ringContextsClosedBeforeLast).toBe(0);
    expect(result.toneSurvivedBrowserLeg).toBe(true);
    expect(Number(result.ringBursts)).toBeGreaterThanOrEqual(3);
    expect(result.suspendRecovered).toBe(true);
    expect(result.nextContextRunning).toBe(true);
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
}, 200000);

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
    const timer = setTimeout(() => reject(new Error("Local media harness timed out")), 180000);
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown };
      if (message.id && pending.has(message.id)) { pending.get(message.id)?.(message.result); pending.delete(message.id); }
    });
    socket.addEventListener("open", async () => {
      try {
        const created = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        const attached = await send("Target.attachToTarget", { targetId: created.targetId, flatten: true }) as { sessionId: string };
        await send("Page.enable", {}, attached.sessionId);
        await send("Runtime.enable", {}, attached.sessionId);
        await send("Page.navigate", { url: pageUrl }, attached.sessionId);
        let value: Record<string, unknown> | undefined;
        for (let attempt = 0; attempt < 800 && !value; attempt += 1) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
          const evaluated = await send("Runtime.evaluate", { expression: "window.__mediaResult ? JSON.stringify(window.__mediaResult) : ''", returnByValue: true }, attached.sessionId) as { result?: { value?: string } };
          if (evaluated.result?.value) value = JSON.parse(evaluated.result.value) as Record<string, unknown>;
        }
        clearTimeout(timer);
        if (!value) reject(new Error("Harness did not report a result"));
        else resolve(value);
      } catch (error) { clearTimeout(timer); reject(error); }
    });
    socket.addEventListener("error", () => reject(new Error("Chrome debugging socket failed")));
  });
}
