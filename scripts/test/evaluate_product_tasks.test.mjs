import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ACCEPTED_DECISIONS,
  BASELINE_REGRESSION_CASES,
  ELIGIBLE_ATTEMPTED_DECISIONS,
  EXCLUDED_NON_ATTEMPT_DECISIONS,
  HUMAN_DECISIONS,
  TASK_EVALUATION_SUITE,
  summarizeEvaluationSuite,
  validateTaskAttemptRecord,
  verifyBaselineRegressions,
} from "../evaluate_product_tasks.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = resolve(REPO_ROOT, "scripts/evaluate_product_tasks.mjs");

function makeRecord(overrides = {}) {
  return {
    suite: TASK_EVALUATION_SUITE,
    runId: "run-001",
    journeyId: "A",
    caseId: "PM-01",
    attempt: 1,
    operable: true,
    modelApproved: true,
    humanDecision: "accepted_as_is",
    reviewerType: "target-user",
    firstVisiblePreviewSeconds: null,
    readySeconds: null,
    phaseBreakdown: null,
    qualityFindings: [],
    ...overrides,
  };
}

function createTempDir(context, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
}

test("exports expected suite constant and decision sets", () => {
  assert.equal(TASK_EVALUATION_SUITE, "product-task-evaluation/1");
  assert.deepEqual(HUMAN_DECISIONS, [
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
  assert.deepEqual([...ACCEPTED_DECISIONS], ["accepted_as_is", "accepted_with_minor_edits"]);
  assert.deepEqual([...ELIGIBLE_ATTEMPTED_DECISIONS], [
    "accepted_as_is",
    "accepted_with_minor_edits",
    "needs_major_revision",
    "rejected",
    "abandoned",
    "failed",
  ]);
  assert.deepEqual([...EXCLUDED_NON_ATTEMPT_DECISIONS], [
    "not_run",
    "blocked_by_prior_stage",
    "unsupported",
  ]);
});

test("validateTaskAttemptRecord enforces independent outcome keys and schema fields", () => {
  const valid = validateTaskAttemptRecord(makeRecord());
  assert.equal(valid.suite, TASK_EVALUATION_SUITE);
  assert.equal(valid.operable, true);
  assert.equal(valid.modelApproved, true);
  assert.equal(valid.humanDecision, "accepted_as_is");

  const nullableTemplate = validateTaskAttemptRecord({
    suite: TASK_EVALUATION_SUITE,
    runId: "template-run",
    journeyId: "A",
    caseId: "PM-01",
    attempt: 1,
    operable: null,
    modelApproved: null,
    humanDecision: "not_run",
    firstVisiblePreviewSeconds: null,
    readySeconds: null,
    phaseBreakdown: {
      planning: { requests: null, seconds: null, tokens: null },
      generationAndRepair: { requests: null, seconds: null, tokens: null },
      modelReview: { requests: null, seconds: null, tokens: null },
      otherOverhead: { seconds: null },
    },
    qualityFindings: [],
  });
  assert.equal(nullableTemplate.humanDecision, "not_run");

  assert.throws(() => validateTaskAttemptRecord(null), /plain object/u);
  assert.throws(() => validateTaskAttemptRecord([]), /plain object/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ suite: "other/1" })), /Unsupported suite/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ runId: "  " })), /runId/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ journeyId: "" })), /journeyId/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ caseId: null })), /caseId/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ attempt: 0 })), /positive integer/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ attempt: 1.5 })), /positive integer/u);

  for (const missingKey of ["operable", "modelApproved", "humanDecision"]) {
    const partial = makeRecord();
    delete partial[missingKey];
    assert.throws(
      () => validateTaskAttemptRecord(partial),
      new RegExp(`missing|include.*${missingKey}`, "u"),
      `Expected missing ${missingKey} to be rejected`,
    );
  }

  const inheritedProto = { operable: true, modelApproved: true, humanDecision: "not_run" };
  const derived = Object.create(inheritedProto);
  Object.assign(derived, {
    suite: TASK_EVALUATION_SUITE,
    runId: "r-proto",
    journeyId: "A",
    caseId: "PM-01",
    attempt: 1,
  });
  assert.throws(() => validateTaskAttemptRecord(derived), /plain object/u);

  assert.throws(() => validateTaskAttemptRecord(makeRecord({ operable: "true" })), /operable/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ modelApproved: 1 })), /modelApproved/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ humanDecision: "passed" })), /humanDecision/u);

  assert.throws(
    () => validateTaskAttemptRecord(makeRecord({ firstVisiblePreviewSeconds: -0.1 })),
    /firstVisiblePreviewSeconds/u,
  );
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ readySeconds: Number.POSITIVE_INFINITY })), /readySeconds/u);
  assert.throws(
    () => validateTaskAttemptRecord(makeRecord({ phaseBreakdown: { planning: { seconds: -1 } } })),
    /phaseBreakdown\.planning\.seconds/u,
  );
  assert.throws(
    () => validateTaskAttemptRecord(makeRecord({ phaseBreakdown: { unknownPhase: { seconds: 1 } } })),
    /Unsupported phaseBreakdown key/u,
  );
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ qualityFindings: "invalid" })), /qualityFindings/u);
  assert.throws(() => validateTaskAttemptRecord(makeRecord({ qualityFindings: [{ detail: "no code" }] })), /code, kind, or message/u);
});

