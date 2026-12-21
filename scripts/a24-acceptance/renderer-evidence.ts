export const CANVAS_PERFORMANCE_BUDGET = {
  responseP95Ms: 100,
  frameIntervalP95Ms: 20,
  droppedFrameThresholdMs: 25,
  droppedFrameRatio: 0.05,
  longTaskMaxMs: 50,
  minimumSamples: 20,
} as const;

export type CanvasInteraction = "select" | "zoom" | "drag" | "pan";
export type CanvasPerformanceAuthority = "hosted-report" | "dedicated-hard-gate";

export const CANVAS_DEDICATED_RUNNER_PROFILE = {
  runnerId: "canvas-performance-win-epyc7763-16c",
  platform: "win32",
  arch: "x64",
  cpuModel: "AMD EPYC 7763 64-Core Processor",
  logicalCores: 16,
} as const;

export interface CanvasRunnerObservation {
  platform: string;
  arch: string;
  cpuModel: string;
  logicalCores: number;
  gitDirty: boolean;
  githubHosted: boolean;
  reportedRunnerName?: string;
}

export interface CanvasAuthorityResolution {
  authority: CanvasPerformanceAuthority;
  runnerId: string;
}

export interface DiagnosticTraceInspection {
  traceCount: number;
  verifiedTraceCount: number;
  eventCount: number;
  markerCount: number;
  runTaskCount: number;
  paintCount: number;
}

function normalizedCpuModel(value: string): string {
  return value.trim().replaceAll(/\s+/g, " ");
}

export function resolveCanvasPerformanceAuthority(
  requestedAuthority: string | undefined,
  observation: CanvasRunnerObservation,
): CanvasAuthorityResolution {
  if (requestedAuthority !== undefined && requestedAuthority !== "hosted-report" && requestedAuthority !== "dedicated-hard-gate") {
    throw new Error("A26_PERFORMANCE_AUTHORITY must be hosted-report or dedicated-hard-gate");
  }
  if (requestedAuthority !== "dedicated-hard-gate") {
    return {
      authority: "hosted-report",
      runnerId: observation.reportedRunnerName?.trim() || "local-hosted-report",
    };
  }
  if (observation.githubHosted) {
    throw new Error("GitHub-hosted runners may publish hosted-report evidence only");
  }
  if (observation.gitDirty) {
    throw new Error("dedicated-hard-gate requires a clean git worktree");
  }
  const expected = CANVAS_DEDICATED_RUNNER_PROFILE;
  const matchesProfile = observation.platform === expected.platform
    && observation.arch === expected.arch
    && normalizedCpuModel(observation.cpuModel) === expected.cpuModel
    && observation.logicalCores === expected.logicalCores;
  if (!matchesProfile) {
    throw new Error(
      `dedicated-hard-gate requires ${expected.runnerId} (${expected.platform}/${expected.arch}, ${expected.cpuModel}, ${expected.logicalCores} logical cores); observed ${observation.platform}/${observation.arch}, ${normalizedCpuModel(observation.cpuModel)}, ${observation.logicalCores} logical cores`,
    );
  }
  return { authority: "dedicated-hard-gate", runnerId: expected.runnerId };
}

