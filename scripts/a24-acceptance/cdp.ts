/**
 * Minimal raw Chrome DevTools Protocol (CDP) client using the project's browser.
 *
 * Task #145. Launches a cached Chromium (from the ms-playwright binary cache)
 * with an isolated user-data-dir and a remote-debugging port, connects over the
 * CDP WebSocket (Node 24 global WebSocket), and exposes just enough of the
 * protocol to navigate, evaluate JS, dispatch input events, and read metrics.
 *
 * Intentionally not a Playwright replacement — only what the renderer-timing
 * evidence needs. Always call close() (the runner does so in finally) to kill
 * the browser process and remove the temp profile.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const PLAYWRIGHT_CACHE_ROOTS = [
  process.env.PLAYWRIGHT_BROWSERS_PATH,
  process.platform === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Caches", "ms-playwright")
      : join(homedir(), ".cache", "ms-playwright"),
].filter((value): value is string => value !== undefined && value !== "0");

function cachedExecutable(root: string, revision: string): string | undefined {
  const candidates = process.platform === "win32"
    ? [join(root, revision, "chrome-win64", "chrome.exe"), join(root, revision, "chrome-headless-shell-win64", "chrome-headless-shell.exe")]
    : process.platform === "darwin"
      ? [join(root, revision, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"), join(root, revision, "chrome-headless-shell-mac", "chrome-headless-shell")]
      : [join(root, revision, "chrome-linux64", "chrome"), join(root, revision, "chrome-linux", "chrome"), join(root, revision, "chrome-headless-shell-linux64", "chrome-headless-shell")];
  return candidates.find((candidate) => existsSync(candidate));
}

/** Use this project's Playwright browser before considering shared caches. */
export function resolveChromium(options: { headless?: boolean } = {}): string {
  const override = process.env.A26_CHROMIUM_PATH;
  if (override) {
    if (!existsSync(override)) throw new Error("A26_CHROMIUM_PATH does not point to an existing executable");
    return override;
  }
  const requireRunner = createRequire(new URL("../../apps/browser-runner/package.json", import.meta.url));
  const { chromium } = requireRunner("playwright") as { chromium: { executablePath(): string } };
  const pinnedExecutable = chromium.executablePath();
  if (process.platform === "win32" && (options.headless ?? true)) {
    // Playwright's headless shell is the matching pinned browser, and avoids
    // invoking the GUI Chrome launcher for headless Windows acceptance runs.
    const revision = basename(dirname(dirname(pinnedExecutable))).match(/^chromium-(\d+)$/u)?.[1];
    if (revision) {
      const shell = join(dirname(dirname(dirname(pinnedExecutable))), `chromium_headless_shell-${revision}`, "chrome-headless-shell-win64", "chrome-headless-shell.exe");
      if (existsSync(shell)) return shell;
    }
  }
  if (existsSync(pinnedExecutable)) return pinnedExecutable;
  for (const root of PLAYWRIGHT_CACHE_ROOTS) {
    if (!existsSync(root)) continue;
    const revs = readdirSync(root)
      .filter((directory: string) => /^(?:chromium|chromium_headless_shell)-\d+$/.test(directory))
      .sort((left: string, right: string) => Number(right.split("-")[1]) - Number(left.split("-")[1]));
    for (const rev of revs) {
      const executable = cachedExecutable(root, rev);
      if (executable !== undefined) return executable;
    }
  }
  const systemCandidates = process.platform === "win32"
    ? [join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"), join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe")]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const systemExecutable = systemCandidates.find((candidate) => existsSync(candidate));
  if (systemExecutable !== undefined) return systemExecutable;
  throw new Error("No Chromium executable found; install the pinned Playwright Chromium or set A26_CHROMIUM_PATH");
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface PendingEvent {
  method: string;
  sessionId?: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export interface EventWaitOptions {
  sessionId?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LaunchOptions {
  port?: number;
  startupTimeoutMs?: number;
  headless?: boolean;
  viewport?: { width: number; height: number };
  onPageEvent?(method: string, params: unknown): void;
}

export class CdpBrowser {
  private proc?: ChildProcess;
  private ws?: WebSocket;
  private userDataDir?: string;
  private stderr = "";
  private closing?: Promise<void>;
  private nextId = 1;
  private pending = new Map<number, PendingCommand>();
  private pendingEvents = new Set<PendingEvent>();
  private sessionId?: string;
  readonly executablePath: string;
  readonly headless: boolean;
  readonly viewport: { width: number; height: number };
  launchArgs: string[] = [];
  browserVersion = "unknown";

  constructor(private readonly opts: LaunchOptions = {}) {
    this.headless = opts.headless ?? true;
    this.executablePath = resolveChromium({ headless: this.headless });
    this.viewport = opts.viewport ?? { width: 1600, height: 1000 };
  }

  async launch(): Promise<void> {
    const port = this.opts.port ?? 0;
    const startupTimeoutMs = this.opts.startupTimeoutMs ?? 10_000;
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("CDP port must be an integer from 0 to 65535");
    if (!Number.isFinite(startupTimeoutMs) || startupTimeoutMs <= 0 || startupTimeoutMs > 60_000) throw new Error("CDP startup timeout must be between 0 and 60000 milliseconds");
    if (this.proc !== undefined || this.closing !== undefined || this.userDataDir !== undefined) throw new Error("CDP browser is already launched or awaiting cleanup");
    this.stderr = "";
    this.userDataDir = await mkdtemp(join(tmpdir(), "a26-cdp-"));
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${this.userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-extensions",
      `--window-size=${this.viewport.width},${this.viewport.height}`,
    ];
    if (this.headless) args.push("--headless=new");
    args.push("about:blank");
    this.launchArgs = [...args];
    let resolveEndpoint!: (address: string) => void;
    let rejectEndpoint!: (error: Error) => void;
    let rejectFailure!: (error: Error) => void;
    const endpoint = new Promise<string>((resolve, reject) => { resolveEndpoint = resolve; rejectEndpoint = reject; });
    const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
    const fail = (message: string, cause?: unknown) => {
      const error = new Error(`${message}${this.stderr.trim() ? `\n${this.stderr.trim()}` : ""}`, { cause });
      rejectEndpoint(error);
      rejectFailure(error);
      this.rejectOutstanding(error);
    };
    const timer = setTimeout(() => fail(`Chromium startup timed out after ${startupTimeoutMs}ms (requested port ${port})`), startupTimeoutMs);
    try {
      this.proc = spawn(this.executablePath, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      this.proc.once("error", (error) => fail(`Chromium failed to start: ${error.message}`, error));
      this.proc.once("exit", (code, signal) => fail(`Chromium exited (code ${code}, signal ${signal})`));
      this.proc.stderr!.setEncoding("utf8");
      this.proc.stderr!.on("data", (chunk: string) => {
        // Consume stderr even after startup so a full pipe cannot stall Chromium.
        this.stderr = (this.stderr + chunk).slice(-16_384);
        const address = this.stderr.match(/DevTools listening on (ws:\/\/[^\s]+)\r?\n/u)?.[1];
        if (address === undefined) return;
        try {
          const url = new URL(address);
          const endpointPort = url.port === "" ? 80 : Number(url.port);
          if (url.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
            || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/u.test(url.pathname)
            || url.username || url.password || url.search || url.hash
            || (port !== 0 && endpointPort !== port)) {
            throw new Error("Chromium reported an unexpected CDP endpoint");
          }
          resolveEndpoint(url.href);
        } catch (error) { fail("Invalid Chromium CDP endpoint", error); }
      });
      await Promise.race([failure, (async () => {
        // The child's own endpoint works for both dynamic and explicit ports. Never
        // probe a guessed port: it may belong to another browser or a system service.
        await this.connect(await endpoint);
        const version = await this.send<{ product?: string }>("Browser.getVersion");
        this.browserVersion = version?.product ?? "unknown";
        const { targetInfos } = await this.send<{ targetInfos: Array<{ targetId: string; type: string }> }>("Target.getTargets");
        let pageTarget = targetInfos.find((target) => target.type === "page");
        if (!pageTarget) {
          const created = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
          pageTarget = { targetId: created.targetId, type: "page" };
        }
        const attached = await this.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId: pageTarget.targetId,
          flatten: true,
        });
        this.sessionId = attached.sessionId;
        await this.send("Page.enable", {}, this.sessionId);
        await this.send("Runtime.enable", {}, this.sessionId);
        await this.send("Emulation.setDeviceMetricsOverride", {
          width: this.viewport.width,
          height: this.viewport.height,
          deviceScaleFactor: 1,
          mobile: false,
        }, this.sessionId);
      })()]);
    } catch (error) {
      try { await this.close(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Chromium startup and cleanup failed"); }
      throw error;
    } finally { clearTimeout(timer); }
  }

  private connect(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("CDP websocket error")));
      ws.addEventListener("close", () => {
        const error = new Error("CDP browser closed");
        reject(error);
        this.rejectOutstanding(error);
      });
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timeout);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.method ?? ""})`));
          else p.resolve(msg.result);
        }
        if (msg.method) {
          if (this.sessionId !== undefined && msg.sessionId === this.sessionId) this.opts.onPageEvent?.(msg.method, msg.params);
          // Each performance cohort replaces the previous, edited fixture.
          if (msg.method === "Page.javascriptDialogOpening" && msg.params?.type === "beforeunload" && msg.sessionId === this.sessionId) {
            void this.send("Page.handleJavaScriptDialog", { accept: true }, msg.sessionId)
              .catch((error: Error) => this.rejectOutstanding(error));
          }
          for (const event of this.pendingEvents) {
            if (event.method !== msg.method || (event.sessionId !== undefined && event.sessionId !== msg.sessionId)) continue;
            this.pendingEvents.delete(event);
            clearTimeout(event.timeout);
            event.resolve(msg.params);
          }
        }
      });
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closing !== undefined || this.ws?.readyState !== WebSocket.OPEN) throw new Error("CDP not connected");
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 60_000);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timeout });
      try { this.ws!.send(JSON.stringify(payload)); }
      catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  waitForEvent<T = unknown>(method: string, options: EventWaitOptions = {}): Promise<T> {
    const sessionId = options.sessionId === null ? undefined : options.sessionId ?? this.sessionId;
    const timeoutMs = options.timeoutMs ?? 60_000;
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pendingEvents.delete(event);
        clearTimeout(event.timeout);
        event.reject(new Error(`CDP event canceled: ${method}`, { cause: options.signal?.reason }));
      };
      const event: PendingEvent = {
        method,
        sessionId,
        resolve: (value) => {
          options.signal?.removeEventListener("abort", abort);
          resolve(value as T);
        },
        reject: (error) => {
          options.signal?.removeEventListener("abort", abort);
          reject(error);
        },
        timeout: setTimeout(() => {
          this.pendingEvents.delete(event);
          event.reject(new Error(`CDP event timeout: ${method}`));
        }, timeoutMs),
      };
      if (options.signal?.aborted) { abort(); return; }
      this.pendingEvents.add(event);
      options.signal?.addEventListener("abort", abort, { once: true });
    });
  }

  async startTracing(categories: string[] = []): Promise<void> {
    await this.send(
      "Tracing.start",
      {
        transferMode: "ReturnAsStream",
        ...(categories.length > 0 ? { categories: categories.join(",") } : {}),
      },
    );
  }

  async stopTracing(timeoutMs = 60_000): Promise<Buffer> {
    const completed = this.waitForEvent<{ stream?: string }>("Tracing.tracingComplete", { timeoutMs, sessionId: null });
    await this.send("Tracing.end");
    const { stream } = await completed;
    if (stream === undefined) throw new Error("Tracing.tracingComplete did not include a stream handle");
    return await this.readIoStream(stream);
  }

  async readIoStream(handle: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    try {
      while (true) {
        const result = await this.send(
          "IO.read",
          { handle },
        ) as { data?: string; base64Encoded?: boolean; eof?: boolean };
        if (result.data !== undefined && result.data.length > 0) {
          chunks.push(Buffer.from(result.data, result.base64Encoded ? "base64" : "utf8"));
        }
        if (result.eof === true) return Buffer.concat(chunks);
      }
    } finally {
      await this.send("IO.close", { handle }).catch(() => undefined);
    }
  }

  get pageSessionId(): string {
    if (!this.sessionId) throw new Error("CDP page not connected");
    return this.sessionId;
  }

  async captureScreenshot(): Promise<Buffer> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }, this.pageSessionId);
    return Buffer.from(data, "base64");
  }

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url }, this.sessionId);
  }

  /** Wait for the replacement document; Page.reload only acknowledges the command. */
  async reload(): Promise<void> {
    const controller = new AbortController();
    try {
      await Promise.all([
        this.waitForEvent("Page.loadEventFired", { signal: controller.signal }),
        Promise.resolve().then(() => this.send("Page.reload", {}, this.sessionId)),
      ]);
    } finally { controller.abort(); }
  }

  /** Evaluate an expression in the page and return the JSON value. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await this.send<{
      exceptionDetails?: {
        text: string;
        exception?: { type: string; description?: string; value?: unknown; unserializableValue?: string };
      };
      result?: { value?: T };
    }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      this.sessionId,
    );
    if (result.exceptionDetails) {
      const exception = result.exceptionDetails.exception;
      const detail = exception?.description ?? exception?.unserializableValue
        ?? (exception && "value" in exception ? String(exception.value) : exception?.type === "undefined" ? "undefined" : undefined);
      throw new Error(`page eval failed: ${result.exceptionDetails.text}${detail === undefined ? "" : `\n${detail}`}`);
    }
    return result.result?.value as T;
  }

  async dispatchMouse(
    type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel",
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.send(
      "Input.dispatchMouseEvent",
      {
        type,
        x,
        y,
        button: type === "mouseWheel" ? "none" : "left",
        buttons: type === "mouseReleased" || type === "mouseWheel" ? 0 : 1,
        clickCount: 1,
        ...extra,
      },
      this.sessionId,
    );
  }

  private rejectOutstanding(error: Error): void {
    for (const command of this.pending.values()) {
      clearTimeout(command.timeout);
      command.reject(error);
    }
    this.pending.clear();
    for (const event of this.pendingEvents) {
      clearTimeout(event.timeout);
      event.reject(error);
    }
    this.pendingEvents.clear();
  }

  async close(): Promise<void> {
    if (this.closing !== undefined) return await this.closing;
    this.closing = this.closeProcess();
    try { await this.closing; }
    finally { this.closing = undefined; }
  }

  private async closeProcess(): Promise<void> {
    const proc = this.proc;
    const running = () => proc?.pid !== undefined && proc.exitCode === null && proc.signalCode === null;
    const waitForExit = () => {
      if (!proc || !running()) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          proc.off("exit", done);
          proc.off("error", done);
          resolve();
        };
        const timer = setTimeout(done, 3000);
        proc.once("exit", done);
        proc.once("error", done);
      });
    };
    try {
      if (running() && this.ws?.readyState === WebSocket.OPEN) {
        // Let Chromium shut down its renderer/GPU children and release profile
        // locks before falling back to killing just the parent process.
        const exited = waitForExit();
        try { this.ws.send(JSON.stringify({ id: this.nextId++, method: "Browser.close" })); }
        catch { /* A concurrent socket close still reaches the bounded process-kill fallback. */ }
        await exited;
      }
      if (running() && proc && !proc.killed) {
        const exited = waitForExit();
        proc.kill("SIGKILL");
        await exited;
      }
      if (running()) throw new Error("Chromium did not exit after shutdown and forced termination");
    } finally {
      try { this.ws?.close(); } catch { /* The process may already have closed its socket. */ }
      this.ws = undefined;
      this.sessionId = undefined;
      this.rejectOutstanding(new Error("CDP browser closed"));
      proc?.stderr?.destroy();
      if (!running()) this.proc = undefined;
    }
    const userDataDir = this.userDataDir;
    if (userDataDir) {
      // Windows may hold file locks briefly after the process dies; retry.
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      this.userDataDir = undefined;
    }
  }
}