test("validateTaskAttemptRecord forbids agent reviewerType from claiming human acceptance", () => {
  for (const decision of ["accepted_as_is", "accepted_with_minor_edits"]) {
    assert.throws(
      () => validateTaskAttemptRecord(makeRecord({ reviewerType: "agent", humanDecision: decision })),
      /agent inspection cannot substitute for human acceptance/iu,
    );
    assert.throws(
      () => validateTaskAttemptRecord(makeRecord({ reviewerType: " Agent ", humanDecision: decision })),
      /agent inspection cannot substitute for human acceptance/iu,
    );
  }

  for (const unresolved of ["not_run", "rejected", "needs_major_revision", "failed", "abandoned"]) {
    const validated = validateTaskAttemptRecord(makeRecord({ reviewerType: "agent", humanDecision: unresolved }));
    assert.equal(validated.humanDecision, unresolved);
  }
});

test("summarizeEvaluationSuite enforces denominator rules, retry deduplication, and keeps failure visibility", () => {
  const records = [
    // Retried stage passed on attempt 2 out-of-order in input: counted once in denominator.
    makeRecord({
      runId: "r-a1-attempt2",
      journeyId: "A",
      caseId: "PM-01",
      attempt: 2,
      humanDecision: "accepted_as_is",
    }),
    makeRecord({
      runId: "r-a1-attempt1",
      journeyId: "A",
      caseId: "PM-01",
      attempt: 1,
      operable: false,
      modelApproved: false,
      humanDecision: "failed",
    }),
    // Accepted with minor edits stays in acceptedCount & attemptedEligibleStages.
    makeRecord({
      runId: "r-a2",
      journeyId: "A",
      caseId: "PM-02",
      attempt: 1,
      humanDecision: "accepted_with_minor_edits",
    }),
    // Failed and abandoned MUST stay in attemptedEligibleStages denominator.
    makeRecord({
      runId: "r-b1",
      journeyId: "B",
      caseId: "PM-06",
      attempt: 1,
      operable: false,
      modelApproved: false,
      humanDecision: "failed",
    }),
    makeRecord({
      runId: "r-b2",
      journeyId: "B",
      caseId: "PM-07",
      attempt: 1,
      operable: null,
      modelApproved: null,
      humanDecision: "abandoned",
    }),
    // Excluded non-attempts must stay visible without entering attemptedEligibleStages.
    makeRecord({
      runId: "r-b3",
      journeyId: "B",
      caseId: "PM-08",
      attempt: 1,
      operable: null,
      modelApproved: null,
      humanDecision: "blocked_by_prior_stage",
    }),
    makeRecord({
      runId: "r-c1",
      journeyId: "C",
      caseId: "PM-11",
      attempt: 1,
      operable: null,
      modelApproved: null,
      humanDecision: "not_run",
    }),
    makeRecord({
      runId: "r-d1",
      journeyId: "D",
      caseId: "PM-16",
      attempt: 1,
      operable: null,
      modelApproved: null,
      humanDecision: "unsupported",
    }),
  ];

  const summary = summarizeEvaluationSuite(records);

  assert.equal(summary.totalAttemptRecords, 8);
  assert.equal(summary.uniqueStages, 7);
  assert.equal(summary.attemptedEligibleStages, 4);
  assert.equal(summary.acceptedCount, 2);
  assert.equal(summary.humanAcceptedCount, 2);
  assert.equal(summary.adoptionRate, 0.5);
  assert.deepEqual(summary.excludedCounts, {
    not_run: 1,
    blocked_by_prior_stage: 1,
    unsupported: 1,
  });
  assert.equal(summary.decisionCounts.accepted_as_is, 1);
  assert.equal(summary.decisionCounts.accepted_with_minor_edits, 1);
  assert.equal(summary.decisionCounts.failed, 1);
  assert.equal(summary.decisionCounts.abandoned, 1);
  // Earlier attempt failure remains visible at attempt level.
  assert.equal(summary.attemptDecisionCounts.failed, 2);
  assert.equal(summary.operableCount, 2);
  assert.equal(summary.modelApprovedCount, 2);
});