export function inspectDiagnosticReplayTraces(
  buffers: readonly Buffer[],
  cohortId: string,
  samplesPerInteraction: number,
): DiagnosticTraceInspection {
  const expectedMarkers = new Set<string>();
  for (const interaction of ["select", "zoom", "drag", "pan"] as const) {
    for (let iteration = 0; iteration < samplesPerInteraction; iteration += 1) {
      expectedMarkers.add(`canvas-perf:${cohortId}-trace:${interaction}:${String(iteration + 1).padStart(2, "0")}`);
    }
  }
  if (buffers.length !== expectedMarkers.size) {
    throw new Error(`Diagnostic replay requires exactly ${expectedMarkers.size} traces; received ${buffers.length}`);
  }

  const observedMarkers = new Set<string>();
  const summary: DiagnosticTraceInspection = {
    traceCount: buffers.length,
    verifiedTraceCount: 0,
    eventCount: 0,
    markerCount: 0,
    runTaskCount: 0,
    paintCount: 0,
  };
  for (const buffer of buffers) {
    const parsed = JSON.parse(buffer.toString("utf8")) as { traceEvents?: Array<{ name?: string }> };
    const events = parsed.traceEvents;
    if (!Array.isArray(events)) throw new Error("Chromium diagnostic trace does not contain traceEvents");
    const markerEvents = events.filter((event) => event.name?.startsWith("canvas-perf:") === true);
    const markers = new Set(markerEvents.flatMap((event) => {
      const name = event.name!;
      if (name.endsWith(":input")) return [name.slice(0, -":input".length)];
      if (name.endsWith(":feedback")) return [name.slice(0, -":feedback".length)];
      return [];
    }));
    if (markerEvents.length !== 2 || markers.size !== 1) {
      throw new Error("Each diagnostic replay trace must contain exactly one input/feedback marker pair");
    }
    const marker = [...markers][0]!;
    if (!expectedMarkers.has(marker)) throw new Error(`Unexpected diagnostic replay marker: ${marker}`);
    if (observedMarkers.has(marker)) throw new Error(`Duplicate diagnostic replay marker: ${marker}`);
    const inputCount = markerEvents.filter((event) => event.name === `${marker}:input`).length;
    const feedbackCount = markerEvents.filter((event) => event.name === `${marker}:feedback`).length;
    if (inputCount !== 1 || feedbackCount !== 1) {
      throw new Error(`${marker} must contain exactly one input and one feedback marker`);
    }
    const runTaskCount = events.filter((event) => event.name === "RunTask" || event.name === "ThreadControllerImpl::RunTask").length;
    const paintCount = events.filter((event) => event.name === "Paint").length;
    if (runTaskCount === 0 || paintCount === 0) {
      throw new Error(`${marker} must contain RunTask and Paint diagnostic events`);
    }
    observedMarkers.add(marker);
    summary.verifiedTraceCount += 1;
    summary.eventCount += events.length;
    summary.markerCount += markerEvents.length;
    summary.runTaskCount += runTaskCount;
    summary.paintCount += paintCount;
  }
  const missing = [...expectedMarkers].filter((marker) => !observedMarkers.has(marker));
  if (missing.length > 0) throw new Error(`Missing diagnostic replay markers: ${missing.join(", ")}`);
  return summary;
}

export interface LongTaskTrace {
  startTimeMs: number;
  durationMs: number;
}

export interface InteractionTrace {
  marker: string;
  interaction: CanvasInteraction;
  iteration: number;
  inputEventTimestampsMs: number[];
  responseMs: number[];
  frameTimestampsMs: number[];
  frameIntervalsMs: number[];
  longTasks: LongTaskTrace[];
}

export interface CohortTrace {
  cohortId: string;
  warmupSamples: number;
  measuredSamples: number;
  samples: InteractionTrace[];
}

export interface CohortSummary {
  sampleCount: Record<CanvasInteraction, number>;
  responseP95Ms: Record<"select" | "zoom" | "pan", number>;
  pointerMoveEventCountRange: Record<"drag" | "pan", { min: number; max: number }>;
  pointerMoveIntervalP50Ms: Record<"drag" | "pan", number>;
  pointerMoveIntervalP95Ms: Record<"drag" | "pan", number>;
  frameIntervalP95Ms: Record<"drag" | "pan", number>;
  droppedFrameRatio: Record<"drag" | "pan", number>;
  longTaskCount: number;
  longTaskMaxMs: number;
}

export interface CohortBudgetCheck {
  metric: string;
  ok: boolean;
  detail: string;
}

function finiteNonNegative(values: number[], label: string): number[] {
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error(`${label} contains a non-finite or negative value`);
  }
  return values;
}

export function nearestRankPercentile(values: number[], percentile: number): number {
  if (values.length === 0) throw new Error("Cannot calculate a percentile without samples");
  if (!Number.isFinite(percentile) || percentile <= 0 || percentile > 1) {
    throw new Error("Percentile must be greater than 0 and at most 1");
  }
  const sorted = [...finiteNonNegative(values, "Percentile samples")].sort((left, right) => left - right);
  return sorted[Math.ceil(percentile * sorted.length) - 1]!;
}

