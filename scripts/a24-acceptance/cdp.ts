/**
 * Minimal raw Chrome DevTools Protocol (CDP) client — zero external deps.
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
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROMIUM_CANDIDATES = [
  join(
    process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? "", "AppData", "Local"),
    "ms-playwright",
  ),
];

/** Pick the newest cached chromium-<rev>/chrome-win64/chrome.exe. */
export function resolveChromium(): string {
  const override = process.env.A26_CHROMIUM_PATH;
  if (override && existsSync(override)) return override;
  for (const root of CHROMIUM_CANDIDATES) {
    if (!existsSync(root)) continue;
    const revs = readdirSync(root)
      .filter((d: string) => /^chromium-\d+$/.test(d))
      .sort((a: string, b: string) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const rev of revs) {
      const exe = join(root, rev, "chrome-win64", "chrome.exe");
      if (existsSync(exe)) return exe;
    }
  }
  throw new Error("No cached Chromium found under ms-playwright; set A26_CHROMIUM_PATH");
}

interface PendingCommand {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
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
  private sessionId?: string;
  readonly executablePath: string;
  readonly headless: boolean;
  readonly viewport: { width: number; height: number };
  browserVersion = "unknown";

  constructor(private readonly opts: LaunchOptions = {}) {
    this.executablePath = resolveChromium();
    this.headless = opts.headless ?? true;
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
      "--disable-gpu",
      `--window-size=${this.viewport.width},${this.viewport.height}`,
    ];
    if (this.headless) args.push("--headless=new");
    this.proc = spawn(this.executablePath, args, { stdio: ["ignore", "ignore", "pipe"] });

    const wsUrl = await this.discoverWsUrl(port);
    await this.connect(wsUrl);

    const version = await this.send("Browser.getVersion");
    this.browserVersion = version?.product ?? "unknown";
    // Attach to a page target.
    const { targetInfos } = await this.send("Target.getTargets");
    let pageTarget = targetInfos.find((t: any) => t.type === "page");
    if (!pageTarget) {
      const created = await this.send("Target.createTarget", { url: "about:blank" });
      pageTarget = { targetId: created.targetId };
    }
    const attached = await this.send("Target.attachToTarget", {
      targetId: pageTarget.targetId,
      flatten: true,
    });
    this.sessionId = attached.sessionId;
    await this.send("Page.enable", {}, this.sessionId);
    await this.send("Runtime.enable", {}, this.sessionId);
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
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.method ?? ""})`));
          else p.resolve(msg.result);
        }
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    if (!this.ws) throw new Error("CDP not connected");
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 60_000);
    });
  }

  async navigate(url: string): Promise<void> {
    await this.send("Page.navigate", { url }, this.sessionId);
  }

  /** Evaluate an expression in the page and return the JSON value. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await this.send(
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
      { type, x, y, button: "left", buttons: type === "mouseMoved" ? 1 : 1, clickCount: 1, ...extra },
      this.sessionId,
    );
  }

  async close(): Promise<void> {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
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
