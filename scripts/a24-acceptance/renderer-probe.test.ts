import assert from "node:assert/strict";
import test from "node:test";

import { CdpBrowser } from "./cdp.ts";
import { RENDERER_PERFORMANCE_PROBE_SCRIPT } from "./renderer-probe.ts";

interface ProbeResult {
  marker: string;
  inputAt?: number;
  feedbackAt?: number;
  endedAt: number;
  eventTimes: Array<{ type: string; timeStamp: number }>;
  frameTimestampsMs: number[];
  feedbackVerified: boolean;
  feedbackChanged: boolean;
  initialFeedback: boolean;
  finalFeedback: boolean;
}

async function withFixture(
  options: { selectOnInput: boolean; frameDelayMs?: number },
  action: (browser: CdpBrowser) => Promise<void>,
): Promise<void> {
  const browser = new CdpBrowser({ viewport: { width: 400, height: 300 } });
  const html = '<!doctype html><style>[data-render-object]{position:absolute;left:40px;top:40px;width:160px;height:100px;background:#eee}.selected{outline:2px solid teal}</style><div data-render-object="target">Canvas object</div>';
  try {
    await browser.launch();
    await Promise.all([
      browser.waitForEvent("Page.loadEventFired", { timeoutMs: 5_000 }),
      browser.navigate(`data:text/html,${encodeURIComponent(html)}`),
    ]);
    await browser.evaluate(`(() => {
      const nativeRequest = requestAnimationFrame.bind(window);
      const nativeCancel = cancelAnimationFrame.bind(window);
      const delay = ${options.frameDelayMs ?? 0};
      const pending = new Map();
      let enabled = delay === 0;
      let nextId = 0;
      window.__probeTestDeliveries = [];
      const schedule = (id, item) => {
        if (!enabled) return;
        item.timer = setTimeout(() => {
          item.frame = nativeRequest((time) => {
            pending.delete(id);
            window.__probeTestDeliveries.push(time);
            item.callback(time);
          });
        }, delay);
      };
      window.requestAnimationFrame = (callback) => {
        const id = ++nextId;
        const item = { callback };
        pending.set(id, item);
        schedule(id, item);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        const item = pending.get(id);
        if (!item) return;
        clearTimeout(item.timer);
        if (item.frame !== undefined) nativeCancel(item.frame);
        pending.delete(id);
      };
      window.__probePendingFrames = () => pending.size;
      window.__releaseProbeFrames = () => {
        if (enabled) return;
        enabled = true;
        for (const [id, item] of pending) schedule(id, item);
      };
      if (${options.selectOnInput}) document.querySelector('[data-render-object]').addEventListener('pointerdown', (event) => event.currentTarget.classList.add('selected'));
      return true;
    })()`);
    await browser.evaluate(RENDERER_PERFORMANCE_PROBE_SCRIPT);
    await action(browser);
  } finally {
    await browser.close();
  }
}

async function select(browser: CdpBrowser, marker: string): Promise<void> {
  await browser.evaluate(`window.__canvasPerfStart(${JSON.stringify(marker)}, { kind: 'selection', objectId: 'target', eventType: 'pointerdown' })`);
  await browser.dispatchMouse("mousePressed", 80, 80);
  await browser.dispatchMouse("mouseReleased", 80, 80);
}

async function verifyMarks(browser: CdpBrowser, result: ProbeResult): Promise<void> {
  const marks = await browser.evaluate<Array<{ name: string; startTime: number }>>("performance.getEntriesByType('mark').map(({ name, startTime }) => ({ name, startTime }))");
  assert.equal(marks.find((mark) => mark.name === `${result.marker}:input`)?.startTime, result.eventTimes[0]?.timeStamp);
  assert.equal(marks.find((mark) => mark.name === `${result.marker}:feedback`)?.startTime, result.feedbackAt);
  assert.equal(result.inputAt, result.eventTimes[0]?.timeStamp);
  assert.ok(result.feedbackAt !== undefined && result.frameTimestampsMs.indexOf(result.feedbackAt) >= 1);
}