export function summarizeResourceCanvasFrames(frameIntervalsMs: number[]) {
  const percentile = (rank: number) => Number(nearestRankPercentile(frameIntervalsMs, rank).toFixed(2));
  return {
    frames: frameIntervalsMs.length,
    medianFrameMs: percentile(0.5),
    p95FrameMs: percentile(0.95),
    p99FrameMs: percentile(0.99),
    maxFrameMs: percentile(1),
    framesOver33ms: frameIntervalsMs.filter(interval => interval > 33).length,
    frameIntervalsMs,
  };
}

function interactionSamples(trace: CohortTrace, interaction: CanvasInteraction): InteractionTrace[] {
  return trace.samples.filter((sample) => sample.interaction === interaction);
}

function flattened(trace: CohortTrace, interaction: CanvasInteraction, field: "responseMs" | "frameIntervalsMs"): number[] {
  return interactionSamples(trace, interaction).flatMap((sample) => sample[field]);
}

function pointerMoveIntervals(trace: CohortTrace, interaction: "drag" | "pan"): number[] {
  return interactionSamples(trace, interaction).flatMap((sample) =>
    sample.inputEventTimestampsMs.slice(1).map((timestamp, index) => timestamp - sample.inputEventTimestampsMs[index]!),
  );
}

function droppedFrameRatio(intervals: number[]): number {
  finiteNonNegative(intervals, "Frame intervals");
  if (intervals.length === 0) throw new Error("Frame intervals are required");
  return intervals.filter((value) => value > CANVAS_PERFORMANCE_BUDGET.droppedFrameThresholdMs).length / intervals.length;
}

