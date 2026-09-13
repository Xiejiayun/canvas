/**
 * Canvas 10-prototype / 500-object performance evidence.
 *
 * Local and GitHub-hosted runs default to non-authoritative reports. A hard gate
 * must be explicitly requested from the documented clean dedicated runner.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { arch, cpus, freemem, platform, release, totalmem } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { build, preview, type PreviewServer } from "vite";

import { countSelectableObjects, createRendererSpikeSnapshot } from "../../apps/product/src/client/model.ts";
import { CdpBrowser } from "./cdp.ts";
import {
  CANVAS_DEDICATED_RUNNER_PROFILE,
  CANVAS_PERFORMANCE_BUDGET,
  cohortBudgetChecks,
  inspectDiagnosticReplayTraces,
  resolveCanvasPerformanceAuthority,
  summarizeCohort,
  type CanvasPerformanceAuthority,
  type CanvasInteraction,
  type CohortTrace,
  type InteractionTrace,
} from "./renderer-evidence.ts";

const gzipAsync = promisify(gzip);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PRODUCT_ROOT = join(REPO_ROOT, "apps", "product");
const PRODUCT_ACCEPTANCE_BUILD = join(PRODUCT_ROOT, "dist", "renderer-acceptance");
const OUTPUT_ROOT = join(REPO_ROOT, "output", "performance", "canvas");
const EXPECTED_PROTOTYPES = 10;
const EXPECTED_OBJECTS = 500;
const COHORT_IDS = ["A", "B"] as const;
const WARMUP_SAMPLES = Number(process.env.A26_PERFORMANCE_WARMUPS ?? 5);
const TRACE_REPLAY_SAMPLES = 2;
const MEASURED_SAMPLES = Number(process.env.A26_PERFORMANCE_SAMPLES ?? 25);
const TARGET_INPUT_CADENCE_MS = 16;
const INPUT_DISPATCHES_PER_ANIMATION = 16;
const requestedAuthority = process.env.A26_PERFORMANCE_AUTHORITY;
const runId = new Date().toISOString().replace(/[:.]/g, "-");

interface Check {
  name: string;
  ok: boolean;
  blocking: boolean;
  detail: string;
}

interface ProbeResult {
  marker: string;
  startedAt: number;
  endedAt: number;
  eventTimes: Array<{ type: string; timeStamp: number }>;
  frameTimestampsMs: number[];
  frameIntervalsMs: number[];
  longTasks: Array<{ startTimeMs: number; durationMs: number }>;
  longTaskObserverSupported: boolean;
  inputAt?: number;
  feedbackAt?: number;
  feedbackVerified: boolean;
  feedbackChanged: boolean;
  initialFeedback: unknown;
  finalFeedback: unknown;
}

interface CanvasCoordinates {
  objects: Array<{ id: string; x: number; y: number; dragX: number; dragY: number; dragHandle: boolean; dragHit: boolean; selected: boolean }>;
  pane: { x: number; y: number };
}

function now(): string {
  return new Date().toISOString();
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function hashFile(path: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function hashDirectory(root: string): Promise<string> {
  const files: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  await visit(root);
  const hash = createHash("sha256");
  for (const path of files.sort()) {
    hash.update(relative(root, path).replaceAll("\\", "/"));
    hash.update(await readFile(path));
  }
  return hash.digest("hex");
}

function git(command: string[]): string {
  return execFileSync("git", command, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function inspectMeasuredUserTimingTrace(buffer: Buffer, cohortId: string): { eventCount: number; markerCount: number; coveredSampleCount: number; expectedSampleCount: number } {
  const parsed = JSON.parse(buffer.toString("utf8")) as { traceEvents?: Array<{ name?: string }> };
  const events = parsed.traceEvents;
  if (!Array.isArray(events)) throw new Error("Chromium measured user-timing trace does not contain traceEvents");
  const names = new Set(events.flatMap((event) => event.name === undefined ? [] : [event.name]));
  let coveredSampleCount = 0;
  for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
    for (let iteration = 0; iteration < MEASURED_SAMPLES; iteration += 1) {
      const marker = `canvas-perf:${cohortId}:${interaction}:${String(iteration + 1).padStart(2, "0")}`;
      if (names.has(`${marker}:input`) && names.has(`${marker}:feedback`)) coveredSampleCount += 1;
    }
  }
  return {
    eventCount: events.length,
    markerCount: events.filter((event) => event.name?.startsWith("canvas-perf:") === true).length,
    coveredSampleCount,
    expectedSampleCount: MEASURED_SAMPLES * 4,
  };
}

async function startTarget(): Promise<{ baseUrl: string; server?: PreviewServer }> {
  if (process.env.A26_BASE_URL !== undefined) {
    throw new Error("A26_BASE_URL is not supported; Canvas performance evidence must use the freshly built local renderer-acceptance bundle");
  }
  await build({
    root: PRODUCT_ROOT,
    mode: "renderer-acceptance",
    build: { outDir: PRODUCT_ACCEPTANCE_BUILD, emptyOutDir: true },
    logLevel: "warn",
  });
  const client = join(PRODUCT_ACCEPTANCE_BUILD, "index.html");
  await stat(client).catch(() => {
    throw new Error("The freshly built renderer acceptance client is missing");
  });
  const server = await preview({
    root: PRODUCT_ROOT,
    build: { outDir: PRODUCT_ACCEPTANCE_BUILD },
    preview: { host: "127.0.0.1", port: 4190, strictPort: false, open: false },
    logLevel: "warn",
  });
  const address = server.httpServer.address();
  if (address === null || typeof address === "string") {
    await server.close();
    throw new Error("Vite preview did not expose a TCP address");
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, server };
}

async function pollUntil(browser: CdpBrowser, expression: string, timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await browser.evaluate<boolean>(`!!(${expression})`).catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function openFixture(browser: CdpBrowser, baseUrl: string): Promise<{ visibleObjects: number; flowNodes: number; dclMs: number; nearPrototypeMounted: boolean; farPrototypeMounted: boolean }> {
  await browser.navigate(`${baseUrl}/?rendererSpike=1`, { acceptBeforeUnload: true });
  await pollUntil(browser, `document.readyState === 'complete'`, 20_000);
  const dclMs = await browser.evaluate<number>(`Math.round(performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? -1)`);
  await pollUntil(browser, `!!document.querySelector('.session-card, .infinite-canvas')`, 15_000);
  await browser.evaluate(`(() => { const session = document.querySelector('.session-card'); if (session) session.click(); return true; })()`);
  await pollUntil(browser, `!!document.querySelector('.infinite-canvas .react-flow__pane')`, 15_000);
  await pollUntil(browser, `document.querySelectorAll('[data-render-object]').length > 0`, 15_000);
  await browser.evaluate(`
    window.__canvasPerfLongTasks = [];
    window.__canvasPerfLongTaskObserverSupported = false;
    try {
      window.__canvasPerfLongTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__canvasPerfLongTasks.push({ startTimeMs: entry.startTime, durationMs: entry.duration });
        }
      });
      window.__canvasPerfLongTaskObserver.observe({ entryTypes: ['longtask'] });
      window.__canvasPerfLongTaskObserverSupported = true;
    } catch {}
    window.__canvasPerfStart = (marker, feedback) => {
      const target = feedback.objectId === undefined
        ? document.querySelector(feedback.selector)
        : [...document.querySelectorAll('[data-render-object]')].find((element) => element.getAttribute('data-render-object') === feedback.objectId);
      if (!target) throw new Error('Performance feedback target was not found');
      const readFeedback = () => {
        if (feedback.kind === 'selection') return target.classList.contains('selected');
        if (feedback.kind === 'transform') return target.getAttribute('style') ?? '';
        return target instanceof HTMLElement
          ? target.style.left + '|' + target.style.top + '|' + target.style.transform
          : (target.getAttribute('transform') ?? '');
      };
      const sample = {
        marker,
        startedAt: performance.now(),
        readFeedback,
        eventTimes: [],
        frameTimestampsMs: [],
        initialFeedback: readFeedback(),
        inputAt: undefined,
        feedbackAt: undefined,
        feedbackChanged: false,
        feedbackFramePending: false,
        active: true,
      };
      const checkFeedback = () => {
        if (sample.inputAt !== undefined && readFeedback() !== sample.initialFeedback) sample.feedbackChanged = true;
      };
      const mutationObserver = new MutationObserver(checkFeedback);
      mutationObserver.observe(target, { attributes: true, attributeFilter: ['class', 'style', 'transform'], subtree: true });
      const onInput = (event) => {
        if (event.type !== feedback.eventType) return;
        sample.eventTimes.push({ type: event.type, timeStamp: event.timeStamp });
        if (sample.inputAt === undefined) {
          sample.inputAt = event.timeStamp;
          performance.mark(marker + ':input', { startTime: event.timeStamp });
        }
      };
      addEventListener(feedback.eventType, onInput, true);
      sample.cleanup = () => {
        removeEventListener(feedback.eventType, onInput, true);
        mutationObserver.disconnect();
      };
      const frame = (time) => {
        if (!sample.active) return;
        sample.frameTimestampsMs.push(time);
        checkFeedback();
        if (sample.feedbackChanged && sample.feedbackAt === undefined) {
          if (sample.feedbackFramePending) {
            sample.feedbackAt = time;
            performance.mark(marker + ':feedback', { startTime: time });
          } else {
            sample.feedbackFramePending = true;
          }
        }
        sample.frameRequest = requestAnimationFrame(frame);
      };
      sample.frameRequest = requestAnimationFrame(frame);
      window.__canvasPerfSample = sample;
      return true;
    };
    window.__canvasPerfStop = () => {
      const sample = window.__canvasPerfSample;
      sample.active = false;
      cancelAnimationFrame(sample.frameRequest);
      sample.cleanup();
      const endedAt = performance.now();
      const frameIntervalsMs = sample.frameTimestampsMs.slice(1).map((time, index) => time - sample.frameTimestampsMs[index]);
      if (window.__canvasPerfLongTaskObserver) {
        for (const entry of window.__canvasPerfLongTaskObserver.takeRecords()) {
          window.__canvasPerfLongTasks.push({ startTimeMs: entry.startTime, durationMs: entry.duration });
        }
      }
      return {
        marker: sample.marker,
        startedAt: sample.startedAt,
        endedAt,
        eventTimes: sample.eventTimes,
        frameTimestampsMs: sample.frameTimestampsMs,
        frameIntervalsMs,
        inputAt: sample.inputAt,
        feedbackAt: sample.feedbackAt,
        feedbackVerified: sample.inputAt !== undefined && sample.feedbackAt !== undefined,
        feedbackChanged: sample.feedbackChanged,
        initialFeedback: sample.initialFeedback,
        finalFeedback: sample.readFeedback(),
        longTasks: window.__canvasPerfLongTasks.filter((entry) => entry.startTimeMs < endedAt && entry.startTimeMs + entry.durationMs > sample.startedAt),
        longTaskObserverSupported: window.__canvasPerfLongTaskObserverSupported,
      };
    };
    true;
  `);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return await browser.evaluate<{ visibleObjects: number; flowNodes: number; dclMs: number; nearPrototypeMounted: boolean; farPrototypeMounted: boolean }>(`({
    visibleObjects: document.querySelectorAll('[data-render-object]').length,
    flowNodes: document.querySelectorAll('.react-flow__node').length,
    nearPrototypeMounted: !!document.querySelector('.react-flow__node[data-id="spike:mobile:1"]'),
    farPrototypeMounted: !!document.querySelector('.react-flow__node[data-id="spike:web:3"]'),
    dclMs: ${dclMs},
  })`);
}

async function coordinates(browser: CdpBrowser): Promise<CanvasCoordinates> {
  return await browser.evaluate<CanvasCoordinates>(`(() => {
    const objects = [];
    const seen = new Set();
    for (const candidate of document.querySelectorAll('[data-render-object]')) {
      const rect = candidate.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) continue;
      const x = Math.round(Math.max(0, rect.left) + Math.min(rect.right, innerWidth) / 2 - Math.max(0, rect.left) / 2);
      const y = Math.round(Math.max(0, rect.top) + Math.min(rect.bottom, innerHeight) / 2 - Math.max(0, rect.top) / 2);
      const hit = document.elementFromPoint(x, y)?.closest('[data-render-object]');
      const id = hit?.getAttribute('data-render-object');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const dragHandle = hit.querySelector('.node-drag-handle');
      const dragRect = dragHandle?.getBoundingClientRect();
      const dragX = dragRect === undefined ? x : Math.round(dragRect.left + dragRect.width / 2);
      const dragY = dragRect === undefined ? y : Math.round(dragRect.top + dragRect.height / 2);
      objects.push({
        id,
        selected: hit.classList.contains('selected'),
        x,
        y,
        dragX,
        dragY,
        dragHandle: dragRect !== undefined,
        dragHit: document.elementFromPoint(dragX, dragY)?.closest('[data-render-object]') === hit,
      });
      if (objects.length === 2) break;
    }
    const pane = document.querySelector('.react-flow__pane').getBoundingClientRect();
    const candidates = [
      { x: pane.left + 36, y: pane.top + 36 },
      { x: pane.right - 36, y: pane.top + 36 },
      { x: pane.left + pane.width * .5, y: pane.bottom - 36 },
    ];
    const empty = candidates.find((point) => {
      const element = document.elementFromPoint(point.x, point.y);
      return element?.closest('[data-render-object], .react-flow__node, button, input, textarea') === null;
    }) ?? candidates[0];
    return { objects, pane: { x: Math.round(empty.x), y: Math.round(empty.y) } };
  })()`);
}

async function measure(
  browser: CdpBrowser,
  cohortId: string,
  interaction: CanvasInteraction,
  iteration: number,
): Promise<InteractionTrace> {
  const marker = `canvas-perf:${cohortId}:${interaction}:${String(iteration + 1).padStart(2, "0")}`;
  const points = await coordinates(browser);
  if (points.objects.length === 0) throw new Error("No visible renderer object is available for interaction measurement");
  const direction = iteration % 2 === 0 ? 1 : -1;
  const objectPoint = interaction === "select"
    ? points.objects.find((candidate) => !candidate.selected) ?? points.objects[iteration % points.objects.length]!
    : interaction === "drag"
      ? points.objects.find((candidate) => candidate.dragHit) ?? points.objects[0]!
      : points.objects[0]!;
  if (interaction === "drag" && !objectPoint.dragHit) {
    throw new Error(`${marker} has no hit-tested draggable HTML object`);
  }
  const point = interaction === "drag"
    ? { x: objectPoint.dragX, y: objectPoint.dragY }
    : interaction === "select" ? objectPoint : points.pane;
  const feedback = interaction === "select"
    ? { kind: "selection", objectId: objectPoint.id, eventType: "pointerdown" }
    : interaction === "drag"
      ? { kind: "position", objectId: objectPoint.id, eventType: "pointermove" }
      : { kind: "transform", selector: ".react-flow__viewport", eventType: interaction === "zoom" ? "wheel" : "pointermove" };
  await browser.evaluate(`window.__canvasPerfStart(${JSON.stringify(marker)}, ${JSON.stringify(feedback)})`);
  await new Promise((resolve) => setTimeout(resolve, 20));

  if (interaction === "select") {
    await browser.dispatchMouse("mousePressed", point.x, point.y);
    await browser.dispatchMouse("mouseReleased", point.x, point.y);
  } else if (interaction === "zoom") {
    await browser.dispatchMouse("mouseWheel", points.pane.x, points.pane.y, { deltaX: 0, deltaY: -120 * direction });
  } else {
    await browser.dispatchMouse("mousePressed", point.x, point.y);
    const dispatchStartedAt = performance.now();
    for (let step = 1; step <= INPUT_DISPATCHES_PER_ANIMATION; step += 1) {
      const delayMs = dispatchStartedAt + (step - 1) * TARGET_INPUT_CADENCE_MS - performance.now();
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      await browser.dispatchMouse("mouseMoved", point.x + direction * step * 3, point.y + direction * step * 2);
    }
    await browser.dispatchMouse("mouseReleased", point.x + direction * INPUT_DISPATCHES_PER_ANIMATION * 3, point.y + direction * INPUT_DISPATCHES_PER_ANIMATION * 2);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  const probe = await browser.evaluate<ProbeResult>(`window.__canvasPerfStop()`);
  if (!probe.longTaskObserverSupported) throw new Error("Chromium does not support the Long Tasks observer required by the gate");
  if (!probe.feedbackVerified || probe.inputAt === undefined || probe.feedbackAt === undefined) {
    throw new Error(`${marker} produced no verified visual feedback (object=${objectPoint.id} selected=${objectPoint.selected} handle=${objectPoint.dragHandle} hit=${objectPoint.dragHit} events=${probe.eventTimes.length} changed=${probe.feedbackChanged} initial=${String(probe.initialFeedback)} final=${String(probe.finalFeedback)})`);
  }
  const responseDuration = probe.feedbackAt - probe.inputAt;
  if (!Number.isFinite(responseDuration) || responseDuration < 0) {
    throw new Error(`${interaction} produced invalid response timing: input=${probe.inputAt} feedback=${probe.feedbackAt}`);
  }
  const responseMs = interaction === "drag" ? [] : [responseDuration];
  const inputEventTimestampsMs = probe.eventTimes.map((event) => event.timeStamp);
  if ((interaction === "drag" || interaction === "pan") && inputEventTimestampsMs.length < 2) {
    throw new Error(`${interaction} produced ${inputEventTimestampsMs.length} pointermove events after ${INPUT_DISPATCHES_PER_ANIMATION} dispatches; at least two are required for cadence evidence`);
  }
  const firstActiveFrame = probe.frameTimestampsMs.findIndex((time) => time >= inputEventTimestampsMs[0]!);
  const activeEnd = Math.max(inputEventTimestampsMs.at(-1)!, probe.feedbackAt);
  const firstFrameAfterActive = probe.frameTimestampsMs.findIndex((time) => time >= activeEnd);
  const activeFrameTimestamps = probe.frameTimestampsMs.slice(
    Math.max(0, firstActiveFrame - 1),
    firstFrameAfterActive === -1 ? undefined : Math.min(probe.frameTimestampsMs.length, firstFrameAfterActive + 2),
  );
  const activeFrameIntervals = activeFrameTimestamps.slice(1).map((time, index) => time - activeFrameTimestamps[index]!);
  return {
    marker,
    interaction,
    iteration,
    inputEventTimestampsMs,
    responseMs,
    frameTimestampsMs: probe.frameTimestampsMs,
    frameIntervalsMs: interaction === "drag" || interaction === "pan" ? activeFrameIntervals : [],
    longTasks: probe.longTasks,
  };
}

const MEASURED_TRACE_CATEGORIES = ["blink.user_timing"] as const;

const DIAGNOSTIC_REPLAY_TRACE_CATEGORIES = [
  "blink.user_timing",
  "devtools.timeline",
  "toplevel",
] as const;

async function runCohort(browser: CdpBrowser, baseUrl: string, cohortId: string): Promise<{ trace: CohortTrace; measuredUserTimingTrace: Buffer; diagnosticReplayTraces: Buffer[]; readiness: Awaited<ReturnType<typeof openFixture>> }> {
  const readiness = await openFixture(browser, baseUrl);
  const samples: InteractionTrace[] = [];
  for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
    for (let iteration = 0; iteration < WARMUP_SAMPLES; iteration += 1) {
      await measure(browser, `${cohortId}-warmup`, interaction, iteration);
    }
  }
  let measuredUserTimingTrace: Buffer = Buffer.alloc(0);
  await browser.startTracing([...MEASURED_TRACE_CATEGORIES]);
  try {
    for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
      console.log(`Measuring cohort ${cohortId} ${interaction} (${MEASURED_SAMPLES} samples)`);
      for (let iteration = 0; iteration < MEASURED_SAMPLES; iteration += 1) {
        samples.push(await measure(browser, cohortId, interaction, iteration));
      }
    }
  } finally {
    measuredUserTimingTrace = await browser.stopTracing();
  }
  const diagnosticReplayTraces: Buffer[] = [];
  for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
    console.log(`Tracing cohort ${cohortId} ${interaction} diagnostic replay (${TRACE_REPLAY_SAMPLES} samples)`);
    for (let iteration = 0; iteration < TRACE_REPLAY_SAMPLES; iteration += 1) {
      await browser.startTracing([...DIAGNOSTIC_REPLAY_TRACE_CATEGORIES]);
      try {
        await measure(browser, `${cohortId}-trace`, interaction, iteration);
      } catch (error) {
        console.error(`Cohort ${cohortId} ${interaction} diagnostic trace replay failed before finalization:`, error);
        throw error;
      } finally {
        diagnosticReplayTraces.push(await browser.stopTracing());
      }
    }
    console.log(`Captured cohort ${cohortId} ${interaction} diagnostic trace replay`);
  }
  return {
    readiness,
    measuredUserTimingTrace,
    diagnosticReplayTraces,
    trace: { cohortId, warmupSamples: WARMUP_SAMPLES, measuredSamples: MEASURED_SAMPLES, samples },
  };
}

function addMetricChecks(checks: Check[], cohortId: string, summary: ReturnType<typeof summarizeCohort>, authority: CanvasPerformanceAuthority): void {
  const blocking = authority === "dedicated-hard-gate";
  for (const check of cohortBudgetChecks(summary)) {
    checks.push({ name: `${cohortId}:${check.metric}`, ok: check.ok, blocking, detail: check.detail });
  }
}

async function main(): Promise<void> {
  if (!Number.isInteger(WARMUP_SAMPLES) || WARMUP_SAMPLES < 0) throw new Error("A26_PERFORMANCE_WARMUPS must be a non-negative integer");
  if (!Number.isInteger(MEASURED_SAMPLES) || MEASURED_SAMPLES < CANVAS_PERFORMANCE_BUDGET.minimumSamples) {
    throw new Error(`A26_PERFORMANCE_SAMPLES must be an integer of at least ${CANVAS_PERFORMANCE_BUDGET.minimumSamples}`);
  }
  const gitSha = git(["rev-parse", "HEAD"]);
  const gitDirty = git(["status", "--porcelain"]).length > 0;
  const cpuList = cpus();
  const observedCpuModel = cpuList[0]?.model ?? "unknown";
  const githubHosted = process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT !== "self-hosted";
  const { authority, runnerId } = resolveCanvasPerformanceAuthority(requestedAuthority, {
    platform: platform(),
    arch: arch(),
    cpuModel: observedCpuModel,
    logicalCores: cpuList.length,
    gitDirty,
    githubHosted,
    reportedRunnerName: process.env.RUNNER_NAME,
  });
  const snapshot = createRendererSpikeSnapshot();
  const objectCount = countSelectableObjects(snapshot.prototypes);
  const fixtureJson = JSON.stringify(snapshot);
  const checks: Check[] = [{
    name: "fixture:10-prototypes-500-objects",
    ok: snapshot.prototypes.length === EXPECTED_PROTOTYPES && objectCount === EXPECTED_OBJECTS,
    blocking: true,
    detail: `prototypes=${snapshot.prototypes.length} objects=${objectCount} sha256=${sha256(fixtureJson)}`,
  }];
  const target = await startTarget();
  const browser = new CdpBrowser({ headless: true, viewport: { width: 1600, height: 1000 } });
  const outputDirectory = join(OUTPUT_ROOT, runId);
  const cohorts: Array<Record<string, unknown>> = [];
  try {
    await browser.launch();
    await mkdir(outputDirectory, { recursive: true });
    for (const cohortId of COHORT_IDS) {
      const { trace, measuredUserTimingTrace, diagnosticReplayTraces, readiness } = await runCohort(browser, target.baseUrl, cohortId);
      const summary = summarizeCohort(trace);
      const traceBody = JSON.stringify({ schema: "canvas-performance-samples@1", runId, fixtureSha256: sha256(fixtureJson), ...trace });
      const compressed = await gzipAsync(traceBody, { level: 9 });
      const measuredTraceBundle = Buffer.from(JSON.stringify({
        schema: "canvas-performance-measured-user-timing-trace@1",
        runId,
        cohortId,
        fixtureSha256: sha256(fixtureJson),
        trace: JSON.parse(measuredUserTimingTrace.toString("utf8")),
      }));
      const diagnosticTraceBundle = Buffer.from(JSON.stringify({
        schema: "canvas-performance-diagnostic-replay-trace@1",
        runId,
        cohortId,
        fixtureSha256: sha256(fixtureJson),
        traces: diagnosticReplayTraces.map((buffer) => JSON.parse(buffer.toString("utf8"))),
      }));
      const compressedMeasuredTrace = await gzipAsync(measuredTraceBundle, { level: 9 });
      const compressedDiagnosticTrace = await gzipAsync(diagnosticTraceBundle, { level: 9 });
      const measuredTraceInspection = inspectMeasuredUserTimingTrace(measuredUserTimingTrace, cohortId);
      const diagnosticTraceInspection = inspectDiagnosticReplayTraces(diagnosticReplayTraces, cohortId, TRACE_REPLAY_SAMPLES);
      const sampleFile = `samples-${cohortId}.json.gz`;
      const measuredTraceFile = `measured-user-timing-trace-${cohortId}.json.gz`;
      const diagnosticTraceFile = `diagnostic-replay-trace-${cohortId}.json.gz`;
      await Promise.all([
        writeFile(join(outputDirectory, sampleFile), compressed),
        writeFile(join(outputDirectory, measuredTraceFile), compressedMeasuredTrace),
        writeFile(join(outputDirectory, diagnosticTraceFile), compressedDiagnosticTrace),
      ]);
      checks.push({ name: `${cohortId}:canvas-ready`, ok: readiness.visibleObjects > 0, blocking: true, detail: `visibleObjects=${readiness.visibleObjects} flowNodes=${readiness.flowNodes} dcl=${readiness.dclMs}ms` });
      checks.push({ name: `${cohortId}:offscreen-virtualization`, ok: readiness.nearPrototypeMounted && !readiness.farPrototypeMounted, blocking: true, detail: `nearMounted=${readiness.nearPrototypeMounted} farMounted=${readiness.farPrototypeMounted} visibleObjects=${readiness.visibleObjects} flowNodes=${readiness.flowNodes}` });
      checks.push({ name: `${cohortId}:samples`, ok: compressed.byteLength > 0, blocking: true, detail: `${sampleFile} bytes=${compressed.byteLength} sha256=${sha256(compressed)}` });
      checks.push({
        name: `${cohortId}:measured-user-timing-trace`,
        ok: compressedMeasuredTrace.byteLength > 0 && measuredTraceInspection.coveredSampleCount === measuredTraceInspection.expectedSampleCount,
        blocking: true,
        detail: `${measuredTraceFile} purpose=all-measured-samples bytes=${compressedMeasuredTrace.byteLength} events=${measuredTraceInspection.eventCount} markers=${measuredTraceInspection.markerCount} covered=${measuredTraceInspection.coveredSampleCount}/${measuredTraceInspection.expectedSampleCount} sha256=${sha256(compressedMeasuredTrace)}`,
      });
      checks.push({
        name: `${cohortId}:diagnostic-replay-trace`,
        ok: compressedDiagnosticTrace.byteLength > 0 && diagnosticTraceInspection.verifiedTraceCount === TRACE_REPLAY_SAMPLES * 4,
        blocking: true,
        detail: `${diagnosticTraceFile} purpose=main-thread-paint-replay-only excludedFromMetrics=true bytes=${compressedDiagnosticTrace.byteLength} traces=${diagnosticTraceInspection.verifiedTraceCount}/${diagnosticTraceInspection.traceCount} events=${diagnosticTraceInspection.eventCount} markers=${diagnosticTraceInspection.markerCount} runTasks=${diagnosticTraceInspection.runTaskCount} paints=${diagnosticTraceInspection.paintCount} sha256=${sha256(compressedDiagnosticTrace)}`,
      });
      addMetricChecks(checks, cohortId, summary, authority);
      cohorts.push({
        cohortId,
        readiness,
        summary,
        samples: { path: sampleFile, bytes: compressed.byteLength, sha256: sha256(compressed) },
        measuredUserTimingTrace: { path: measuredTraceFile, purpose: "all-measured-samples", bytes: compressedMeasuredTrace.byteLength, sha256: sha256(compressedMeasuredTrace), categories: MEASURED_TRACE_CATEGORIES, inspection: measuredTraceInspection },
        diagnosticReplayTrace: { path: diagnosticTraceFile, purpose: "main-thread-paint-replay-only", excludedFromMetrics: true, bytes: compressedDiagnosticTrace.byteLength, sha256: sha256(compressedDiagnosticTrace), categories: DIAGNOSTIC_REPLAY_TRACE_CATEGORIES, inspection: diagnosticTraceInspection },
      });
    }

    const evidence = {
      schema: "canvas-performance-evidence@2",
      gateId: "canvas.interaction.10x500.v1",
      authority,
      runId,
      generatedAt: now(),
      target: `${target.baseUrl}/?rendererSpike=1`,
      targetSource: {
        kind: "fresh-local-renderer-acceptance-build",
        buildDirectory: relative(REPO_ROOT, PRODUCT_ACCEPTANCE_BUILD).replaceAll("\\", "/"),
        server: "vite-preview-loopback",
        externalOverrideAllowed: false,
      },
      build: {
        gitSha,
        dirty: gitDirty,
        productBundleSha256: await hashDirectory(PRODUCT_ACCEPTANCE_BUILD),
        lockfileSha256: await hashFile(join(REPO_ROOT, "pnpm-lock.yaml")),
      },
      fixture: { fixtureId: "renderer-spike-v1", sha256: sha256(fixtureJson), prototypeCount: snapshot.prototypes.length, selectableObjectCount: objectCount },
      environment: {
        runnerId,
        dedicatedRunnerProfile: {
          required: CANVAS_DEDICATED_RUNNER_PROFILE,
          verified: authority === "dedicated-hard-gate",
        },
        browserVersion: browser.browserVersion,
        browserExecutable: basename(browser.executablePath),
        browserExecutableSha256: await hashFile(browser.executablePath),
        browserArgs: browser.launchArgs.map((argument) => argument.startsWith("--user-data-dir=") ? "--user-data-dir=<ephemeral>" : argument),
        viewport: browser.viewport,
        headless: browser.headless,
        node: process.version,
        os: { platform: platform(), release: release(), arch: arch() },
        cpu: { model: observedCpuModel, logicalCores: cpuList.length },
        memory: { totalBytes: totalmem(), freeBytes: freemem() },
      },
      protocol: {
        cohortCount: COHORT_IDS.length,
        warmupSamples: WARMUP_SAMPLES,
        measuredSamples: MEASURED_SAMPLES,
        measuredTraceSamplesPerCohort: MEASURED_SAMPLES * 4,
        diagnosticReplaySamplesPerInteraction: TRACE_REPLAY_SAMPLES,
        percentile: "nearest-rank-p95",
        droppedFrameThresholdMs: CANVAS_PERFORMANCE_BUDGET.droppedFrameThresholdMs,
        targetInputCadenceMs: TARGET_INPUT_CADENCE_MS,
        inputDispatchesPerAnimation: INPUT_DISPATCHES_PER_ANIMATION,
        budgets: CANVAS_PERFORMANCE_BUDGET,
      },
      cohorts,
      summary: {
        totalChecks: checks.length,
        blockingFailures: checks.filter((check) => check.blocking && !check.ok).length,
        reportedBudgetFailures: checks.filter((check) => !check.blocking && !check.ok).length,
      },
      verdict: checks.some((check) => check.blocking && !check.ok) ? "failed" : authority === "hosted-report" ? "reported" : "passed",
      checks,
    };
    const body = JSON.stringify(evidence, null, 2);
    await writeFile(join(outputDirectory, "evidence.json"), body);
    await mkdir(OUTPUT_ROOT, { recursive: true });
    await writeFile(join(OUTPUT_ROOT, "latest.json"), body);

    console.log(`\nCanvas performance gate  run=${runId}  authority=${authority}`);
    console.log(`target=${target.baseUrl}  chromium=${browser.browserVersion}`);
    for (const check of checks) {
      const label = check.ok ? "PASS" : check.blocking ? "FAIL" : "REPORT";
      console.log(`${label}  ${check.name}  —  ${check.detail}`);
    }
    console.log(`\nEvidence: ${join(outputDirectory, "evidence.json")}`);
    if (checks.some((check) => check.blocking && !check.ok)) process.exitCode = 1;
  } finally {
    await browser.close();
    await target.server?.close();
  }
}

main().catch((error) => {
  console.error("Canvas performance harness failed:", error);
  process.exitCode = 1;
});
