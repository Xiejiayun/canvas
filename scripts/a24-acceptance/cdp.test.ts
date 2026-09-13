import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import { CdpBrowser } from "./cdp.ts";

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
