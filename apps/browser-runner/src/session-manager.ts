import { createHash } from "node:crypto";

import {
  BROWSER_ACTION_TYPES,
  browserHostnameAllowed,
  type BrowserAction,
  type BrowserActionBatchRequest,
  type BrowserActionType,
  type BrowserAuditEvent,
  type BrowserPendingAction,
  type BrowserSessionCreateRequest,
  type BrowserSessionSnapshot,
} from "@societas/browser-protocol";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

import { BrowserNetworkPolicyError, createControlledBrowserProxy, type ControlledBrowserProxy } from "./network-policy.js";

const MAX_AUDIT_EVENTS = 500;

interface BrowserSession {
  request: BrowserSessionCreateRequest;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  proxy: ControlledBrowserProxy;
  createdAt: number;
  totalBytes: number;
  audit: BrowserAuditEvent[];
  auditTruncated: boolean;
  budgetError?: string;
  visitedUrls: string[];
  pendingAction?: BrowserPendingAction;
  expiryTimer?: ReturnType<typeof setTimeout>;
  executeQueue: Promise<unknown>;
}

export interface BrowserSessionManager {
  create(input: BrowserSessionCreateRequest): Promise<BrowserSessionSnapshot>;
  execute(sessionId: string, input: BrowserActionBatchRequest): Promise<BrowserSessionSnapshot>;
  close(sessionId: string): Promise<boolean>;
  closeAll(): Promise<void>;
}

export interface PlaywrightBrowserSessionManagerOptions {
  maximumSessions: number;
  allowPrivateNetwork: boolean;
  executablePath?: string;
  now?: () => number;
}

function safeDetail(value: string, maximum = 240): string {
  return value.replace(/[\r\n\t]+/gu, " ").trim().slice(0, maximum);
}

function actionDetail(action: BrowserAction): string {
  if (action.type === "type") return `Typed ${action.text.length} characters.`;
  if (action.type === "keypress") return `Pressed ${action.keys.join("+").slice(0, 120)}.`;
  if (action.type === "drag") return `Dragged through ${action.path.length} points.`;
  if (action.type === "wait") return `Waited ${action.milliseconds} ms.`;
  if (action.type === "scroll") return `Scrolled by ${action.scrollX},${action.scrollY}.`;
  if ("x" in action && "y" in action) return `${action.type} at ${Math.round(action.x)},${Math.round(action.y)}.`;
  return "Captured the browser viewport.";
}

function normalizeKey(key: string): string {
  const normalized: Readonly<Record<string, string>> = {
    ENTER: "Enter", RETURN: "Enter", ESC: "Escape", ESCAPE: "Escape", TAB: "Tab", SPACE: "Space",
    BACKSPACE: "Backspace", DELETE: "Delete", DEL: "Delete", HOME: "Home", END: "End",
    PAGEUP: "PageUp", PAGEDOWN: "PageDown", UP: "ArrowUp", ARROWUP: "ArrowUp", DOWN: "ArrowDown",
    ARROWDOWN: "ArrowDown", LEFT: "ArrowLeft", ARROWLEFT: "ArrowLeft", RIGHT: "ArrowRight",
    ARROWRIGHT: "ArrowRight", CTRL: "Control", CONTROL: "Control", SHIFT: "Shift", OPTION: "Alt",
    ALT: "Alt", META: "Meta", CMD: "Meta", COMMAND: "Meta",
  };
  return normalized[key.toUpperCase()] ?? key;
}

interface TargetDescription {
  text: string;
  tag: string;
  type: string;
  role: string;
  inForm: boolean;
  href: string;
}

async function targetAt(page: Page, action: Extract<BrowserAction, { x: number; y: number }>): Promise<TargetDescription> {
  return page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y)?.closest("a,button,input,select,textarea,[role],[contenteditable=true]");
    if (!(element instanceof HTMLElement)) return { text: "", tag: "", type: "", role: "", inForm: false, href: "" };
    const input = element instanceof HTMLInputElement || element instanceof HTMLButtonElement ? element.type : "";
    const href = element instanceof HTMLAnchorElement ? element.href : "";
    return {
      text: (element.getAttribute("aria-label") || element.getAttribute("title") || element.innerText || element.textContent || "").trim().slice(0, 160),
      tag: element.tagName.toLowerCase(),
      type: input.toLowerCase(),
      role: (element.getAttribute("role") || "").toLowerCase(),
      inForm: element.closest("form") !== null,
      href,
    };
  }, { x: action.x, y: action.y });
}

