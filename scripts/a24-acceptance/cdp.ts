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
}

export interface LaunchOptions {
  port?: number;
  headless?: boolean;
  viewport?: { width: number; height: number };
}

export class CdpBrowser {
  private proc?: ChildProcess;
  private ws?: WebSocket;
  private userDataDir?: string;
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
    const port = this.opts.port ?? 9333 + Math.floor(Math.random() * 500);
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
    this.launchArgs = [...args];
    this.proc = spawn(this.executablePath, args, { stdio: ["ignore", "ignore", "pipe"] });

    const wsUrl = await this.discoverWsUrl(port);
    await this.connect(wsUrl);

    const version = await this.send<{ product?: string }>("Browser.getVersion");
    this.browserVersion = version?.product ?? "unknown";
    // Attach to a page target.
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
  }

  private async discoverWsUrl(port: number, retries = 40): Promise<string> {
    for (let i = 0; i < retries; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          const body = await res.json();
          if (body.webSocketDebuggerUrl) return body.webSocketDebuggerUrl as string;
        }
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Chromium did not expose CDP on port ${port}`);
  }

  private connect(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("CDP websocket error")));
      ws.addEventListener("close", () => this.rejectOutstanding(new Error("CDP browser closed")));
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
    if (!this.ws) throw new Error("CDP not connected");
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
      this.ws!.send(JSON.stringify(payload));
    });
  }

  waitForEvent<T = unknown>(method: string, options: EventWaitOptions = {}): Promise<T> {
    const sessionId = options.sessionId === null ? undefined : options.sessionId ?? this.sessionId;
    const timeoutMs = options.timeoutMs ?? 60_000;
    return new Promise((resolve, reject) => {
      const event: PendingEvent = {
        method,
        sessionId,
        resolve: (value) => resolve(value as T),
        reject,
        timeout: setTimeout(() => {
          this.pendingEvents.delete(event);
          reject(new Error(`CDP event timeout: ${method}`));
        }, timeoutMs),
      };
      this.pendingEvents.add(event);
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

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url }, this.sessionId);
  }

  /** Evaluate an expression in the page and return the JSON value. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await this.send<{ exceptionDetails?: { text: string }; result?: { value?: T } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      this.sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(`page eval failed: ${result.exceptionDetails.text}`);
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
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.rejectOutstanding(new Error("CDP browser closed"));
    if (this.proc && !this.proc.killed) {
      const exited = new Promise<void>((resolve) => {
        this.proc!.once("exit", () => resolve());
        setTimeout(resolve, 3000);
      });
      this.proc.kill("SIGKILL");
      await exited;
    }
    if (this.userDataDir) {
      // Windows may hold file locks briefly after the process dies; retry.
      for (let i = 0; i < 5; i += 1) {
        try {
          await rm(this.userDataDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }
  }
}
