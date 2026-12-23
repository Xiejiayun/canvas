import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";

import { createCanvasSessionDiagnostics, observeCanvasSessionLoads, type CanvasSessionLoads } from "../test-support/canvas-session-diagnostics.js";
import { CdpBrowser } from "./cdp.ts";

function profileDirectory(browser: CdpBrowser): string {
  const argument = browser.launchArgs.find((value) => value.startsWith("--user-data-dir="));
  assert.ok(argument);
  return argument.slice("--user-data-dir=".length);
}

test("CDP event waits support cancellation and reload rejects when disconnected", async () => {
  const browser = new CdpBrowser();
  const controller = new AbortController();
  const event = browser.waitForEvent("Page.loadEventFired", { signal: controller.signal });
  controller.abort();
  await assert.rejects(event, /CDP event canceled: Page.loadEventFired/u);
  await assert.rejects(browser.waitForEvent("Page.loadEventFired", { signal: controller.signal }), /CDP event canceled/u);
  await assert.rejects(browser.reload(), /CDP not connected/u);
});

test("CDP dynamic ports keep concurrent browser instances isolated", { timeout: 30_000 }, async () => {
  const first = new CdpBrowser(), second = new CdpBrowser();
  try {
    await Promise.all([first.launch(), second.launch()]);
    assert.ok(first.launchArgs.includes("--remote-debugging-port=0"));
    assert.ok(second.launchArgs.includes("--remote-debugging-port=0"));
    assert.notEqual(profileDirectory(first), profileDirectory(second));
    assert.equal(await first.evaluate("location.href"), "about:blank");
    assert.equal(await second.evaluate("location.href"), "about:blank");
    await first.evaluate("window.instanceOwner = 'first'");
    await second.evaluate("window.instanceOwner = 'second'");
    assert.equal(await first.evaluate("window.instanceOwner"), "first");
    assert.equal(await second.evaluate("window.instanceOwner"), "second");
    const owner = await first.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "window.instanceOwner" }, first.pageSessionId);
    assert.equal(owner.result.value, "first");
    const screenshot = await first.captureScreenshot();
    assert.deepEqual(screenshot.subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"));
    const closing = first.close();
    await assert.rejects(first.launch(), /already launched or awaiting cleanup/u);
    await Promise.all([closing, first.close()]);
    await assert.rejects(first.captureScreenshot(), /CDP page not connected/u);
    assert.equal(existsSync(profileDirectory(first)), false);
    assert.equal(await second.evaluate("window.instanceOwner"), "second");
  } finally { await Promise.all([first.close(), second.close()]); }
  assert.equal(existsSync(profileDirectory(second)), false);
});

test("CDP never probes a foreign service on an occupied explicit port and cleans up failed startup", { timeout: 15_000 }, async () => {
  let requests = 0;
  const servers = [createServer(), createServer()];
  for (const server of servers) {
    server.on("request", (_request, response) => {
      requests += 1;
      response.writeHead(503);
      response.flushHeaders(); // A response without an end must never retain a CDP HTTP request.
    });
    server.on("upgrade", (_request, socket) => { requests += 1; socket.destroy(); });
  }
  let browser: CdpBrowser | undefined;
  let port = 0;
  try {
    // Bind each loopback address: Windows can allow an address-specific listener
    // alongside a wildcard listener, and Chromium may fall back to IPv6.
    servers[0]!.listen(0, "127.0.0.1");
    await once(servers[0]!, "listening");
    const address = servers[0]!.address();
    assert.ok(address !== null && typeof address !== "string");
    port = address.port;
    servers[1]!.listen({ port, host: "::1", ipv6Only: true });
    await once(servers[1]!, "listening");
    browser = new CdpBrowser({ port, startupTimeoutMs: 1_500 });
    await assert.rejects(browser.launch(), /Chromium startup timed out|Chromium exited/u);
    assert.equal(requests, 0, "Only this browser's own stderr can authorize a CDP connection");
    assert.equal(existsSync(profileDirectory(browser)), false, "launch() cleans up without requiring a caller's finally");
    await browser.close();
  } finally {
    await browser?.close();
    await Promise.all(servers.map((server) => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    }));
  }
  const explicitBrowser = new CdpBrowser({ port });
  try {
    await explicitBrowser.launch();
    assert.ok(explicitBrowser.launchArgs.includes(`--remote-debugging-port=${port}`));
    assert.equal(await explicitBrowser.evaluate("6 * 7"), 42, "An available explicit port still connects to its own browser");
  } finally { await explicitBrowser.close(); }
});

test("CDP reports early process exit with stderr and removes its temporary profile", { timeout: 15_000 }, async () => {
  const previous = process.env.A26_CHROMIUM_PATH;
  let browser: CdpBrowser;
  try {
    // Node rejects Chromium's command-line flags, providing a real failed child process.
    process.env.A26_CHROMIUM_PATH = process.execPath;
    browser = new CdpBrowser({ startupTimeoutMs: 5_000 });
  } finally {
    if (previous === undefined) delete process.env.A26_CHROMIUM_PATH;
    else process.env.A26_CHROMIUM_PATH = previous;
  }
  try {
    await assert.rejects(browser.launch(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Chromium exited \(code/u);
      assert.match(error.message, /bad option.*remote-debugging-port/u);
      return true;
    });
    assert.equal(existsSync(profileDirectory(browser)), false);
  } finally { await browser.close(); }
});