const RISKY_TARGET = /\b(delete|remove|erase|destroy|send|submit|post|publish|share|invite|purchase|buy|pay|checkout|confirm|subscribe|unsubscribe|install|download|upload)\b/iu;
const READ_ONLY_KEYS = new Set([
  "Escape", "Tab", "Home", "End", "PageUp", "PageDown",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
]);

async function pendingAction(session: BrowserSession, action: BrowserAction): Promise<BrowserPendingAction | undefined> {
  if (action.type === "type") {
    const target = await session.page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement)) return { text: "", type: "", tag: "" };
      return {
        text: (element.getAttribute("aria-label") || element.getAttribute("name") || element.getAttribute("placeholder") || "").slice(0, 160),
        type: element instanceof HTMLInputElement ? element.type.toLowerCase() : "",
        tag: element.tagName.toLowerCase(),
      };
    });
    if (session.request.readOnly) {
      return { action, reason: "Typing is disabled in read-only Browser mode.", target: safeDetail(`${target.tag} ${target.text}`) };
    }
    if (target.type === "password" || target.type === "file" || /password|secret|token|one.?time|credit|card|ssn/iu.test(target.text)) {
      return { action, reason: "The focused field may contain sensitive data.", target: safeDetail(`${target.tag} ${target.text}`) };
    }
  }
  if (action.type === "keypress") {
    const keys = action.keys.map(normalizeKey);
    if (session.request.readOnly && keys.some((key) => !READ_ONLY_KEYS.has(key))) {
      return { action, reason: "This keypress may modify page state in read-only Browser mode.", target: "focused element" };
    }
    if (keys.some((key) => ["Enter", "Delete", "Backspace"].includes(key))) {
      return { action, reason: "This keypress may submit a form or modify user data.", target: "focused element" };
    }
  }
  if (action.type === "click" || action.type === "double_click") {
    const target = await targetAt(session.page, action);
    const label = `${target.text} ${target.role}`.trim();
    if (
      target.type === "submit"
      || target.type === "file"
      || (target.inForm && (target.tag === "button" || target.tag === "input"))
      || RISKY_TARGET.test(label)
    ) {
      return {
        action,
        reason: "The target may submit data or create a high-impact external action.",
        target: safeDetail(label || `${target.tag} target`),
      };
    }
    if (target.href.length > 0) {
      const targetUrl = new URL(target.href);
      if (targetUrl.protocol !== "https:" || !browserHostnameAllowed(targetUrl.hostname, session.request.allowedDomains)) {
        return { action, reason: "The link leaves the allowed HTTPS domain scope.", target: safeDetail(target.href) };
      }
    }
  }
  if (action.type === "drag") {
    return { action, reason: "Dragging can move or reorder user data.", target: "drag target" };
  }
  return undefined;
}

async function perform(page: Page, action: BrowserAction): Promise<void> {
  if (action.type === "screenshot") return;
  if (action.type === "click") {
    await page.mouse.click(action.x, action.y, { button: action.button === "wheel" ? "middle" : action.button });
    return;
  }
  if (action.type === "double_click") {
    await page.mouse.dblclick(action.x, action.y, { button: action.button === "wheel" ? "middle" : action.button });
    return;
  }
  if (action.type === "drag") {
    const [first, ...rest] = action.path;
    await page.mouse.move(first!.x, first!.y);
    await page.mouse.down();
    for (const point of rest) await page.mouse.move(point.x, point.y);
    await page.mouse.up();
    return;
  }
  if (action.type === "type") {
    await page.keyboard.type(action.text);
    return;
  }
  if (action.type === "keypress") {
    await page.keyboard.press(action.keys.map(normalizeKey).join("+"));
    return;
  }
  if (action.type === "move") {
    await page.mouse.move(action.x, action.y);
    return;
  }
  if (action.type === "scroll") {
    await page.mouse.move(action.x, action.y);
    await page.mouse.wheel(action.scrollX, action.scrollY);
    return;
  }
  await page.waitForTimeout(action.milliseconds);
}

export class PlaywrightBrowserSessionManager implements BrowserSessionManager {
  readonly #options: PlaywrightBrowserSessionManagerOptions;
  readonly #sessions = new Map<string, BrowserSession>();
  readonly #now: () => number;

  constructor(options: PlaywrightBrowserSessionManagerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  #audit(session: BrowserSession, action: BrowserAuditEvent["action"], status: BrowserAuditEvent["status"], detail: string, startedAt: number): void {
    if (session.audit.length >= MAX_AUDIT_EVENTS) {
      session.auditTruncated = true;
      session.budgetError ??= "Browser session exceeded its audit event budget.";
      return;
    }
    let currentUrl = "";
    try {
      currentUrl = session.page.url().slice(0, 2_048);
    } catch {
      currentUrl = "";
    }
    session.audit.push({
      sequence: session.audit.length + 1,
      at: new Date(this.#now()).toISOString(),
      action,
      status,
      url: currentUrl,
      detail: safeDetail(detail),
      durationMs: Math.max(0, this.#now() - startedAt),
    });
  }

  async #sweepExpired(): Promise<void> {
    const nowMs = this.#now();
    const expiredIds: string[] = [];
    for (const [sessionId, session] of this.#sessions) {
      if (nowMs - session.createdAt > session.request.timeoutMs) {
        expiredIds.push(sessionId);
      }
    }
    if (expiredIds.length > 0) {
      await Promise.allSettled(expiredIds.map((sessionId) => this.close(sessionId)));
    }
  }

  #scheduleExpiry(session: BrowserSession): void {
    const remainingMs = Math.max(1, session.request.timeoutMs - Math.max(0, this.#now() - session.createdAt));
    const timer = setTimeout(() => {
      void this.close(session.request.sessionId).catch(() => undefined);
    }, remainingMs);
    timer.unref();
    session.expiryTimer = timer;
  }

  async #screenshot(session: BrowserSession): Promise<BrowserSessionSnapshot> {
    if (session.budgetError !== undefined) {
      const message = session.budgetError;
      await this.close(session.request.sessionId);
      throw new Error(message);
    }
    const bytes = await session.page.screenshot({ type: "jpeg", quality: 70, animations: "disabled", caret: "hide" });
    if (bytes.byteLength > session.request.maxScreenshotBytes) throw new Error("Browser screenshot exceeded maxScreenshotBytes.");
    session.totalBytes += bytes.byteLength;
    if (session.totalBytes > session.request.maxTotalBytes) throw new Error("Browser session exceeded maxTotalBytes.");
    const screenshot = {
      mediaType: "image/jpeg" as const,
      base64: bytes.toString("base64"),
      bytes: bytes.byteLength,
      sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    };
    return {
      sessionId: session.request.sessionId,
      status: session.pendingAction === undefined ? "ready" : "confirmation_required",
      url: session.page.url().slice(0, 2_048),
      title: (await session.page.title()).slice(0, 300),
      screenshot,
      totalBytes: session.totalBytes,
      audit: structuredClone(session.audit),
      visitedUrls: [...session.visitedUrls],
      ...(session.pendingAction === undefined ? {} : { pendingAction: structuredClone(session.pendingAction) }),
    };
  }

  async #assertLive(session: BrowserSession): Promise<void> {
    if (this.#sessions.get(session.request.sessionId) !== session) {
      throw new Error("Browser session was closed.");
    }
    if (this.#now() - session.createdAt > session.request.timeoutMs) {
      await this.close(session.request.sessionId);
      throw new Error("Browser session exceeded timeoutMs.");
    }
    if (session.budgetError !== undefined) {
      const message = session.budgetError;
      await this.close(session.request.sessionId);
      throw new Error(message);
    }
    if (session.pendingAction !== undefined) {
      throw new Error("Browser session is awaiting confirmation and cannot execute more actions.");
    }
  }

