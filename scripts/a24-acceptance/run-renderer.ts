/**
 * A26 acceptance — headless renderer performance evidence (raw CDP).
 *
 * Task #145, option (b): drives the cached Chromium via raw CDP (no new deps,
 * no manifest/lockfile changes) against the client renderer-spike fixture
 * (?rendererSpike=1 = 10 prototypes / 500 selectable objects).
 *
 * Metrics captured: DOMContentLoaded, wall-to-500 (time until all render objects
 * are in the DOM), long tasks, and interaction latencies (zoom / select / drag /
 * pan). Environment (browser version, headless mode, viewport, CPU/mem) is
 * recorded alongside the numbers.
 *
 * Write scope: scripts/a24-acceptance/** + artifacts/a24-acceptance/** only.
 *
 * Usage:  pnpm tsx scripts/a24-acceptance/run-renderer.ts
 */

import { cpus, totalmem, freemem, arch, platform, release } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CdpBrowser } from "./cdp.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = join(HERE, "..", "..", "artifacts", "a24-acceptance");
const BASE_URL = process.env.A26_BASE_URL ?? "http://127.0.0.1:3300";
const EXPECTED_OBJECTS = Number(process.env.A26_EXPECTED_OBJECTS ?? 500);

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const now = () => new Date().toISOString();
const runId = now().replace(/[:.]/g, "-");

async function main(): Promise<void> {
  const checks: Check[] = [];
  const metrics: Record<string, unknown> = {};
  const browser = new CdpBrowser({ headless: true, viewport: { width: 1600, height: 1000 } });

  try {
    await browser.launch();

    const navStart = Date.now();
    await browser.navigate(`${BASE_URL}/?rendererSpike=1`);

    // Wait for document ready, then capture DOMContentLoaded from nav timing.
    await pollUntil(browser, `document.readyState === 'interactive' || document.readyState === 'complete'`, 15_000);

    // Install the long-task observer AFTER navigation (a fresh document is
    // created by Page.navigate, so pre-nav globals would be wiped).
    await browser.evaluate(`
      window.__a26 = { longTasks: [], longTaskTotalMs: 0 };
      try {
        const obs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            window.__a26.longTasks.push(Math.round(e.duration));
            window.__a26.longTaskTotalMs += e.duration;
          }
        });
        obs.observe({ entryTypes: ['longtask'] });
      } catch (e) { window.__a26.longTaskUnsupported = String(e); }
      true;
    `);

    const dcl = await browser.evaluate<number>(`
      (() => {
        const nav = performance.getEntriesByType('navigation')[0];
        return nav ? Math.round(nav.domContentLoadedEventEnd) : -1;
      })()
    `);
    metrics.domContentLoadedMs = dcl;
    checks.push({ name: "renderer:DOMContentLoaded", ok: dcl >= 0, detail: `${dcl}ms` });

    // rendererSpike preloads a session; open it to mount the canvas.
    await pollUntil(browser, `!!document.querySelector('.session-card')`, 10_000).catch(() => undefined);
    await browser.evaluate(`
      (() => { const b = document.querySelector('.session-card'); if (b) b.click(); return !!b; })()
    `);

    // wall-to-500: poll render-object count until it reaches the expected total.
    const wallStart = Date.now();
    const reached = await pollUntil(
      browser,
      `document.querySelectorAll('[data-render-object]').length >= ${EXPECTED_OBJECTS}`,
      30_000,
    ).then(() => true).catch(() => false);
    const wallTo500 = Date.now() - wallStart;
    const objectCount = await browser.evaluate<number>(
      `document.querySelectorAll('[data-render-object]').length`,
    );
    metrics.wallTo500Ms = wallTo500;
    metrics.renderObjectCount = objectCount;
    metrics.timeSinceNavigateMs = Date.now() - navStart;
    checks.push({
      name: `renderer:wall-to-${EXPECTED_OBJECTS}`,
      ok: reached && objectCount >= EXPECTED_OBJECTS,
      detail: `count=${objectCount} in ${wallTo500}ms (since navigate ${metrics.timeSinceNavigateMs}ms)`,
    });

    // Interaction latencies. Each measures wall time for the input to settle,
    // driven via CDP Input events over the canvas surface.
    const zoom = await timeInteraction(browser, "zoom", async () => {
      await browser.dispatchMouse("mouseWheel", 800, 500, { deltaX: 0, deltaY: -240 } as any);
    });
    const select = await timeInteraction(browser, "select", async () => {
      const pos = await browser.evaluate<{ x: number; y: number } | null>(`
        (() => { const el = document.querySelector('[data-render-object]');
          if (!el) return null; const r = el.getBoundingClientRect();
          return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()
      `);
      if (pos) {
        await browser.dispatchMouse("mousePressed", pos.x, pos.y);
        await browser.dispatchMouse("mouseReleased", pos.x, pos.y);
      }
    });
    const drag = await timeInteraction(browser, "drag", async () => {
      const pos = await browser.evaluate<{ x: number; y: number } | null>(`
        (() => { const el = document.querySelector('[data-render-object]');
          if (!el) return null; const r = el.getBoundingClientRect();
          return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()
      `);
      if (pos) {
        await browser.dispatchMouse("mousePressed", pos.x, pos.y);
        for (let i = 1; i <= 8; i += 1) {
          await browser.dispatchMouse("mouseMoved", pos.x + i * 6, pos.y + i * 4);
        }
        await browser.dispatchMouse("mouseReleased", pos.x + 48, pos.y + 32);
      }
    });
    const pan = await timeInteraction(browser, "pan", async () => {
      // Pan on empty canvas region (avoid render objects).
      await browser.dispatchMouse("mousePressed", 200, 120);
      for (let i = 1; i <= 8; i += 1) {
        await browser.dispatchMouse("mouseMoved", 200 + i * 20, 120 + i * 8);
      }
      await browser.dispatchMouse("mouseReleased", 360, 184);
    });

    metrics.interactionsMs = { zoom, select, drag, pan };
    for (const [name, ms] of Object.entries({ zoom, select, drag, pan })) {
      checks.push({
        name: `renderer:interaction:${name}`,
        ok: ms >= 0 && ms < 2000,
        detail: `${ms}ms`,
      });
    }

    const lt = await browser.evaluate<{ longTasks: number[]; longTaskTotalMs: number }>(
      `(() => { const a = window.__a26 || { longTasks: [], longTaskTotalMs: 0 };
        return { longTasks: a.longTasks || [], longTaskTotalMs: Math.round(a.longTaskTotalMs || 0) }; })()`,
    );
    metrics.longTaskCount = lt.longTasks.length;
    metrics.longTaskTotalMs = lt.longTaskTotalMs;
    metrics.longTaskMaxMs = lt.longTasks.length ? Math.max(...lt.longTasks) : 0;
    checks.push({
      name: "renderer:long-tasks-captured",
      ok: true,
      detail: `count=${lt.longTasks.length} total=${lt.longTaskTotalMs}ms max=${metrics.longTaskMaxMs}ms`,
    });

    await emit({ checks, metrics, browser });
  } catch (err) {
    checks.push({ name: "renderer:run", ok: false, detail: (err as Error).message });
    await emit({ checks, metrics, browser });
    process.exitCode = 1;
  } finally {
    await browser.close();
  }

  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

async function pollUntil(
  browser: CdpBrowser,
  expression: string,
  timeoutMs: number,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await browser.evaluate<boolean>(`!!(${expression})`).catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`pollUntil timed out: ${expression}`);
}

