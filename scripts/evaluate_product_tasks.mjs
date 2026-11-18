import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const TASK_EVALUATION_SUITE = "product-task-evaluation/1";

export const HUMAN_DECISIONS = Object.freeze([
  "accepted_as_is",
  "accepted_with_minor_edits",
  "needs_major_revision",
  "rejected",
  "abandoned",
  "failed",
  "not_run",
  "blocked_by_prior_stage",
  "unsupported",
]);

export const ELIGIBLE_ATTEMPTED_DECISIONS = new Set([
  "accepted_as_is",
  "accepted_with_minor_edits",
  "needs_major_revision",
  "rejected",
  "abandoned",
  "failed",
]);

export const ACCEPTED_DECISIONS = new Set([
  "accepted_as_is",
  "accepted_with_minor_edits",
]);

export const EXCLUDED_NON_ATTEMPT_DECISIONS = new Set([
  "not_run",
  "blocked_by_prior_stage",
  "unsupported",
]);

const HUMAN_DECISION_SET = new Set(HUMAN_DECISIONS);
const PHASE_NAMES = ["planning", "generationAndRepair", "modelReview", "otherOverhead"];
const PHASE_NAME_SET = new Set(PHASE_NAMES);
const PHASE_METRIC_KEYS = ["requests", "seconds", "tokens"];
const PHASE_METRIC_KEY_SET = new Set(PHASE_METRIC_KEYS);
const FACTUAL_FINDING_PATTERN =
  /(?:unsubstantiated[_-]?facts?|factual[_-]?(?:inventions?|errors?|defects?|fidelity)|invented[_-]?facts?|fabricated[_-]?(?:facts?|details?|rules?|editions?))/iu;