test("renderer probe waits beyond the 100ms dwell for delayed two-frame visual feedback", { timeout: 30_000 }, async () => {
  await withFixture({ selectOnInput: true, frameDelayMs: 200 }, async (browser) => {
    await select(browser, "canvas-perf:delayed:select:01");
    await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
    const before = await browser.evaluate<{ changed: boolean; selected: boolean; feedbackAt?: number; frames: number }>("({ changed: __canvasPerfSample.feedbackChanged, selected: __canvasPerfSample.readFeedback(), feedbackAt: __canvasPerfSample.feedbackAt, frames: __canvasPerfSample.frameTimestampsMs.length })");
    assert.equal(before.changed, true);
    assert.equal(before.selected, true);
    assert.equal(before.feedbackAt, undefined);
    assert.equal(before.frames, 0);

    await browser.evaluate("window.__releaseProbeFrames()");
    const result = await browser.evaluate<ProbeResult>("window.__canvasPerfStop()");
    assert.equal(result.feedbackVerified, true);
    assert.equal(result.initialFeedback, false);
    assert.equal(result.finalFeedback, true);
    assert.ok(result.feedbackAt! - result.inputAt! >= 400, "The actual delayed response must remain visible in the timing result");
    await verifyMarks(browser, result);
    assert.equal(await browser.evaluate("window.__probePendingFrames()"), 0);
  });
});

test("renderer probe reports unchanged feedback as unverified and cleans up after its deadline", { timeout: 30_000 }, async () => {
  await withFixture({ selectOnInput: false }, async (browser) => {
    await select(browser, "canvas-perf:unchanged:select:01");
    const result = await browser.evaluate<ProbeResult>("window.__probeStopStartedAt = performance.now(); window.__canvasPerfStop(100)");
    const stopStartedAt = await browser.evaluate<number>("window.__probeStopStartedAt");
    assert.ok(result.endedAt - stopStartedAt >= 95, "Unchanged feedback must be observed through its collection deadline");
    assert.equal(result.feedbackVerified, false);
    assert.equal(result.feedbackChanged, false);
    assert.equal(result.feedbackAt, undefined);
    assert.equal(result.initialFeedback, false);
    assert.equal(result.finalFeedback, false);
    assert.equal(result.eventTimes.length, 1);
    assert.equal(await browser.evaluate("window.__probePendingFrames()"), 0);
    const after = await browser.evaluate<{ active: boolean; events: number; frames: number; changed: boolean }>(`(async () => {
      document.querySelector('[data-render-object]').classList.add('selected');
      window.dispatchEvent(new PointerEvent('pointerdown'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { active: __canvasPerfSample.active, events: __canvasPerfSample.eventTimes.length, frames: __canvasPerfSample.frameTimestampsMs.length, changed: __canvasPerfSample.feedbackChanged };
    })()`);
    assert.deepEqual(after, { active: false, events: result.eventTimes.length, frames: result.frameTimestampsMs.length, changed: false });
    assert.equal(await browser.evaluate("performance.getEntriesByName('canvas-perf:unchanged:select:01:feedback').length"), 0);
  });
});

test("renderer probe keeps native input and feedback timestamps for ordinary selection", { timeout: 30_000 }, async () => {
  await withFixture({ selectOnInput: true }, async (browser) => {
    await select(browser, "canvas-perf:ordinary:select:01");
    const result = await browser.evaluate<ProbeResult>("window.__canvasPerfStop()");
    assert.equal(result.feedbackVerified, true);
    assert.equal(result.feedbackChanged, true);
    assert.equal(result.eventTimes.length, 1);
    assert.ok(result.feedbackAt! >= result.inputAt!);
    assert.ok(result.endedAt >= result.feedbackAt!);
    await verifyMarks(browser, result);
    assert.equal(await browser.evaluate("window.__probePendingFrames()"), 0);
  });
});