export function summarizeCohort(trace: CohortTrace): CohortSummary {
  const sampleCount = {
    select: interactionSamples(trace, "select").length,
    zoom: interactionSamples(trace, "zoom").length,
    drag: interactionSamples(trace, "drag").length,
    pan: interactionSamples(trace, "pan").length,
  };
  for (const [interaction, count] of Object.entries(sampleCount)) {
    if (count < CANVAS_PERFORMANCE_BUDGET.minimumSamples) {
      throw new Error(`${interaction} has ${count} measured samples; at least ${CANVAS_PERFORMANCE_BUDGET.minimumSamples} are required`);
    }
  }
  for (const sample of trace.samples) {
    finiteNonNegative(sample.responseMs, `${sample.marker} response samples`);
    finiteNonNegative(sample.inputEventTimestampsMs, `${sample.marker} input event timestamps`);
    finiteNonNegative(sample.frameTimestampsMs, `${sample.marker} frame timestamps`);
    finiteNonNegative(sample.frameIntervalsMs, `${sample.marker} frame intervals`);
  }
  for (const interaction of ["select", "zoom", "pan"] as const) {
    if (interactionSamples(trace, interaction).some((sample) => sample.responseMs.length !== 1)) {
      throw new Error(`${interaction} must contain exactly one verified response per measured sample`);
    }
  }
  for (const interaction of ["drag", "pan"] as const) {
    if (interactionSamples(trace, interaction).some((sample) => sample.frameIntervalsMs.length === 0)) {
      throw new Error(`${interaction} must contain frame intervals for every measured sample`);
    }
    if (interactionSamples(trace, interaction).some((sample) => sample.inputEventTimestampsMs.length < 2)) {
      throw new Error(`${interaction} must contain at least two pointermove timestamps per measured sample`);
    }
  }

  const selectResponses = flattened(trace, "select", "responseMs");
  const zoomResponses = flattened(trace, "zoom", "responseMs");
  const panResponses = flattened(trace, "pan", "responseMs");
  const dragPointerMoveCounts = interactionSamples(trace, "drag").map((sample) => sample.inputEventTimestampsMs.length);
  const panPointerMoveCounts = interactionSamples(trace, "pan").map((sample) => sample.inputEventTimestampsMs.length);
  const dragPointerMoveIntervals = finiteNonNegative(pointerMoveIntervals(trace, "drag"), "Drag pointermove intervals");
  const panPointerMoveIntervals = finiteNonNegative(pointerMoveIntervals(trace, "pan"), "Pan pointermove intervals");
  const dragFrames = flattened(trace, "drag", "frameIntervalsMs");
  const panFrames = flattened(trace, "pan", "frameIntervalsMs");
  const longTasks = trace.samples.flatMap((sample) => sample.longTasks);
  finiteNonNegative(longTasks.map((task) => task.startTimeMs), "Long-task start times");
  finiteNonNegative(longTasks.map((task) => task.durationMs), "Long-task durations");

  return {
    sampleCount,
    responseP95Ms: {
      select: nearestRankPercentile(selectResponses, 0.95),
      zoom: nearestRankPercentile(zoomResponses, 0.95),
      pan: nearestRankPercentile(panResponses, 0.95),
    },
    pointerMoveEventCountRange: {
      drag: { min: Math.min(...dragPointerMoveCounts), max: Math.max(...dragPointerMoveCounts) },
      pan: { min: Math.min(...panPointerMoveCounts), max: Math.max(...panPointerMoveCounts) },
    },
    pointerMoveIntervalP50Ms: {
      drag: nearestRankPercentile(dragPointerMoveIntervals, 0.5),
      pan: nearestRankPercentile(panPointerMoveIntervals, 0.5),
    },
    pointerMoveIntervalP95Ms: {
      drag: nearestRankPercentile(dragPointerMoveIntervals, 0.95),
      pan: nearestRankPercentile(panPointerMoveIntervals, 0.95),
    },
    frameIntervalP95Ms: {
      drag: nearestRankPercentile(dragFrames, 0.95),
      pan: nearestRankPercentile(panFrames, 0.95),
    },
    droppedFrameRatio: {
      drag: droppedFrameRatio(dragFrames),
      pan: droppedFrameRatio(panFrames),
    },
    longTaskCount: longTasks.length,
    longTaskMaxMs: longTasks.length === 0 ? 0 : Math.max(...longTasks.map((task) => task.durationMs)),
  };
}

export function cohortBudgetChecks(summary: CohortSummary): CohortBudgetCheck[] {
  const checks: CohortBudgetCheck[] = [];
  for (const interaction of ["select", "zoom", "pan"] as const) {
    const value = summary.responseP95Ms[interaction];
    checks.push({ metric: `${interaction}:response-p95`, ok: value <= CANVAS_PERFORMANCE_BUDGET.responseP95Ms, detail: `${value.toFixed(2)}ms <= ${CANVAS_PERFORMANCE_BUDGET.responseP95Ms}ms` });
  }
  for (const interaction of ["drag", "pan"] as const) {
    const frame = summary.frameIntervalP95Ms[interaction];
    const dropped = summary.droppedFrameRatio[interaction];
    checks.push({ metric: `${interaction}:frame-p95`, ok: frame <= CANVAS_PERFORMANCE_BUDGET.frameIntervalP95Ms, detail: `${frame.toFixed(2)}ms <= ${CANVAS_PERFORMANCE_BUDGET.frameIntervalP95Ms}ms` });
    checks.push({ metric: `${interaction}:dropped-frames`, ok: dropped < CANVAS_PERFORMANCE_BUDGET.droppedFrameRatio, detail: `${(dropped * 100).toFixed(2)}% < ${CANVAS_PERFORMANCE_BUDGET.droppedFrameRatio * 100}% (interval > ${CANVAS_PERFORMANCE_BUDGET.droppedFrameThresholdMs}ms)` });
  }
  checks.push({ metric: "long-task-max", ok: summary.longTaskMaxMs <= CANVAS_PERFORMANCE_BUDGET.longTaskMaxMs, detail: `${summary.longTaskMaxMs.toFixed(2)}ms <= ${CANVAS_PERFORMANCE_BUDGET.longTaskMaxMs}ms` });
  return checks;
}