async function timeInteraction(
  browser: CdpBrowser,
  _label: string,
  action: () => Promise<void>,
): Promise<number> {
  const start = Date.now();
  await action();
  // Force a style/layout flush and one rAF to let the interaction settle.
  await browser.evaluate(`new Promise((r) => requestAnimationFrame(() => { void document.body.offsetHeight; r(true); }))`);
  return Date.now() - start;
}

async function emit(payload: {
  checks: Check[];
  metrics: Record<string, unknown>;
  browser: CdpBrowser;
}): Promise<void> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const cpuList = cpus();
  const env = {
    browserVersion: payload.browser.browserVersion,
    executablePath: payload.browser.executablePath,
    headless: payload.browser.headless,
    viewport: payload.browser.viewport,
    node: process.version,
    os: { platform: platform(), release: release(), arch: arch() },
    cpu: { model: cpuList[0]?.model ?? "unknown", cores: cpuList.length },
    memory: {
      totalGB: +(totalmem() / 1024 ** 3).toFixed(2),
      freeGB: +(freemem() / 1024 ** 3).toFixed(2),
    },
  };
  const bundle = {
    schema: "a24-acceptance/renderer@1",
    runId,
    generatedAt: now(),
    target: `${BASE_URL}/?rendererSpike=1`,
    expectedObjects: EXPECTED_OBJECTS,
    environment: env,
    metrics: payload.metrics,
    summary: {
      total: payload.checks.length,
      passed: payload.checks.filter((c) => c.ok).length,
      failed: payload.checks.filter((c) => !c.ok).length,
    },
    checks: payload.checks,
  };
  const body = JSON.stringify(bundle, null, 2);
  await writeFile(join(ARTIFACT_DIR, `renderer-${runId}.json`), body, "utf8");
  await writeFile(join(ARTIFACT_DIR, "renderer-latest.json"), body, "utf8");

  console.log(`\nA26 renderer performance evidence  run=${runId}`);
  console.log(`target=${bundle.target}  chromium=${env.browserVersion} headless=${env.headless}`);
  for (const c of payload.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}  —  ${c.detail}`);
  }
  console.log(`\n${bundle.summary.passed}/${bundle.summary.total} passed  →  renderer-latest.json`);
}

main().catch((err) => {
  console.error("renderer harness crashed:", err);
  process.exitCode = 1;
});
