import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { CdpBrowser } from "./cdp.ts";

function profileDirectory(browser: CdpBrowser): string {
  const argument = browser.launchArgs.find((value) => value.startsWith("--user-data-dir="));
  assert.ok(argument);
  return argument.slice("--user-data-dir=".length);
}

test("CDP dynamic ports keep concurrent browser instances isolated", { timeout: 30_000 }, async () => {
  const first = new CdpBrowser(), second = new CdpBrowser();
  try {
    await Promise.all([first.launch(), second.launch()]);
    assert.ok(first.launchArgs.includes("--remote-debugging-port=0"));
    assert.ok(second.launchArgs.includes("--remote-debugging-port=0"));
    assert.notEqual(profileDirectory(first), profileDirectory(second));
    await first.evaluate("window.instanceOwner = 'first'");
    await second.evaluate("window.instanceOwner = 'second'");
    assert.equal(await first.evaluate("window.instanceOwner"), "first");
    assert.equal(await second.evaluate("window.instanceOwner"), "second");
    const closing = first.close();
    await assert.rejects(first.launch(), /already launched or awaiting cleanup/u);
    await Promise.all([closing, first.close()]);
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