test("CDP rejects a spawn error without waiting for a nonexistent child and cleans up", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-cdp-missing-executable-"));
  const executable = join(directory, "removed-chromium.exe");
  const previous = process.env.A26_CHROMIUM_PATH;
  let browser: CdpBrowser | undefined;
  try {
    await writeFile(executable, "Owned executable-path fixture");
    try {
      process.env.A26_CHROMIUM_PATH = executable;
      browser = new CdpBrowser({ startupTimeoutMs: 5_000 });
    } finally {
      if (previous === undefined) delete process.env.A26_CHROMIUM_PATH;
      else process.env.A26_CHROMIUM_PATH = previous;
    }
    await unlink(executable);
    await assert.rejects(browser.launch(), /Chromium failed to start:.*ENOENT/u);
    assert.equal(existsSync(profileDirectory(browser)), false);
  } finally {
    await browser?.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("CDP navigation confirms beforeunload when replacing an edited fixture", { timeout: 30_000 }, async () => {
  const browser = new CdpBrowser();
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(request.url === "/next"
      ? "<!doctype html><title>Next fixture</title>"
      : `<!doctype html><title>Initial fixture</title><button style="width:200px;height:60px">Edit fixture</button>
        <script>document.querySelector('button').onclick = () => {
          document.title = 'Edited fixture';
          window.addEventListener('beforeunload', (event) => {
            event.preventDefault();
            event.returnValue = '';
          });
        };</script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await browser.launch();
    await Promise.all([
      browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }),
      browser.navigate(origin),
    ]);
    await browser.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await browser.evaluate("document.title"), "Initial fixture");
    await browser.dispatchMouse("mouseMoved", 80, 30, { buttons: 0 });
    await browser.dispatchMouse("mousePressed", 80, 30);
    await browser.dispatchMouse("mouseReleased", 80, 30);
    await browser.evaluate("new Promise(requestAnimationFrame)");
    assert.equal(await browser.evaluate("document.title"), "Edited fixture");
    assert.equal(await browser.evaluate("navigator.userActivation.hasBeenActive"), true);

    const dialog = browser.waitForEvent<{ type: string }>("Page.javascriptDialogOpening", { timeoutMs: 5_000 });
    await Promise.all([
      browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }),
      browser.navigate(`${origin}/next`),
      dialog.then((event) => assert.equal(event.type, "beforeunload")),
    ]);
    assert.equal(await browser.evaluate("document.title"), "Next fixture");
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("CDP reload waits for the replacement document even when the old DOM matches", { timeout: 30_000 }, async (t) => {
  const browser = new CdpBrowser();
  const requested = Promise.withResolvers<void>();
  const responseGate = Promise.withResolvers<void>();
  const acknowledged = Promise.withResolvers<void>();
  const send = browser.send.bind(browser);
  t.mock.method(browser, "send", async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const result = await send(method, params, sessionId);
    if (method === "Page.reload") acknowledged.resolve();
    return result;
  });
  t.signal.addEventListener("abort", () => responseGate.resolve(), { once: true });
  let documents = 0;
  let reloaded = false;
  let reload: Promise<void> | undefined;
  const server = createServer((request, response) => {
    if (request.url !== "/") { response.writeHead(404).end(); return; }
    documents += 1;
    const generation = documents;
    const respond = () => {
      response.setHeader("Content-Type", "text/html");
      response.setHeader("Cache-Control", "no-store");
      response.end(`<!doctype html><title>Generation ${generation}</title><p>Saved Canvas text</p>`);
    };
    if (generation === 1) respond();
    else {
      requested.resolve();
      void responseGate.promise.then(respond);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  try {
    await browser.launch();
    await Promise.all([
      browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }),
      browser.navigate(`http://127.0.0.1:${address.port}`),
    ]);
    await browser.evaluate("window.oldDocumentMarker = true");
    assert.deepEqual(await browser.evaluate(`({
      oldDocument: window.oldDocumentMarker,
      savedText: document.querySelector('p')?.textContent,
      title: document.title
    })`), { oldDocument: true, savedText: "Saved Canvas text", title: "Generation 1" });
    reload = browser.reload().then(() => { reloaded = true; });
    const handshake = Promise.all([requested.promise, acknowledged.promise]);
    // Surface reload failure even if no request arrives, and observe rejection
    // immediately so failed assertions can still clean up pending navigation.
    await Promise.race([handshake, reload.then(() => handshake)]);
    // Page commands can block during navigation. A browser-level round-trip
    // drains the reload acknowledgment without waiting on the new document.
    await browser.send("Browser.getVersion");
    assert.equal(reloaded, false, "The reload command acknowledgment is not a loaded document");

    responseGate.resolve();
    await reload;
    assert.equal(documents, 2);
    assert.deepEqual(await browser.evaluate(`({
      oldDocument: 'oldDocumentMarker' in window,
      savedText: document.querySelector('p')?.textContent,
      title: document.title,
      readyState: document.readyState
    })`), { oldDocument: false, savedText: "Saved Canvas text", title: "Generation 2", readyState: "complete" });
  } finally {
    responseGate.resolve();
    await browser.close();
    if (reload) await Promise.allSettled([reload]);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function sessionLoadDetails({ at, ...details }: CanvasSessionLoads[number]) {
  assert.ok(Number.isFinite(Date.parse(at)));
  return details;
}

test("canvas sessions distinguish workspace load failures without retaining script URLs or console details", { timeout: 30_000 }, async () => {
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<script src="/private.js"></script><img src="/private.png"><iframe src="/frame"></iframe>
        <script>console.error("private console", new Error("private message"))</script>`);
    } else if (request.url === "/frame") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<script src="/child.js"></script><script>console.error("Canvas could not load 工作台.", new Error("child"))</script>`);
    } else if (request.url?.endsWith("?private-abort")) {
      response.destroy();
    } else if (request.url?.endsWith("?private-eval")) {
      response.setHeader("Content-Type", "text/javascript");
      response.end('throw new RangeError("private message")');
    } else {
      response.writeHead(request.url?.endsWith("?private-http") ? 503 : 404).end("private response");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const diagnostics = createCanvasSessionDiagnostics(origin);
  const browser = new CdpBrowser({ onPageEvent: diagnostics.onPageEvent });
  try {
    await browser.launch();
    await browser.send("Network.enable", {}, browser.pageSessionId);
    await Promise.all([browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }), browser.navigate(origin)]);
    await browser.evaluate(`(async () => {
      for (const mode of ["http", "abort", "eval"]) {
        try { await import(location.origin + "/src/client/WorkspaceShell.tsx?private-" + mode); }
        catch (error) { console.error("Canvas could not load 工作台.", error); }
      }
    })()`);
    const events = diagnostics.events.map(sessionLoadDetails);
    assert.deepEqual(events.filter(event => "status" in event), [
      { script: "other", status: 404 }, { script: "workspace", status: 503 }, { script: "workspace", status: 200 },
    ]);
    const failures = events.filter(event => "failure" in event);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.script, "workspace");
    assert.match(failures[0]?.failure ?? "", /^net::ERR_[A-Z0-9_]+$/u);
    assert.deepEqual(events.filter(event => "workspaceError" in event), [
      { workspaceError: "TypeError" }, { workspaceError: "TypeError" }, { workspaceError: "RangeError" },
    ]);
    assert.doesNotMatch(JSON.stringify(diagnostics.events), /private|127\.0\.0\.1|child/u);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Playwright recovery diagnostics follow reloads and keep fresh pages separate", { timeout: 30_000 }, async context => {
  const browser = await chromium.launch({ executablePath: process.env.A26_CHROMIUM_PATH ?? process.env.BROWSER_EXECUTABLE_PATH });
  context.after(() => browser.close());
  const origin = "http://127.0.0.1:3000";
  const openPage = async () => {
    const page = await browser.newPage();
    const events = await observeCanvasSessionLoads(page, origin);
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<title>Recovery</title>" });
      return route.fulfill({ status: url.search === "?private" ? 503 : 200, contentType: "text/javascript", body: "export default 1" });
    });
    await page.goto(origin);
    await page.evaluate(`import("/src/client/WorkspaceShell.tsx").then(() => undefined)`);
    return { page, events };
  };
  const initial = await openPage();
  await initial.page.reload();
  await initial.page.evaluate(`import("/src/client/WorkspaceShell.tsx?private").catch(error => console.error("Canvas could not load 工作台.", error))`);
  await initial.page.close();
  const fresh = await openPage();
  assert.deepEqual(initial.events.map(sessionLoadDetails), [
    { script: "workspace", status: 200 }, { script: "workspace", status: 503 }, { workspaceError: "TypeError" },
  ]);
  assert.deepEqual(fresh.events.map(sessionLoadDetails), [{ script: "workspace", status: 200 }]);
  assert.doesNotMatch(JSON.stringify(initial.events), /private|127\.0\.0\.1/u);
});

test("CDP evaluation retains exception descriptions, stacks, and primitive values", { timeout: 30_000 }, async () => {
  const browser = new CdpBrowser();
  try {
    await browser.launch();
    await assert.rejects(browser.evaluate("(() => { throw new TypeError('missing Back to sessions button'); })()"), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /page eval failed: Uncaught/u);
      assert.match(error.message, /TypeError: missing Back to sessions button/u);
      assert.match(error.message, /at <anonymous>/u);
      return true;
    });
    for (const [expression, detail] of [
      ["'primitive failure'", "primitive failure"],
      ["0", "0"],
      ["false", "false"],
      ["null", "null"],
      ["undefined", "undefined"],
      ["42n", "42n"],
    ]) {
      await assert.rejects(browser.evaluate(`(() => { throw ${expression}; })()`), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, `page eval failed: Uncaught\n${detail}`);
        return true;
      });
    }
  } finally { await browser.close(); }
});