test("summarizeEvaluationSuite detects three-state divergences and aggregates timings and tokens", () => {
  const summary = summarizeEvaluationSuite([
    makeRecord({
      runId: "div-factual-string",
      journeyId: "A",
      caseId: "PM-01",
      operable: true,
      modelApproved: true,
      humanDecision: "needs_major_revision",
      qualityFindings: ["unsubstantiated_fact"],
      firstVisiblePreviewSeconds: 10,
      readySeconds: 40,
      phaseBreakdown: {
        planning: { requests: 1, seconds: 4, tokens: 100 },
        generationAndRepair: { requests: 2, seconds: 20, tokens: 500 },
        modelReview: { requests: 1, seconds: 10, tokens: 300 },
        otherOverhead: { seconds: 6 },
      },
    }),
    makeRecord({
      runId: "div-operable-only",
      journeyId: "A",
      caseId: "PM-02",
      operable: true,
      modelApproved: false,
      humanDecision: "not_run",
      qualityFindings: [{ code: "generation_visual_review_failed", detail: "Contrast check failed" }],
      firstVisiblePreviewSeconds: 20,
      readySeconds: 60,
      phaseBreakdown: {
        planning: { requests: 1, seconds: 6, tokens: 200 },
        generationAndRepair: { requests: 3, seconds: 30, tokens: 800 },
        modelReview: { requests: 2, seconds: 20, tokens: 400 },
        otherOverhead: { seconds: 4 },
      },
    }),
    makeRecord({
      runId: "div-human-rejected-only",
      journeyId: "A",
      caseId: "PM-03",
      operable: true,
      modelApproved: true,
      humanDecision: "rejected",
      qualityFindings: [{ kind: "usability", message: "Primary CTA hidden at 390px" }],
    }),
  ]);

  assert.equal(summary.operableCount, 3);
  assert.equal(summary.modelApprovedCount, 2);
  assert.equal(summary.humanAcceptedCount, 0);

  assert.deepEqual(
    summary.divergences.modelApprovedButFactuallyFlawed.map((entry) => entry.runId),
    ["div-factual-string"],
  );
  assert.deepEqual(
    summary.divergences.operableButModelRejected.map((entry) => entry.runId),
    ["div-operable-only"],
  );
  assert.deepEqual(
    summary.divergences.modelApprovedButHumanRejected.map((entry) => entry.runId),
    ["div-factual-string", "div-human-rejected-only"],
  );

  assert.equal(summary.timingAndTokens.recordsWithFirstVisiblePreview, 2);
  assert.equal(summary.timingAndTokens.totalFirstVisiblePreviewSeconds, 30);
  assert.equal(summary.timingAndTokens.averageFirstVisiblePreviewSeconds, 15);
  assert.equal(summary.timingAndTokens.recordsWithReadySeconds, 2);
  assert.equal(summary.timingAndTokens.totalReadySeconds, 100);
  assert.equal(summary.timingAndTokens.averageReadySeconds, 50);
  assert.equal(summary.timingAndTokens.recordsWithPhaseBreakdown, 2);
  assert.equal(summary.timingAndTokens.totalPhaseSeconds, 100);
  assert.equal(summary.timingAndTokens.totalTokens, 2300);
  assert.equal(summary.timingAndTokens.planningSharePercent, 10);
  assert.equal(summary.timingAndTokens.generationAndRepairSharePercent, 50);
  assert.equal(summary.timingAndTokens.modelReviewSharePercent, 30);
  assert.equal(summary.timingAndTokens.otherOverheadSharePercent, 10);

  const emptySummary = summarizeEvaluationSuite([]);
  assert.equal(emptySummary.adoptionRate, null);
  assert.equal(emptySummary.timingAndTokens.totalTokens, null);
  assert.equal(emptySummary.timingAndTokens.totalPhaseSeconds, null);
  assert.equal(emptySummary.timingAndTokens.planningSharePercent, null);
});