function deepFreeze(value) {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function validateOptionalNonNegativeNumber(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${fieldName} must be a finite non-negative number or null`);
  }
  return value;
}

function validatePhaseBreakdown(phaseBreakdown) {
  if (phaseBreakdown === undefined || phaseBreakdown === null) {
    return null;
  }
  if (!isPlainObject(phaseBreakdown)) {
    throw new Error("phaseBreakdown must be a plain object or null");
  }
  for (const key of Object.keys(phaseBreakdown)) {
    if (!PHASE_NAME_SET.has(key)) {
      throw new Error(`Unsupported phaseBreakdown key "${key}"`);
    }
  }
  const normalized = {};
  for (const phaseName of PHASE_NAMES) {
    if (!Object.hasOwn(phaseBreakdown, phaseName) || phaseBreakdown[phaseName] === undefined || phaseBreakdown[phaseName] === null) {
      normalized[phaseName] = null;
      continue;
    }
    const phaseValue = phaseBreakdown[phaseName];
    if (!isPlainObject(phaseValue)) {
      throw new Error(`phaseBreakdown.${phaseName} must be a plain object or null`);
    }
    for (const metricKey of Object.keys(phaseValue)) {
      if (!PHASE_METRIC_KEY_SET.has(metricKey)) {
        throw new Error(`Unsupported metric "${metricKey}" in phaseBreakdown.${phaseName}`);
      }
    }
    const normalizedPhase = {};
    for (const metricKey of PHASE_METRIC_KEYS) {
      if (Object.hasOwn(phaseValue, metricKey)) {
        normalizedPhase[metricKey] = validateOptionalNonNegativeNumber(
          phaseValue[metricKey],
          `phaseBreakdown.${phaseName}.${metricKey}`,
        );
      }
    }
    normalized[phaseName] = normalizedPhase;
  }
  return normalized;
}

function validateQualityFindings(qualityFindings) {
  if (qualityFindings === undefined) {
    return [];
  }
  if (!Array.isArray(qualityFindings)) {
    throw new Error("qualityFindings must be an array when present");
  }
  return qualityFindings.map((entry, index) => {
    if (typeof entry === "string") {
      if (entry.trim() === "") {
        throw new Error(`qualityFindings[${index}] must not be an empty string`);
      }
      return entry.trim();
    }
    if (!isPlainObject(entry)) {
      throw new Error(`qualityFindings[${index}] must be a non-empty string or plain object`);
    }
    for (const field of ["code", "kind", "message", "detail"]) {
      if (entry[field] !== undefined && entry[field] !== null && typeof entry[field] !== "string") {
        throw new Error(`qualityFindings[${index}].${field} must be a string`);
      }
    }
    const hasIdentifier = ["code", "kind", "message"].some(
      (field) => typeof entry[field] === "string" && entry[field].trim() !== "",
    );
    if (!hasIdentifier) {
      throw new Error(`qualityFindings[${index}] object must include a non-empty code, kind, or message`);
    }
    return { ...entry };
  });
}

function isFactualInventionFinding(finding) {
  if (typeof finding === "string") {
    return FACTUAL_FINDING_PATTERN.test(finding);
  }
  return ["code", "kind", "message", "detail"].some(
    (field) => typeof finding[field] === "string" && FACTUAL_FINDING_PATTERN.test(finding[field]),
  );
}

function roundDecimal(value, places = 6) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function createDecisionCounter() {
  const counts = {};
  for (const decision of HUMAN_DECISIONS) {
    counts[decision] = 0;
  }
  return counts;
}

function summarizeStageDivergenceEntry(record) {
  return {
    stageKey: `${record.journeyId}:${record.caseId}`,
    runId: record.runId,
    journeyId: record.journeyId,
    caseId: record.caseId,
    attempt: record.attempt,
    operable: record.operable,
    modelApproved: record.modelApproved,
    humanDecision: record.humanDecision,
    qualityFindings: record.qualityFindings,
  };
}

function aggregateTimingAndTokens(records) {
  let recordsWithFirstVisiblePreview = 0;
  let firstVisiblePreviewSum = 0;
  let recordsWithReadySeconds = 0;
  let readySecondsSum = 0;
  let recordsWithPhaseBreakdown = 0;

  const phaseTotals = {
    planning: { requestsSum: 0, requestsCount: 0, secondsSum: 0, secondsCount: 0, tokensSum: 0, tokensCount: 0 },
    generationAndRepair: { requestsSum: 0, requestsCount: 0, secondsSum: 0, secondsCount: 0, tokensSum: 0, tokensCount: 0 },
    modelReview: { requestsSum: 0, requestsCount: 0, secondsSum: 0, secondsCount: 0, tokensSum: 0, tokensCount: 0 },
    otherOverhead: { requestsSum: 0, requestsCount: 0, secondsSum: 0, secondsCount: 0, tokensSum: 0, tokensCount: 0 },
  };

  for (const record of records) {
    if (typeof record.firstVisiblePreviewSeconds === "number") {
      recordsWithFirstVisiblePreview += 1;
      firstVisiblePreviewSum += record.firstVisiblePreviewSeconds;
    }
    if (typeof record.readySeconds === "number") {
      recordsWithReadySeconds += 1;
      readySecondsSum += record.readySeconds;
    }
    if (record.phaseBreakdown !== null) {
      let hasNumericPhaseMetric = false;
      for (const phaseName of PHASE_NAMES) {
        const phase = record.phaseBreakdown[phaseName];
        if (!phase) {
          continue;
        }
        const accumulator = phaseTotals[phaseName];
        if (typeof phase.requests === "number") {
          accumulator.requestsSum += phase.requests;
          accumulator.requestsCount += 1;
          hasNumericPhaseMetric = true;
        }
        if (typeof phase.seconds === "number") {
          accumulator.secondsSum += phase.seconds;
          accumulator.secondsCount += 1;
          hasNumericPhaseMetric = true;
        }
        if (typeof phase.tokens === "number") {
          accumulator.tokensSum += phase.tokens;
          accumulator.tokensCount += 1;
          hasNumericPhaseMetric = true;
        }
      }
      if (hasNumericPhaseMetric) {
        recordsWithPhaseBreakdown += 1;
      }
    }
  }

  let hasAnyPhaseSeconds = false;
  let totalPhaseSecondsRaw = 0;
  let hasAnyPhaseTokens = false;
  let totalTokens = 0;

  const phases = {};
  for (const phaseName of PHASE_NAMES) {
    const acc = phaseTotals[phaseName];
    if (acc.secondsCount > 0) {
      hasAnyPhaseSeconds = true;
      totalPhaseSecondsRaw += acc.secondsSum;
    }
    if (acc.tokensCount > 0) {
      hasAnyPhaseTokens = true;
      totalTokens += acc.tokensSum;
    }
    if (phaseName === "otherOverhead") {
      phases[phaseName] = {
        seconds: acc.secondsCount > 0 ? roundDecimal(acc.secondsSum) : null,
      };
    } else {
      phases[phaseName] = {
        requests: acc.requestsCount > 0 ? acc.requestsSum : null,
        seconds: acc.secondsCount > 0 ? roundDecimal(acc.secondsSum) : null,
        tokens: acc.tokensCount > 0 ? acc.tokensSum : null,
      };
    }
  }

  const totalPhaseSeconds = hasAnyPhaseSeconds ? roundDecimal(totalPhaseSecondsRaw) : null;
  const computeSharePercent = (phaseName) => {
    if (totalPhaseSeconds === null || totalPhaseSeconds <= 0 || phaseTotals[phaseName].secondsCount === 0) {
      return null;
    }
    return roundDecimal((phaseTotals[phaseName].secondsSum / totalPhaseSecondsRaw) * 100, 2);
  };

  return {
    recordsWithFirstVisiblePreview,
    totalFirstVisiblePreviewSeconds: recordsWithFirstVisiblePreview > 0 ? roundDecimal(firstVisiblePreviewSum) : null,
    averageFirstVisiblePreviewSeconds: recordsWithFirstVisiblePreview > 0
      ? roundDecimal(firstVisiblePreviewSum / recordsWithFirstVisiblePreview)
      : null,
    recordsWithReadySeconds,
    totalReadySeconds: recordsWithReadySeconds > 0 ? roundDecimal(readySecondsSum) : null,
    averageReadySeconds: recordsWithReadySeconds > 0 ? roundDecimal(readySecondsSum / recordsWithReadySeconds) : null,
    recordsWithPhaseBreakdown,
    totalSeconds: totalPhaseSeconds,
    totalPhaseSeconds,
    totalTokens: hasAnyPhaseTokens ? totalTokens : null,
    phases,
    planningSharePercent: computeSharePercent("planning"),
    generationAndRepairSharePercent: computeSharePercent("generationAndRepair"),
    modelReviewSharePercent: computeSharePercent("modelReview"),
    otherOverheadSharePercent: computeSharePercent("otherOverhead"),
  };
}

export function validateTaskAttemptRecord(record) {
  if (!isPlainObject(record)) {
    throw new Error("Task attempt record must be a plain object");
  }
  if (record.suite !== TASK_EVALUATION_SUITE) {
    throw new Error(`Unsupported suite "${String(record.suite)}"; expected "${TASK_EVALUATION_SUITE}"`);
  }

  const runId = requireNonEmptyString(record.runId, "runId");
  const journeyId = requireNonEmptyString(record.journeyId, "journeyId");
  const caseId = requireNonEmptyString(record.caseId, "caseId");

  if (typeof record.attempt !== "number" || !Number.isSafeInteger(record.attempt) || record.attempt <= 0) {
    throw new Error("attempt must be a positive integer");
  }

  for (const requiredKey of ["operable", "modelApproved", "humanDecision"]) {
    if (!Object.hasOwn(record, requiredKey)) {
      throw new Error(`Record must explicitly include independent key "${requiredKey}"`);
    }
  }

  if (record.operable !== null && typeof record.operable !== "boolean") {
    throw new Error("operable must be a boolean or null");
  }
  if (record.modelApproved !== null && typeof record.modelApproved !== "boolean") {
    throw new Error("modelApproved must be a boolean or null");
  }
  if (typeof record.humanDecision !== "string" || !HUMAN_DECISION_SET.has(record.humanDecision)) {
    throw new Error(`humanDecision must be one of: ${HUMAN_DECISIONS.join(", ")}`);
  }

  let reviewerType = null;
  if (record.reviewerType !== undefined && record.reviewerType !== null) {
    reviewerType = requireNonEmptyString(record.reviewerType, "reviewerType");
    if (reviewerType.toLowerCase() === "agent" && ACCEPTED_DECISIONS.has(record.humanDecision)) {
      throw new Error(
        `reviewerType "agent" cannot record human acceptance ("${record.humanDecision}"); agent inspection cannot substitute for human acceptance`,
      );
    }
  }

  const firstVisiblePreviewSeconds = validateOptionalNonNegativeNumber(
    record.firstVisiblePreviewSeconds,
    "firstVisiblePreviewSeconds",
  );
  const readySeconds = validateOptionalNonNegativeNumber(record.readySeconds, "readySeconds");
  const phaseBreakdown = validatePhaseBreakdown(record.phaseBreakdown);
  const qualityFindings = validateQualityFindings(record.qualityFindings);

  return {
    ...record,
    runId,
    journeyId,
    caseId,
    reviewerType,
    firstVisiblePreviewSeconds,
    readySeconds,
    phaseBreakdown,
    qualityFindings,
  };
}

export function summarizeEvaluationSuite(records) {
  if (!Array.isArray(records)) {
    throw new Error("records must be an array");
  }

  const validatedRecords = records.map((record, index) => {
    try {
      return validateTaskAttemptRecord(record);
    } catch (error) {
      throw new Error(`Invalid record at index ${index}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  const attemptDecisionCounts = createDecisionCounter();
  const stageBuckets = new Map();

  for (let index = 0; index < validatedRecords.length; index += 1) {
    const record = validatedRecords[index];
    attemptDecisionCounts[record.humanDecision] += 1;
    const stageKey = `${record.journeyId}:${record.caseId}`;
    let entries = stageBuckets.get(stageKey);
    if (!entries) {
      entries = [];
      stageBuckets.set(stageKey, entries);
    }
    entries.push({ record, index });
  }

  const decisionCounts = createDecisionCounter();
  const stages = [];
  const modelApprovedButFactuallyFlawed = [];
  const operableButModelRejected = [];
  const modelApprovedButHumanRejected = [];

  let attemptedEligibleStages = 0;
  let operableCount = 0;
  let modelApprovedCount = 0;
  let humanAcceptedCount = 0;

  for (const [stageKey, entries] of stageBuckets.entries()) {
    entries.sort((left, right) => left.record.attempt - right.record.attempt || left.index - right.index);
    const latest = entries[entries.length - 1].record;

    decisionCounts[latest.humanDecision] += 1;
    if (ELIGIBLE_ATTEMPTED_DECISIONS.has(latest.humanDecision)) {
      attemptedEligibleStages += 1;
    }
    if (latest.operable === true) {
      operableCount += 1;
    }
    if (latest.modelApproved === true) {
      modelApprovedCount += 1;
    }
    if (ACCEPTED_DECISIONS.has(latest.humanDecision)) {
      humanAcceptedCount += 1;
    }

    if (latest.modelApproved === true && latest.qualityFindings.some(isFactualInventionFinding)) {
      modelApprovedButFactuallyFlawed.push(summarizeStageDivergenceEntry(latest));
    }
    if (latest.operable === true && latest.modelApproved === false) {
      operableButModelRejected.push(summarizeStageDivergenceEntry(latest));
    }
    if (
      latest.modelApproved === true
      && (latest.humanDecision === "rejected" || latest.humanDecision === "needs_major_revision")
    ) {
      modelApprovedButHumanRejected.push(summarizeStageDivergenceEntry(latest));
    }

    stages.push({
      stageKey,
      journeyId: latest.journeyId,
      caseId: latest.caseId,
      attemptCount: entries.length,
      latestAttempt: latest.attempt,
      attemptDecisions: entries.map((entry) => ({
        attempt: entry.record.attempt,
        runId: entry.record.runId,
        humanDecision: entry.record.humanDecision,
        operable: entry.record.operable,
        modelApproved: entry.record.modelApproved,
      })),
      operable: latest.operable,
      modelApproved: latest.modelApproved,
      humanDecision: latest.humanDecision,
    });
  }

  const acceptedCount = decisionCounts.accepted_as_is + decisionCounts.accepted_with_minor_edits;
  const adoptionRate = attemptedEligibleStages > 0 ? acceptedCount / attemptedEligibleStages : null;
  const excludedCounts = {
    not_run: decisionCounts.not_run,
    blocked_by_prior_stage: decisionCounts.blocked_by_prior_stage,
    unsupported: decisionCounts.unsupported,
  };

  return {
    suite: TASK_EVALUATION_SUITE,
    totalAttemptRecords: validatedRecords.length,
    uniqueStages: stageBuckets.size,
    attemptedEligibleStages,
    decisionCounts,
    attemptDecisionCounts,
    acceptedCount,
    adoptionRate,
    excludedCounts,
    operableCount,
    modelApprovedCount,
    humanAcceptedCount,
    divergences: {
      modelApprovedButFactuallyFlawed,
      operableButModelRejected,
      modelApprovedButHumanRejected,
    },
    timingAndTokens: aggregateTimingAndTokens(validatedRecords),
    stages,
  };
}

export const BASELINE_REGRESSION_CASES = deepFreeze([
  {
    suite: TASK_EVALUATION_SUITE,
    runId: "baseline-0a1ebfb-film-night",
    journeyId: "baseline-native-poster",
    caseId: "film-night-0a1ebfb",
    attempt: 1,
    inputProvenance: "archived-m2d-baseline-0a1ebfb",
    productCommitOrRelease: "0a1ebfba918609335ed2748a24d88509b1355f0c",
    runtime: "authenticated HTTP native rendering",
    providerAndModel: "Copilot gpt-5.6-sol",
    firstVisiblePreviewSeconds: null,
    readySeconds: null,
    phaseBreakdown: null,
    reviewerRole: "factual-fidelity-audit",
    reviewerType: "independent-audit",
    operable: true,
    modelApproved: true,
    humanDecision: "rejected",
    qualityFindings: [
      {
        code: "unsubstantiated_fact",
        detail: "VOL. 013 / 请提前15分钟入场",
      },
    ],
    feedback: [
      "Operable 1080x1440 editable text and automatic model review approved, but fabricated VOL. 013 and rule 请提前15分钟入场.",
    ],
    evidence: [
      "output/milestones/native-quality-baseline/main-0a1ebfb-film-night-160715a4/agent-assessment.zh-CN.md",
    ],
  },
  {
    suite: TASK_EVALUATION_SUITE,
    runId: "baseline-12d0cb5-web-closeout",
    journeyId: "baseline-web-closeout",
    caseId: "web-closeout-12d0cb5",
    attempt: 1,
    inputProvenance: "archived-web-closeout-live-12d0cb5",
    productCommitOrRelease: "12d0cb597963a8d6a06409aa38834ee810a3fd00",
    runtime: "Canvas Web",
    firstVisiblePreviewSeconds: 93.7,
    readySeconds: 506.7,
    phaseBreakdown: null,
    reviewerType: null,
    operable: true,
    modelApproved: false,
    humanDecision: "not_run",
    qualityFindings: [
      {
        code: "generation_visual_review_failed",
        detail: "Visual review did not pass",
      },
    ],
    feedback: [
      "Core Web interactions passed independent browser checks while visual review did not pass.",
    ],
    evidence: [
      "output/ci-evidence/web-closeout-live-12d0cb5-20261106/live-summary.json",
    ],
  },
  {
    suite: TASK_EVALUATION_SUITE,
    runId: "baseline-c23cf3a-a02-timing",
    journeyId: "baseline-core-journey-a02",
    caseId: "a02-timing-c23cf3a",
    attempt: 1,
    inputProvenance: "archived-a02-timing-analysis-c23cf3a",
    productCommitOrRelease: "c23cf3ae4ec166e5c87f9ebb9f281b49205f86db",
    runtime: "concurrent CI Web",
    firstVisiblePreviewSeconds: 85.026,
    readySeconds: 449.404,
    phaseBreakdown: {
      planning: { requests: 1, seconds: 11.75, tokens: 13032 },
      generationAndRepair: { requests: 4, seconds: 252.267, tokens: 114595 },
      modelReview: { requests: 6, seconds: 149.894, tokens: 117561 },
      otherOverhead: { seconds: 35.493 },
    },
    reviewerType: null,
    operable: true,
    modelApproved: false,
    humanDecision: "not_run",
    qualityFindings: [
      {
        code: "native_select_probe_gap",
        detail: "Final candidate stayed unapproved due to a native <select> probe gap",
      },
    ],
    feedback: [
      "First unapproved draft saved at 85.026s; ready at 449.404s across 245,188 provider-reported tokens.",
    ],
    evidence: [
      "output/milestones/core-journey-acceptance/a02-timing-analysis-c23cf3a/analysis.md",
    ],
  },
]);

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

export function verifyBaselineRegressions() {
  const validated = BASELINE_REGRESSION_CASES.map((record) => validateTaskAttemptRecord(record));
  assertCondition(validated.length === 3, `Expected 3 baseline cases, found ${validated.length}`);

  const summary = summarizeEvaluationSuite(validated);
  assertCondition(summary.totalAttemptRecords === 3, `Expected 3 totalAttemptRecords, got ${summary.totalAttemptRecords}`);
  assertCondition(summary.uniqueStages === 3, `Expected 3 uniqueStages, got ${summary.uniqueStages}`);
  assertCondition(summary.operableCount === 3, `Expected operableCount=3, got ${summary.operableCount}`);
  assertCondition(summary.modelApprovedCount === 1, `Expected modelApprovedCount=1, got ${summary.modelApprovedCount}`);
  assertCondition(summary.humanAcceptedCount === 0, `Expected humanAcceptedCount=0, got ${summary.humanAcceptedCount}`);

  const factualIds = summary.divergences.modelApprovedButFactuallyFlawed.map((entry) => entry.runId);
  assertCondition(
    factualIds.length === 1 && factualIds[0] === "baseline-0a1ebfb-film-night",
    `Expected film-night in modelApprovedButFactuallyFlawed, got ${JSON.stringify(factualIds)}`,
  );

  const rejectedIds = summary.divergences.operableButModelRejected.map((entry) => entry.runId);
  assertCondition(
    rejectedIds.length === 2
      && rejectedIds.includes("baseline-12d0cb5-web-closeout")
      && rejectedIds.includes("baseline-c23cf3a-a02-timing"),
    `Expected 12d0cb5 and c23cf3a in operableButModelRejected, got ${JSON.stringify(rejectedIds)}`,
  );

  const humanRejectedIds = summary.divergences.modelApprovedButHumanRejected.map((entry) => entry.runId);
  assertCondition(
    humanRejectedIds.length === 1 && humanRejectedIds[0] === "baseline-0a1ebfb-film-night",
    `Expected film-night in modelApprovedButHumanRejected, got ${JSON.stringify(humanRejectedIds)}`,
  );

  const a02Record = validated.find((entry) => entry.runId === "baseline-c23cf3a-a02-timing");
  assertCondition(a02Record !== undefined, "Missing A02 baseline record");
  const a02Summary = summarizeEvaluationSuite([a02Record]);
  const a02Timing = a02Summary.timingAndTokens;

  assertCondition(a02Timing.totalTokens === 245188, `Expected A02 totalTokens=245188, got ${a02Timing.totalTokens}`);
  assertCondition(a02Timing.totalPhaseSeconds === 449.404, `Expected A02 totalPhaseSeconds=449.404, got ${a02Timing.totalPhaseSeconds}`);
  assertCondition(a02Timing.planningSharePercent === 2.61, `Expected A02 planningSharePercent=2.61, got ${a02Timing.planningSharePercent}`);
  assertCondition(
    a02Timing.generationAndRepairSharePercent === 56.13,
    `Expected A02 generationAndRepairSharePercent=56.13, got ${a02Timing.generationAndRepairSharePercent}`,
  );
  assertCondition(
    a02Timing.modelReviewSharePercent === 33.35,
    `Expected A02 modelReviewSharePercent=33.35, got ${a02Timing.modelReviewSharePercent}`,
  );
  assertCondition(
    a02Timing.otherOverheadSharePercent === 7.9,
    `Expected A02 otherOverheadSharePercent=7.9, got ${a02Timing.otherOverheadSharePercent}`,
  );

  assertCondition(
    summary.timingAndTokens.totalTokens === 245188
      && summary.timingAndTokens.generationAndRepairSharePercent === 56.13
      && summary.timingAndTokens.modelReviewSharePercent === 33.35,
    "Combined suite phase share calculations drifted from A02 baseline",
  );

  return {
    ok: true,
    suite: TASK_EVALUATION_SUITE,
    baselineCount: validated.length,
    summary,
    a02TimingSummary: a02Timing,
  };
}

function parseCliArgs(argv) {
  if (argv.length === 0) {
    throw new Error("Usage: node scripts/evaluate_product_tasks.mjs [--verify-baselines | --summarize <file1.json> [<file2.json> ...]]");
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    return { mode: "help" };
  }

  let mode = null;
  const files = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--verify-baselines") {
      if (mode !== null && mode !== "verify") {
        throw new Error("--verify-baselines cannot be combined with --summarize");
      }
      mode = "verify";
      continue;
    }
    if (arg === "--summarize") {
      if (mode === "verify") {
        throw new Error("--summarize cannot be combined with --verify-baselines");
      }
      mode = "summarize";
      let consumed = 0;
      while (index + 1 < argv.length && !argv[index + 1].startsWith("--")) {
        index += 1;
        files.push(argv[index]);
        consumed += 1;
      }
      if (consumed === 0) {
        throw new Error("--summarize requires at least one JSON file path");
      }
      continue;
    }
    throw new Error(`Unsupported argument: ${arg}`);
  }

  if (mode === "verify") {
    return { mode: "verify" };
  }
  if (mode === "summarize") {
    return { mode: "summarize", files };
  }
  throw new Error("Missing mode: specify --verify-baselines or --summarize <file1.json> [...]");
}

function readRecordsFromFiles(filePaths) {
  const records = [];
  for (const filePath of filePaths) {
    const resolvedPath = resolve(process.cwd(), filePath);
    const raw = readFileSync(resolvedPath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (Array.isArray(parsed)) {
      records.push(...parsed);
    } else if (isPlainObject(parsed)) {
      records.push(parsed);
    } else {
      throw new Error(`${filePath} must contain a JSON record object or an array of record objects`);
    }
  }
  return records;
}

function main(argv) {
  const parsedArgs = parseCliArgs(argv);
  if (parsedArgs.mode === "help") {
    process.stdout.write(
      "Usage: node scripts/evaluate_product_tasks.mjs [--verify-baselines | --summarize <file1.json> [<file2.json> ...]]\n",
    );
    return;
  }
  if (parsedArgs.mode === "verify") {
    const result = verifyBaselineRegressions();
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const records = readRecordsFromFiles(parsedArgs.files);
  const summary = summarizeEvaluationSuite(records);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
