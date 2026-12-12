import { createServer, get as httpGet } from "node:http";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import * as esbuild from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const chrome = "/home/precision_focused_solutions/.cache/puppeteer/chrome/linux-152.0.7977.75/chrome-linux64/chrome";
const root = fileURLToPath(new URL("..", import.meta.url));

it("manual call notes fit 320, 390 and 412px phones while a synthetic call stays connected", async () => {
  const directory = await mkdtemp(join(tmpdir(), "crm-notes-"));
  const browserDir = await mkdtemp(join(tmpdir(), "crm-chrome-"));
  const shortTemp = join(homedir(), `.ctn-${process.pid}`);
  await symlink(directory, shortTemp);
  let chromeProcess: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  try {
    await esbuild.build({
      absWorkingDir: root,
      entryPoints: ["tests/manual-call-notes-mobile.entry.tsx"],
      bundle: true,
      format: "iife",
      jsx: "automatic",
      outfile: join(directory, "harness.js"),
      alias: {
        "@": join(root, "src"),
        "next/link": join(root, "tests/mobile-harness/link.tsx"),
        "next/navigation": join(root, "tests/mobile-harness/navigation.ts"),
      },
      define: { "process.env.NODE_ENV": '"test"', "process.env.VOICE_PROVIDER": '"twilio"' },
    });
    const source = join(root, "src/app/globals.css");
    const css = await postcss([tailwind({ base: root })]).process(await readFile(source, "utf8"), { from: source });
    await writeFile(join(directory, "styles.css"), css.css);
    await writeFile(join(directory, "index.html"), "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><link rel=\"stylesheet\" href=\"/styles.css\"></head><body><div id=\"root\"></div><script src=\"/harness.js\"></script></body></html>");
    const files: Record<string, [string, string]> = { "/": ["index.html", "text/html"], "/harness.js": ["harness.js", "text/javascript"], "/styles.css": ["styles.css", "text/css"] };
    server = createServer(async (request, response) => {
      const file = files[new URL(request.url ?? "/", "http://127.0.0.1").pathname];
      if (!file) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { "content-type": file[1] });
      response.end(await readFile(join(directory, file[0])));
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("harness port unavailable");
    chromeProcess = spawn(chrome, [
      "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required",
      `--user-data-dir=${browserDir}`, "--remote-debugging-port=0", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: browserDir, TMPDIR: shortTemp, XDG_RUNTIME_DIR: shortTemp, XDG_CONFIG_HOME: browserDir, XDG_CACHE_HOME: browserDir } });
    const endpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chrome did not open a debugging port")), 15000);
      chromeProcess!.stderr!.on("data", chunk => {
        const match = String(chunk).match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chromeProcess!.once("exit", code => reject(new Error(`Chrome exited ${code}`)));
    });
    const version = await new Promise<{ webSocketDebuggerUrl: string }>((resolve, reject) => {
      httpGet(endpoint.replace("ws://", "http://") + "/json/version", response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(chunk as Buffer));
        response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString()) as { webSocketDebuggerUrl: string }));
      }).on("error", reject);
    });
    for (const width of [320, 390, 412]) {
      const result = await evaluate(version.webSocketDebuggerUrl, `http://127.0.0.1:${address.port}/`, width);
      expect(result.error ?? null).toBeNull();
      expect(result.viewport).toBe(width);
      for (const phase of ["idle", "editing", "afterSave"] as const) {
        const measured = result[phase] as { scrollWidth: number; wide: string[] };
        expect({ width, phase, ...measured }).toEqual({ width, phase, scrollWidth: width, wide: [] });
      }
      expect(result.showsImported).toBe(false);
      expect(result.hangUpInPanel).toBe(true);
      expect(result.saved).toBe(true);
      expect(result.readback).toBe(true);
      expect(result.connects).toBe(1);
      expect(result.disconnects).toBe(0);
      expect(result.stillConnected).toBe(true);
      expect(result.nextLead).toBe(false);
      expect(result.intentPosts).toBe(1);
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
}, 90000);

function evaluate(debuggerUrl: string, pageUrl: string, width: number) {
  const socket = new WebSocket(debuggerUrl);
  let sequence = 0;
  const pending = new Map<number, (value: unknown) => void>();
  const send = (method: string, params?: unknown, sessionId?: string) => {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise(resolve => pending.set(id, resolve));
  };
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("Manual notes browser harness timed out")); }, 25000);
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown };
      if (message.id && pending.has(message.id)) { pending.get(message.id)?.(message.result); pending.delete(message.id); }
    });
    socket.addEventListener("open", async () => {
      try {
        const created = await send("Target.createTarget", { url: "about:blank" }) as { targetId: string };
        const attached = await send("Target.attachToTarget", { targetId: created.targetId, flatten: true }) as { sessionId: string };
        await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: true }, attached.sessionId);
        await send("Page.enable", {}, attached.sessionId);
        await send("Runtime.enable", {}, attached.sessionId);
        await send("Page.navigate", { url: pageUrl }, attached.sessionId);
        const pageErrors: string[] = [];
        socket.addEventListener("message", event => {
          const message = JSON.parse(String(event.data)) as { method?: string; params?: { exceptionDetails?: { text?: string; exception?: { description?: string } } } };
          if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text ?? "exception");
        });
        let value: Record<string, unknown> | undefined;
        for (let attempt = 0; attempt < 80 && !value?.done && !value?.error; attempt += 1) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
          const evaluated = await send("Runtime.evaluate", { expression: "window.__workflowResult ? JSON.stringify(window.__workflowResult) : ''", returnByValue: true }, attached.sessionId) as { result?: { value?: string } };
          if (evaluated.result?.value) value = JSON.parse(evaluated.result.value) as Record<string, unknown>;
        }
        if (value && !value.done && !value.error) value.error = pageErrors.join(" | ") || "manual notes harness did not finish";
        await send("Target.closeTarget", { targetId: created.targetId });
        clearTimeout(timer);
        socket.close();
        if (!value) reject(new Error("Manual notes harness did not report a result"));
        else resolve(value);
      } catch (error) { clearTimeout(timer); socket.close(); reject(error); }
    });
    socket.addEventListener("error", () => reject(new Error("Chrome debugging socket failed")));
  });
}
