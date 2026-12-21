import assert from "node:assert/strict";
import test from "node:test";

import {
  CANVAS_DEDICATED_RUNNER_PROFILE,
  cohortBudgetChecks,
  inspectDiagnosticReplayTraces,
  nearestRankPercentile,
  resolveCanvasPerformanceAuthority,
  summarizeCohort,
  summarizeResourceCanvasFrames,
  type CanvasInteraction,
  type CohortTrace,
  type InteractionTrace,
} from "./renderer-evidence.ts";

function runnerObservation(overrides: Partial<Parameters<typeof resolveCanvasPerformanceAuthority>[1]> = {}): Parameters<typeof resolveCanvasPerformanceAuthority>[1] {
  return {
    platform: "linux",
    arch: "x64",
    cpuModel: "Generic hosted CPU",
    logicalCores: 4,
    gitDirty: true,
    githubHosted: false,
    ...overrides,
  };
}

function diagnosticTrace(marker: string, options: { paint?: boolean; runTask?: boolean } = {}): Buffer {
  return Buffer.from(JSON.stringify({
    traceEvents: [
      { name: `${marker}:input` },
      { name: `${marker}:feedback` },
      ...(options.runTask === false ? [] : [{ name: "RunTask" }]),
      ...(options.paint === false ? [] : [{ name: "Paint" }]),
    ],
  }));
}

function diagnosticCohort(cohortId = "A"): Buffer[] {
  return ["select", "zoom", "drag", "pan"].flatMap((interaction) => [1, 2].map((iteration) =>
    diagnosticTrace(`canvas-perf:${cohortId}-trace:${interaction}:${String(iteration).padStart(2, "0")}`),
  ));
}

function sample(interaction: CanvasInteraction, iteration: number, value = 16): InteractionTrace {
  const inputEventTimestampsMs = interaction === "drag" || interaction === "pan" ? [1, 1 + value] : [1];
  return {
    marker: `test:${interaction}:${iteration}`,
    interaction,
    iteration,
    inputEventTimestampsMs,
    responseMs: interaction === "drag" ? [] : [value],
    frameTimestampsMs: [0, value],
    frameIntervalsMs: interaction === "select" || interaction === "zoom" ? [] : [value],
    longTasks: [],
  };
}

function cohort(count: number): CohortTrace {
  const samples: InteractionTrace[] = [];
  for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
    for (let iteration = 0; iteration < count; iteration += 1) samples.push(sample(interaction, iteration));
  }
  return { cohortId: "test", warmupSamples: 0, measuredSamples: count, samples };
}

test("nearest-rank p95 keeps the observed boundary sample", () => {
  assert.equal(nearestRankPercentile(Array.from({ length: 20 }, (_, index) => index + 1), 0.95), 19);
  assert.equal(nearestRankPercentile(Array.from({ length: 25 }, (_, index) => index + 1), 0.95), 24);
});

test("resource canvas uses nearest-rank frame percentiles and retains capture order", () => {
  const intervals = [33.3, ...Array<number>(19).fill(16.7)];
  const summary = summarizeResourceCanvasFrames([...intervals]);
  assert.deepEqual(summary.frameIntervalsMs, intervals);
  assert.equal(summary.frames, 20);
  assert.equal(summary.p95FrameMs, 16.7);
  assert.equal(summary.p99FrameMs, 33.3);
  assert.equal(summary.maxFrameMs, 33.3);
  assert.equal(summary.framesOver33ms, 1);
  assert.equal(summarizeResourceCanvasFrames([34, ...Array<number>(99).fill(16)]).p99FrameMs, 16);
  assert.equal(summarizeResourceCanvasFrames([20, 10]).medianFrameMs, 10);
});

test("resource canvas counts raw intervals strictly over 33 ms and rejects missing evidence", () => {
  assert.equal(summarizeResourceCanvasFrames([33, 33.001, 33.3, 33.4, 50]).framesOver33ms, 4);
  assert.throws(() => summarizeResourceCanvasFrames([]), /without samples/);
  assert.throws(() => summarizeResourceCanvasFrames([Number.NaN]), /non-finite/);
});

test("cohort summary rejects fewer than 20 samples and accepts 20", () => {
  assert.throws(() => summarizeCohort(cohort(19)), /at least 20/);
  assert.equal(summarizeCohort(cohort(20)).sampleCount.drag, 20);
});

test("budget checks keep exact frame, drop, and long-task boundaries", () => {
  const summary = summarizeCohort(cohort(25));
  summary.frameIntervalP95Ms.drag = 20;
  summary.droppedFrameRatio.drag = 0.0499;
  summary.longTaskMaxMs = 50;
  assert.equal(cohortBudgetChecks(summary).every((check) => check.ok), true);

  summary.frameIntervalP95Ms.drag = 20.01;
  summary.droppedFrameRatio.drag = 0.05;
  summary.longTaskMaxMs = 50.01;
  const failed = cohortBudgetChecks(summary).filter((check) => !check.ok).map((check) => check.metric);
  assert.deepEqual(failed, ["drag:frame-p95", "drag:dropped-frames", "long-task-max"]);
});

