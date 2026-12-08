import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { chromium, type Browser } from "playwright";

import { PlaywrightBrowserSessionManager } from "../src/session-manager.js";

class FakeEventTarget extends EventEmitter {}

function createFakeBrowser(options: {
  onClick?: () => Promise<void>;
  onClose?: () => void;
  onEmitDialog?: (emit: (dialog: { type(): string; dismiss(): Promise<void> }) => void) => void;
} = {}) {
  const page = new FakeEventTarget() as FakeEventTarget & {
    url: () => string;
    title: () => Promise<string>;
    setDefaultTimeout: () => void;
    setDefaultNavigationTimeout: () => void;
    mainFrame: () => object;
    goto: () => Promise<void>;
    screenshot: () => Promise<Buffer>;
    evaluate: () => Promise<unknown>;
    mouse: { click: () => Promise<void>; dblclick: () => Promise<void>; move: () => Promise<void>; down: () => Promise<void>; up: () => Promise<void>; wheel: () => Promise<void> };
    keyboard: { type: () => Promise<void>; press: () => Promise<void> };
    waitForTimeout: () => Promise<void>;
  };
  const mainFrame = {};
  page.url = () => "https://example.com/";
  page.title = async () => "Example";
  page.setDefaultTimeout = () => undefined;
  page.setDefaultNavigationTimeout = () => undefined;
  page.mainFrame = () => mainFrame;
  page.goto = async () => undefined;
  page.screenshot = async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  page.evaluate = async () => ({ text: "", tag: "div", type: "", role: "", inForm: false, href: "" });
  page.mouse = {
    click: async () => { await options.onClick?.(); },
    dblclick: async () => undefined,
    move: async () => undefined,
    down: async () => undefined,
    up: async () => undefined,
    wheel: async () => undefined,
  };
  page.keyboard = { type: async () => undefined, press: async () => undefined };
  page.waitForTimeout = async () => undefined;

  const context = new FakeEventTarget() as FakeEventTarget & {
    newPage: () => Promise<typeof page>;
    route: () => Promise<void>;
    close: () => Promise<void>;
  };
  context.newPage = async () => page;
  context.route = async () => undefined;
  context.close = async () => undefined;

  const browser = new FakeEventTarget() as FakeEventTarget & {
    newContext: () => Promise<typeof context>;
    close: () => Promise<void>;
  };
  browser.newContext = async () => context;
  browser.close = async () => { options.onClose?.(); };

  options.onEmitDialog?.((dialog) => { page.emit("dialog", dialog); });
  return { browser: browser as unknown as Browser, page };
}

function sessionRequest(sessionId: string, timeoutMs = 5_000) {
  return {
    sessionId,
    startUrl: "https://example.com/",
    allowedDomains: ["example.com"],
    allowedActions: ["screenshot", "click"] as Array<"screenshot" | "click">,
    readOnly: true,
    maxScreenshotBytes: 1_000_000,
    maxTotalBytes: 5_000_000,
    timeoutMs,
  };
}

test("session manager caps audit events inside event listeners without uncaught exceptions, sweeps expired sessions, and serializes execute()", async (t) => {
  let now = 1_000;
  let closedBrowsers = 0;
  let emitDialog: ((dialog: { type(): string; dismiss(): Promise<void> }) => void) | undefined;
  const order: string[] = [];
  let releaseFirstClick!: () => void;
  const firstClickGate = new Promise<void>((resolve) => { releaseFirstClick = resolve; });
  let clickCount = 0;

  t.mock.method(chromium, "launch", async () => {
    const fake = createFakeBrowser({
      onClose: () => { closedBrowsers += 1; },
      onEmitDialog: (emitter) => { emitDialog = emitter; },
      onClick: async () => {
        clickCount += 1;
        const current = clickCount;
        order.push(`start-${current}`);
        if (current === 1) await firstClickGate;
        order.push(`end-${current}`);
      },
    });
    return fake.browser;
  });

  const manager = new PlaywrightBrowserSessionManager({
    maximumSessions: 1,
    allowPrivateNetwork: false,
    now: () => now,
  });

  try {
    await manager.create(sessionRequest("s1", 10_000));

    // Concurrent execute() calls must serialize rather than racing on the Playwright page.
    const first = manager.execute("s1", { actions: [{ type: "click", x: 10, y: 10, button: "left" }] });
    const second = manager.execute("s1", { actions: [{ type: "click", x: 20, y: 20, button: "left" }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(order, ["start-1"]);
    releaseFirstClick();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2"]);

    // Firing >500 events inside a page listener must NOT throw synchronously (no uncaughtException crash).
    assert.ok(emitDialog !== undefined);
    assert.doesNotThrow(() => {
      for (let i = 0; i < 600; i += 1) {
        emitDialog!({ type: () => "alert", dismiss: async () => undefined });
      }
    });
    await assert.rejects(
      manager.execute("s1", { actions: [{ type: "screenshot" }] }),
      /audit event budget/u,
    );
    assert.equal(closedBrowsers, 1);

    // Sweeping expired sessions before maximumSessions check frees the slot cleanly.
    await manager.create(sessionRequest("s2", 500));
    now += 1_000;
    await manager.create(sessionRequest("s3", 500));
    assert.equal(closedBrowsers, 2);

    // Expired session checked in execute() is also closed automatically.
    now += 1_000;
    await assert.rejects(
      manager.execute("s3", { actions: [{ type: "screenshot" }] }),
      /timeoutMs/u,
    );
    assert.equal(closedBrowsers, 3);
  } finally {
    await manager.closeAll();
  }
});