  async create(input: BrowserSessionCreateRequest): Promise<BrowserSessionSnapshot> {
    await this.#sweepExpired();
    if (this.#sessions.has(input.sessionId)) throw new Error("Browser session already exists.");
    if (this.#sessions.size >= this.#options.maximumSessions) throw new Error("Browser runner is at its session limit.");
    const sessionRef: { current?: BrowserSession } = {};
    const proxy = await createControlledBrowserProxy(
      { allowedDomains: input.allowedDomains, allowPrivateNetwork: this.#options.allowPrivateNetwork },
      (detail) => {
        if (sessionRef.current !== undefined) this.#audit(sessionRef.current, "navigation", "blocked", detail, this.#now());
      },
    );
    let browser: Browser;
    try {
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        env: {},
        proxy: { server: proxy.url },
        args: ["--disable-extensions", "--disable-file-system", "--disable-background-networking"],
        ...(this.#options.executablePath === undefined ? {} : { executablePath: this.#options.executablePath }),
      });
    } catch (error) {
      await proxy.close().catch(() => undefined);
      throw error;
    }
    let context: BrowserContext;
    try {
      context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        acceptDownloads: false,
        serviceWorkers: "block",
        permissions: [],
      });
    } catch (error) {
      await Promise.allSettled([browser.close(), proxy.close()]);
      throw error;
    }
    let page: Page;
    try {
      page = await context.newPage();
    } catch (error) {
      await Promise.allSettled([context.close(), browser.close(), proxy.close()]);
      throw error;
    }
    page.setDefaultTimeout(Math.min(input.timeoutMs, 30_000));
    page.setDefaultNavigationTimeout(Math.min(input.timeoutMs, 30_000));
    const session: BrowserSession = {
      request: input,
      browser,
      context,
      page,
      proxy,
      createdAt: this.#now(),
      totalBytes: 0,
      audit: [],
      auditTruncated: false,
      visitedUrls: [],
      executeQueue: Promise.resolve(),
    };
    sessionRef.current = session;
    this.#sessions.set(input.sessionId, session);
    this.#scheduleExpiry(session);
    browser.on("disconnected", () => {
      void this.close(input.sessionId).catch(() => undefined);
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (url.startsWith("https://") && !session!.visitedUrls.includes(url)) session!.visitedUrls.push(url.slice(0, 2_048));
    });
    page.on("download", (download) => {
      this.#audit(session!, "navigation", "blocked", `Download ${safeDetail(download.suggestedFilename())} was blocked.`, this.#now());
      void download.cancel();
    });
    page.on("dialog", (dialog) => {
      this.#audit(session!, "navigation", "blocked", `Dialog ${safeDetail(dialog.type())} was dismissed.`, this.#now());
      void dialog.dismiss();
    });
    context.on("page", (popup) => {
      if (popup === page) return;
      this.#audit(session!, "navigation", "blocked", "A popup window was blocked.", this.#now());
      void popup.close();
    });
    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        const url = new URL(request.url());
        if (url.protocol !== "https:" || !browserHostnameAllowed(url.hostname, input.allowedDomains)) {
          this.#audit(session!, "navigation", "blocked", `Request to ${safeDetail(url.hostname)} was outside policy.`, this.#now());
          await route.abort("blockedbyclient");
          return;
        }
        if (input.readOnly && request.method() !== "GET" && request.method() !== "HEAD") {
          this.#audit(session!, "navigation", "blocked", `${request.method()} request was blocked by read-only mode.`, this.#now());
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      } catch {
        await route.abort("blockedbyclient");
      }
    });
    const startedAt = this.#now();
    try {
      await page.goto(input.startUrl, { waitUntil: "domcontentloaded" });
      this.#audit(session, "navigation", "executed", `Opened ${new URL(input.startUrl).hostname}.`, startedAt);
      await this.#assertLive(session);
      return await this.#screenshot(session);
    } catch (error) {
      await this.close(input.sessionId);
      if (error instanceof BrowserNetworkPolicyError) throw error;
      throw new Error(`Browser navigation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async execute(sessionId: string, input: BrowserActionBatchRequest): Promise<BrowserSessionSnapshot> {
    const session = this.#sessions.get(sessionId);
    if (session === undefined) throw new Error("Browser session was not found.");
    const run = session.executeQueue
      .catch(() => undefined)
      .then(() => this.#executeSerialized(session, input));
    session.executeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async #executeSerialized(session: BrowserSession, input: BrowserActionBatchRequest): Promise<BrowserSessionSnapshot> {
    await this.#assertLive(session);
    for (const action of input.actions) {
      if (!BROWSER_ACTION_TYPES.includes(action.type) || !session.request.allowedActions.includes(action.type as BrowserActionType)) {
        this.#audit(session, action.type, "blocked", "Action is outside the block allowlist.", this.#now());
        throw new Error(`Browser action ${action.type} is not allowed.`);
      }
      const startedAt = this.#now();
      const pending = await pendingAction(session, action);
      if (pending !== undefined) {
        session.pendingAction = pending;
        this.#audit(session, action.type, "confirmation_required", `${pending.reason} Target: ${pending.target}`, startedAt);
        break;
      }
      await perform(session.page, action);
      this.#audit(session, action.type, "executed", actionDetail(action), startedAt);
      await this.#assertLive(session);
    }
    return this.#screenshot(session);
  }

  async close(sessionId: string): Promise<boolean> {
    const session = this.#sessions.get(sessionId);
    if (session === undefined) return false;
    this.#sessions.delete(sessionId);
    if (session.expiryTimer !== undefined) {
      clearTimeout(session.expiryTimer);
      session.expiryTimer = undefined;
    }
    await Promise.allSettled([session.context.close(), session.browser.close(), session.proxy.close()]);
    return true;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.#sessions.keys()].map((sessionId) => this.close(sessionId)));
  }
}