test("drop ratio distinguishes 4 percent from the blocking 5 percent", () => {
  const fourPercent = cohort(25);
  const fivePercent = cohort(25);
  const intervals = (drops: number) => Array.from({ length: 100 }, (_, index) => index < drops ? 26 : 16);
  for (const [index, trace] of fourPercent.samples.filter((entry) => entry.interaction === "drag").entries()) trace.frameIntervalsMs = intervals(4).slice(index * 4, index * 4 + 4);
  for (const [index, trace] of fivePercent.samples.filter((entry) => entry.interaction === "drag").entries()) trace.frameIntervalsMs = intervals(5).slice(index * 4, index * 4 + 4);
  assert.equal(summarizeCohort(fourPercent).droppedFrameRatio.drag, 0.04);
  assert.equal(summarizeCohort(fivePercent).droppedFrameRatio.drag, 0.05);
});

test("invalid numeric evidence is rejected", () => {
  const trace = cohort(20);
  trace.samples[0]!.responseMs = [Number.NaN];
  assert.throws(() => summarizeCohort(trace), /non-finite or negative/);
});

test("each measured response sample has equal weight", () => {
  const trace = cohort(20);
  trace.samples.find((entry) => entry.interaction === "pan")!.responseMs = [8, 9];
  assert.throws(() => summarizeCohort(trace), /exactly one verified response/);
});

test("cohort summary reports actual pointermove cadence p50 and p95", () => {
  const trace = cohort(20);
  const dragSamples = trace.samples.filter((entry) => entry.interaction === "drag");
  dragSamples.at(-1)!.inputEventTimestampsMs = [1, 25];
  const summary = summarizeCohort(trace);
  assert.equal(summary.pointerMoveIntervalP50Ms.drag, 16);
  assert.equal(summary.pointerMoveIntervalP95Ms.drag, 16);
  assert.equal(summary.pointerMoveIntervalP50Ms.pan, 16);
  assert.equal(summary.pointerMoveIntervalP95Ms.pan, 16);
  assert.deepEqual(summary.pointerMoveEventCountRange, {
    drag: { min: 2, max: 2 },
    pan: { min: 2, max: 2 },
  });
});

test("performance authority defaults to report and hard gate requires the fixed clean runner", () => {
  assert.deepEqual(resolveCanvasPerformanceAuthority(undefined, runnerObservation()), {
    authority: "hosted-report",
    runnerId: "local-hosted-report",
  });
  assert.throws(
    () => resolveCanvasPerformanceAuthority("dedicated-hard-gate", runnerObservation({ githubHosted: true })),
    /GitHub-hosted/,
  );
  assert.throws(
    () => resolveCanvasPerformanceAuthority("dedicated-hard-gate", runnerObservation({
      platform: CANVAS_DEDICATED_RUNNER_PROFILE.platform,
      arch: CANVAS_DEDICATED_RUNNER_PROFILE.arch,
      cpuModel: CANVAS_DEDICATED_RUNNER_PROFILE.cpuModel,
      logicalCores: CANVAS_DEDICATED_RUNNER_PROFILE.logicalCores,
    })),
    /clean git worktree/,
  );
  assert.throws(
    () => resolveCanvasPerformanceAuthority("dedicated-hard-gate", runnerObservation({ gitDirty: false })),
    /requires canvas-performance-win-epyc7763-16c/,
  );
  assert.deepEqual(resolveCanvasPerformanceAuthority("dedicated-hard-gate", runnerObservation({
    platform: CANVAS_DEDICATED_RUNNER_PROFILE.platform,
    arch: CANVAS_DEDICATED_RUNNER_PROFILE.arch,
    cpuModel: `  ${CANVAS_DEDICATED_RUNNER_PROFILE.cpuModel}  `,
    logicalCores: CANVAS_DEDICATED_RUNNER_PROFILE.logicalCores,
    gitDirty: false,
  })), {
    authority: "dedicated-hard-gate",
    runnerId: CANVAS_DEDICATED_RUNNER_PROFILE.runnerId,
  });
});

test("diagnostic replay validates every interaction trace independently", () => {
  const result = inspectDiagnosticReplayTraces(diagnosticCohort(), "A", 2);
  assert.deepEqual(result, {
    traceCount: 8,
    verifiedTraceCount: 8,
    eventCount: 32,
    markerCount: 16,
    runTaskCount: 8,
    paintCount: 8,
  });
});

test("diagnostic replay rejects missing, duplicate, and incomplete traces", () => {
  const complete = diagnosticCohort();
  assert.throws(() => inspectDiagnosticReplayTraces(complete.slice(1), "A", 2), /exactly 8 traces/);

  const duplicate = [...complete];
  duplicate[1] = duplicate[0]!;
  assert.throws(() => inspectDiagnosticReplayTraces(duplicate, "A", 2), /Duplicate diagnostic replay marker/);

  const missingPaint = [...complete];
  missingPaint[0] = diagnosticTrace("canvas-perf:A-trace:select:01", { paint: false });
  assert.throws(() => inspectDiagnosticReplayTraces(missingPaint, "A", 2), /RunTask and Paint/);
});