test("verifyBaselineRegressions validates the three archived protocol cases and A02 breakdown", () => {
  assert.equal(BASELINE_REGRESSION_CASES.length, 3);
  const result = verifyBaselineRegressions();
  assert.equal(result.ok, true);
  assert.equal(result.baselineCount, 3);
  assert.deepEqual(
    result.summary.divergences.modelApprovedButFactuallyFlawed.map((entry) => entry.runId),
    ["baseline-0a1ebfb-film-night"],
  );
  assert.deepEqual(
    result.summary.divergences.operableButModelRejected.map((entry) => entry.runId),
    ["baseline-12d0cb5-web-closeout", "baseline-c23cf3a-a02-timing"],
  );
  assert.equal(result.a02TimingSummary.totalTokens, 245188);
  assert.equal(result.a02TimingSummary.totalReadySeconds, 449.404);
  assert.equal(result.a02TimingSummary.totalFirstVisiblePreviewSeconds, 85.026);
  assert.equal(result.a02TimingSummary.planningSharePercent, 2.61);
  assert.equal(result.a02TimingSummary.generationAndRepairSharePercent, 56.13);
  assert.equal(result.a02TimingSummary.modelReviewSharePercent, 33.35);
  assert.equal(result.a02TimingSummary.otherOverheadSharePercent, 7.9);
});

test("CLI --verify-baselines and --summarize execute and report errors cleanly", (context) => {
  const verifyRun = runCli(["--verify-baselines"]);
  assert.equal(verifyRun.status, 0, verifyRun.stderr);
  const verifyOutput = JSON.parse(verifyRun.stdout);
  assert.equal(verifyOutput.ok, true);
  assert.equal(verifyOutput.a02TimingSummary.totalTokens, 245188);

  const dir = createTempDir(context, "product-task-eval-cli-");
  const singleFile = join(dir, "single.json");
  const arrayFile = join(dir, "batch.json");
  writeFileSync(singleFile, JSON.stringify(makeRecord({ runId: "cli-single", journeyId: "A", caseId: "PM-01" })));
  writeFileSync(
    arrayFile,
    JSON.stringify([
      makeRecord({ runId: "cli-failed", journeyId: "B", caseId: "PM-06", humanDecision: "failed", operable: false, modelApproved: false }),
      makeRecord({ runId: "cli-not-run", journeyId: "C", caseId: "PM-11", humanDecision: "not_run", operable: null, modelApproved: null }),
    ]),
  );

  const summarizeRun = runCli(["--summarize", singleFile, arrayFile]);
  assert.equal(summarizeRun.status, 0, summarizeRun.stderr);
  const summarized = JSON.parse(summarizeRun.stdout);
  assert.equal(summarized.totalAttemptRecords, 3);
  assert.equal(summarized.uniqueStages, 3);
  assert.equal(summarized.attemptedEligibleStages, 2);
  assert.equal(summarized.acceptedCount, 1);
  assert.equal(summarized.adoptionRate, 0.5);
  assert.equal(summarized.excludedCounts.not_run, 1);

  const badFile = join(dir, "bad-agent.json");
  writeFileSync(badFile, JSON.stringify(makeRecord({ reviewerType: "agent", humanDecision: "accepted_as_is" })));
  const badRun = runCli(["--summarize", badFile]);
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /agent inspection cannot substitute for human acceptance/iu);

  const missingArgsRun = runCli([]);
  assert.equal(missingArgsRun.status, 1);
  assert.match(missingArgsRun.stderr, /Usage:/u);
});
