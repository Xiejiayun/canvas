import assert from "node:assert/strict";
import test from "node:test";

import { CdpBrowser } from "./cdp.ts";
import { waitForRendererReadiness } from "./renderer-readiness.ts";

async function withFixture(action: (browser: CdpBrowser) => Promise<void>): Promise<void> {
  const browser = new CdpBrowser({ viewport: { width: 400, height: 300 } });
  const html = `<div class="infinite-canvas"><span hidden data-canvas-initialized="false" data-canvas-virtualization-enabled="true"></span>
    <div class="react-flow" style="width:400px;height:300px"><div class="react-flow__viewport" style="transform:translate(0px,0px) scale(1)">
      <div class="react-flow__node" data-id="spike:mobile:1"><span data-render-object="near"></span></div>
      <div class="react-flow__node" data-id="spike:web:3"><span data-render-object="far"></span></div>
    </div></div></div>`;
  try {
    await browser.launch();
    await Promise.all([
      browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }),
      browser.navigate(`data:text/html,${encodeURIComponent(html)}`),
    ]);
    await browser.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await action(browser);
  } finally { await browser.close(); }
}

test("renderer readiness waits for delayed measurement beyond the old 500ms sleep", { timeout: 30_000 }, async () => {
  await withFixture(async (browser) => {
    await browser.evaluate(`setTimeout(() => {
      document.querySelector('[data-canvas-initialized]').setAttribute('data-canvas-initialized', 'true');
      document.querySelector('[data-id="spike:web:3"]').remove();
    }, 800)`);
    const readiness = await waitForRendererReadiness(browser, 3_000);
    assert.equal(readiness.initialized, true);
    assert.equal(readiness.nearPrototypeMounted, true);
    assert.equal(readiness.farPrototypeMounted, false);
    assert.ok(readiness.waitedMs >= 700);
  });
});

test("renderer readiness does not hide a real offscreen virtualization failure", { timeout: 30_000 }, async () => {
  await withFixture(async (browser) => {
    await browser.evaluate("document.querySelector('[data-canvas-initialized]').setAttribute('data-canvas-initialized', 'true')");
    await browser.evaluate("document.querySelector('[data-canvas-virtualization-enabled]').setAttribute('data-canvas-virtualization-enabled', 'false')");
    const readiness = await waitForRendererReadiness(browser);
    assert.equal(readiness.initialized, true);
    assert.equal(readiness.virtualizationEnabled, false);
    assert.equal(readiness.farPrototypeMounted, true);
    assert.equal(readiness.flowNodes, 2);
    assert.equal(readiness.nearPrototypeMounted && !readiness.farPrototypeMounted, false);
  });
});

test("renderer readiness waits through viewport fitting after node measurement", { timeout: 30_000 }, async () => {
  await withFixture(async (browser) => {
    await browser.evaluate(`(() => {
      document.querySelector('[data-canvas-initialized]').setAttribute('data-canvas-initialized', 'true');
      let frames = 0;
      const fit = () => {
        document.querySelector('.react-flow__viewport').style.transform = 'translate(' + (++frames) + 'px,0px) scale(1)';
        if (frames < 10) requestAnimationFrame(fit);
      };
      requestAnimationFrame(fit);
    })()`);
    const readiness = await waitForRendererReadiness(browser);
    assert.match(readiness.viewportTransform, /translate\(10px/);
  });
});

test("renderer readiness times out with the last observed initialization state", { timeout: 30_000 }, async () => {
  await withFixture(async (browser) => {
    await assert.rejects(waitForRendererReadiness(browser, 100), /Canvas initialization did not settle.*"initialized":false.*"farPrototypeMounted":true/);
    assert.equal(await browser.evaluate("document.querySelectorAll('.react-flow__node').length"), 2);
  });
});
