import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AgentLifecycleValidationError,
  computeRuntimeEventHash,
  evaluateHardGate,
  projectRuntimeEvent,
  validateAgentRun,
  validateAttempt,
  validateEvidenceReceipt,
  validateGeneration,
  validateGenerationRecipe,
  validateRuntimeEvent,
  type AgentPhase,
  type AttemptProjectionState,
  type EvidenceReceipt,
  type Generation,
  type GenerationRecipe,
  type RuntimeEvent,
} from "../src/index.js";

const DIGEST = `sha256:${"a".repeat(64)}`;
const NOW = "2026-07-20T00:00:00.000Z";
const LATER = "2026-07-21T00:00:00.000Z";

function budgets() {
  return { maxTokens: 1000, maxWallClockMs: 60000, maxCostMicros: 0 };
}

function generation(overrides: Partial<Generation> = {}): unknown {
  return {
    generationId: "gen-1",
    projectId: "proj-1",
    branchId: "branch-1",
    baseBranchHeadId: "head-1",
    promptRef: "prompt-1",
    intentBriefRevisionId: "intent-1",
    outputMode: "runnable_demo",
    scope: { allowedArtifactKinds: ["code_project"], authorizedPhases: ["interpret", "code", "build"] },
    status: "running",
    createdBy: "actor-1",
    createdAt: NOW,
    ...overrides,
  };
}

function recipe(overrides: Partial<GenerationRecipe> = {}): unknown {
  return {
    recipeId: "recipe-1",
    generationId: "gen-1",
    intentBriefRevisionId: "intent-1",
    projectContextRevisionId: "ctx-1",
    designSystemRevisionId: "ds-1",
    schemaRefs: ["schema-1"],
    referenceRefs: [],
    constraints: ["no external network"],
    rubricRef: "rubric-1",
    toolCapabilities: ["read_context", "propose_code"],
    budgets: budgets(),
    ...overrides,
  };
}

function phaseNode(id: string, phase: AgentPhase, dependsOn: string[] = []) {
  return {
    nodeId: id,
    phase,
    dependsOn,
    inputs: ["in"],
    outputs: ["out"],
    capabilities: ["read_context"],
    budgets: budgets(),
    idempotencyKey: `idem-${id}`,
  };
}

function agentRun(phaseDag: unknown[]) {
  return { runId: "run-1", generationId: "gen-1", recipeId: "recipe-1", providerId: "prov-1", phaseDag, status: "running", createdAt: NOW };
}

function runtimeEvent(overrides: Partial<Omit<RuntimeEvent, "eventHash">> = {}): RuntimeEvent {
  const base: Omit<RuntimeEvent, "eventHash"> = {
    attemptId: "attempt-1",
    fencingToken: 1,
    sequence: 1,
    phase: "build",
    status: "building",
    observedAt: NOW,
    payload: {},
    ...overrides,
  };
  return { ...base, eventHash: computeRuntimeEventHash(base) };
}

function state(overrides: Partial<AttemptProjectionState> = {}): AttemptProjectionState {
  return { fencingToken: 1, lastSequence: 0, status: "queued", ...overrides };
}

// --- Generation -----------------------------------------------------------

test("valid Generation passes", () => {
  assert.doesNotThrow(() => validateGeneration(generation()));
});

test("Generation rejects unknown field and bad output mode", () => {
  assert.throws(() => validateGeneration(generation({ extra: 1 } as unknown as Partial<Generation>)), /is not allowed/);
  assert.throws(() => validateGeneration(generation({ outputMode: "deploy" } as unknown as Partial<Generation>)), /is unsupported/);
});

// --- GenerationRecipe -----------------------------------------------------

test("valid GenerationRecipe passes; bad capability rejected", () => {
  assert.doesNotThrow(() => validateGenerationRecipe(recipe()));
  assert.throws(() => validateGenerationRecipe(recipe({ toolCapabilities: ["deploy"] } as unknown as Partial<GenerationRecipe>)), /is unsupported/);
});

test("GenerationRecipe rejects non-positive budget", () => {
  assert.throws(() => validateGenerationRecipe(recipe({ budgets: { maxTokens: 0, maxWallClockMs: 1, maxCostMicros: 0 } } as unknown as Partial<GenerationRecipe>)), /positive safe integer/);
});

// --- AgentRun + phase DAG -------------------------------------------------

test("valid AgentRun DAG passes with authorized phases", () => {
  const dag = [phaseNode("a", "interpret"), phaseNode("b", "code", ["a"]), phaseNode("c", "build", ["b"])];
  assert.doesNotThrow(() => validateAgentRun(agentRun(dag), ["interpret", "code", "build"]));
});

test("AgentRun rejects an unauthorized phase such as Deploy", () => {
  const dag = [phaseNode("a", "interpret"), phaseNode("b", "package", ["a"])];
  const err = (() => { try { validateAgentRun(agentRun(dag), ["interpret", "code"]); } catch (e) { return e; } })();
  assert.ok(err instanceof AgentLifecycleValidationError);
  assert.equal((err as AgentLifecycleValidationError).code, "unauthorized_phase");
});

test("AgentRun rejects unknown dependency, self-dependency, and cycles", () => {
  assert.throws(() => validateAgentRun(agentRun([phaseNode("a", "code", ["missing"])]), ["code"]), /unknown node/);
  assert.throws(() => validateAgentRun(agentRun([phaseNode("a", "code", ["a"])]), ["code"]), /must not depend on itself/);
  const cyclic = [phaseNode("a", "code", ["b"]), phaseNode("b", "build", ["a"])];
  assert.throws(() => validateAgentRun(agentRun(cyclic), ["code", "build"]), /must be acyclic/);
});

test("AgentRun rejects duplicate node ids and empty dag", () => {
  assert.throws(() => validateAgentRun(agentRun([phaseNode("a", "code"), phaseNode("a", "build")]), ["code", "build"]), /must be unique/);
  assert.throws(() => validateAgentRun(agentRun([]), ["code"]), /non-empty array/);
});

// --- Attempt --------------------------------------------------------------

test("valid Attempt passes; zero fencing token rejected", () => {
  assert.doesNotThrow(() => validateAttempt({ attemptId: "attempt-1", runId: "run-1", attemptNumber: 1, fencingToken: 1, status: "queued", highWaterSequence: 0, createdAt: NOW }));
  assert.throws(() => validateAttempt({ attemptId: "attempt-1", runId: "run-1", attemptNumber: 1, fencingToken: 0, status: "queued", highWaterSequence: 0, createdAt: NOW }), /positive safe integer/);
});

// --- RuntimeEvent ---------------------------------------------------------

test("valid RuntimeEvent passes; tampered hash rejected", () => {
  assert.doesNotThrow(() => validateRuntimeEvent(runtimeEvent()));
  const tampered = { ...runtimeEvent(), eventHash: DIGEST };
  assert.throws(() => validateRuntimeEvent(tampered), /does not match the canonical event hash/);
});

test("RuntimeEvent rejects a non-ISO observedAt", () => {
  const base = { attemptId: "attempt-1", fencingToken: 1, sequence: 1, phase: "build" as const, status: "building" as const, observedAt: "not-a-date", payload: {} };
  const event = { ...base, eventHash: computeRuntimeEventHash(base as unknown as Omit<RuntimeEvent, "eventHash">) };
  assert.throws(() => validateRuntimeEvent(event), /ISO-8601 UTC date-time/);
});

test("RuntimeEvent rejects non-JSON payloads and deterministic hash ignores key order", () => {
  for (const bad of [undefined, () => 0, Symbol("s"), 10n, Number.POSITIVE_INFINITY, Number.NaN]) {
    const base = { attemptId: "attempt-1", fencingToken: 1, sequence: 1, phase: "build" as const, status: "building" as const, observedAt: NOW, payload: { v: bad } };
    const event = { ...base, eventHash: "sha256:" + "b".repeat(64) };
    assert.throws(() => validateRuntimeEvent(event), AgentLifecycleValidationError);
  }
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const cyc = { attemptId: "attempt-1", fencingToken: 1, sequence: 1, phase: "build" as const, status: "building" as const, observedAt: NOW, payload: cyclic };
  assert.throws(() => validateRuntimeEvent({ ...cyc, eventHash: "sha256:" + "b".repeat(64) }), /must not contain cycles/);

  const a = runtimeEvent({ payload: { x: 1, y: 2 } });
  const b = runtimeEvent({ payload: { y: 2, x: 1 } });
  assert.equal(a.eventHash, b.eventHash);
});

test("RuntimeEvent rejects non-plain object payloads (Date/Map/Set/class instance)", () => {
  class Widget { constructor(public n = 1) {} }
  for (const bad of [new Date(), new Map(), new Set(), new Widget()]) {
    const base = { attemptId: "attempt-1", fencingToken: 1, sequence: 1, phase: "build" as const, status: "building" as const, observedAt: NOW, payload: { v: bad } };
    assert.throws(() => validateRuntimeEvent({ ...base, eventHash: "sha256:" + "b".repeat(64) }), /must be a plain JSON object/);
  }
});

test("RuntimeEvent rejects offset and sub-millisecond observedAt", () => {
  for (const ts of ["2026-07-20T00:00:00+08:00", "2026-07-20T00:00:00.123456Z"]) {
    const base = { attemptId: "attempt-1", fencingToken: 1, sequence: 1, phase: "build" as const, status: "building" as const, observedAt: ts, payload: {} };
    const event = { ...base, eventHash: computeRuntimeEventHash(base as unknown as Omit<RuntimeEvent, "eventHash">) };
    assert.throws(() => validateRuntimeEvent(event), /ISO-8601 UTC date-time/);
  }
});

// --- Fencing projection ---------------------------------------------------

test("projection accepts the exact next sequence under the current token", () => {
  const outcome = projectRuntimeEvent(state(), runtimeEvent({ sequence: 1 }));
  assert.deepEqual(outcome, { decision: "accepted", nextSequence: 1, status: "building" });
});

test("projection validates and rejects a forged next-event hash before deciding", () => {
  const forged = { ...runtimeEvent({ sequence: 1 }), eventHash: DIGEST };
  assert.throws(() => projectRuntimeEvent(state(), forged as RuntimeEvent), /does not match the canonical event hash/);
});

test("projection validates and rejects a forged duplicate hash before deciding", () => {
  // A divergent same-sequence event carrying a copied lastEventHash must not be
  // waved through as a duplicate — validation recomputes and rejects it first.
  const prior = runtimeEvent({ sequence: 3, status: "building" });
  const forgedDuplicate = { ...runtimeEvent({ sequence: 3, status: "starting" }), eventHash: prior.eventHash };
  assert.throws(
    () => projectRuntimeEvent(state({ lastSequence: 3, status: "building", lastEventHash: prior.eventHash }), forgedDuplicate as RuntimeEvent),
    /does not match the canonical event hash/,
  );
});

test("projection treats an identical re-delivery as an idempotent duplicate", () => {
  const event = runtimeEvent({ sequence: 3 });
  const outcome = projectRuntimeEvent(state({ lastSequence: 3, status: "building", lastEventHash: event.eventHash }), event);
  assert.deepEqual(outcome, { decision: "duplicate" });
});

test("projection quarantines a conflicting duplicate at the same sequence", () => {
  const prior = runtimeEvent({ sequence: 3, status: "building" });
  const conflicting = runtimeEvent({ sequence: 3, status: "starting" });
  const outcome = projectRuntimeEvent(state({ lastSequence: 3, status: "building", lastEventHash: prior.eventHash }), conflicting);
  assert.deepEqual(outcome, { decision: "quarantined", reason: "conflicting_duplicate" });
});

test("projection quarantines stale and future fencing tokens", () => {
  assert.deepEqual(projectRuntimeEvent(state({ fencingToken: 5 }), runtimeEvent({ fencingToken: 4, sequence: 1 })), { decision: "quarantined", reason: "stale_fencing_token" });
  assert.deepEqual(projectRuntimeEvent(state({ fencingToken: 5 }), runtimeEvent({ fencingToken: 6, sequence: 1 })), { decision: "quarantined", reason: "stale_fencing_token" });
});

test("projection quarantines a sequence gap and a regression", () => {
  assert.deepEqual(projectRuntimeEvent(state({ lastSequence: 2, status: "building" }), runtimeEvent({ sequence: 5 })), { decision: "quarantined", reason: "sequence_gap" });
  assert.deepEqual(projectRuntimeEvent(state({ lastSequence: 4, status: "building" }), runtimeEvent({ sequence: 2 })), { decision: "quarantined", reason: "sequence_regression" });
});

test("projection quarantines any event once the Attempt is terminal", () => {
  const outcome = projectRuntimeEvent(state({ lastSequence: 4, status: "failed" }), runtimeEvent({ sequence: 5 }));
  assert.deepEqual(outcome, { decision: "quarantined", reason: "terminal_attempt" });
});

// --- EvidenceReceipt ------------------------------------------------------

function receipt(overrides: Partial<EvidenceReceipt> = {}): unknown {
  return {
    receiptId: "receipt-1", domain: "build", subjectRevisionId: "rev-1", attemptId: "attempt-1",
    policyDigest: DIGEST, evaluatorDigest: DIGEST, toolDigest: DIGEST, inputHash: DIGEST, outputHash: DIGEST,
    result: "passed", issuerId: "issuer-1", issuedAt: NOW, expiresAt: LATER,
    ...overrides,
  };
}

test("valid EvidenceReceipt passes, including failed and inconclusive results", () => {
  assert.doesNotThrow(() => validateEvidenceReceipt(receipt()));
  assert.doesNotThrow(() => validateEvidenceReceipt(receipt({ result: "failed" })));
  assert.doesNotThrow(() => validateEvidenceReceipt(receipt({ result: "inconclusive" })));
});

test("EvidenceReceipt rejects a hard field, bad timestamps, offsets, and non-increasing expiry", () => {
  assert.throws(() => validateEvidenceReceipt(receipt({ hard: true } as Partial<EvidenceReceipt>)), /is not allowed/);
  assert.throws(() => validateEvidenceReceipt(receipt({ issuedAt: "nope" })), /ISO-8601 UTC date-time/);
  assert.throws(() => validateEvidenceReceipt(receipt({ issuedAt: "2026-07-20T00:00:00+08:00" })), /ISO-8601 UTC date-time/);
  assert.throws(() => validateEvidenceReceipt(receipt({ expiresAt: NOW })), /must be after issuedAt/);
});

test("EvidenceReceipt rejects a non-canonical digest", () => {
  assert.throws(() => validateEvidenceReceipt(receipt({ policyDigest: "nope" })), /canonical sha256 digest/);
});

// --- Hard gate ------------------------------------------------------------

test("hard gate is satisfied only by a trusted, passed, unexpired matching receipt", () => {
  const gate = { domain: "build" as const, trustedIssuerIds: ["issuer-1"] };
  assert.deepEqual(evaluateHardGate(gate, receipt(), NOW), { satisfied: true, receiptId: "receipt-1" });
  assert.deepEqual(evaluateHardGate(gate, receipt({ domain: "test" }), NOW), { satisfied: false, reason: "domain_mismatch" });
  assert.deepEqual(evaluateHardGate(gate, receipt({ issuerId: "rogue" }), NOW), { satisfied: false, reason: "untrusted_issuer" });
  assert.deepEqual(evaluateHardGate(gate, receipt({ result: "failed" }), NOW), { satisfied: false, reason: "result_not_passed" });
  assert.deepEqual(evaluateHardGate(gate, receipt(), "2026-07-22T00:00:00.000Z"), { satisfied: false, reason: "receipt_expired" });
});

test("hard gate validates its inputs at the public boundary", () => {
  const gate = { domain: "build" as const, trustedIssuerIds: ["issuer-1"] };
  // Malformed verifiedAt must not parse to NaN and pass the expiry check.
  assert.throws(() => evaluateHardGate(gate, receipt(), "not-a-date"), /ISO-8601 UTC date-time/);
  assert.throws(() => evaluateHardGate(gate, receipt(), "2026-07-22T00:00:00+08:00"), /ISO-8601 UTC date-time/);
  // Structurally invalid receipt cannot bypass validateEvidenceReceipt.
  assert.throws(() => evaluateHardGate(gate, receipt({ policyDigest: "nope" }), NOW), /canonical sha256 digest/);
  // Gate must be a closed, non-empty, unique trusted issuer list with a valid domain.
  assert.throws(() => evaluateHardGate({ domain: "build", trustedIssuerIds: [] }, receipt(), NOW), /non-empty unique list/);
  assert.throws(() => evaluateHardGate({ domain: "build", trustedIssuerIds: ["a", "a"] }, receipt(), NOW), /unique non-empty strings/);
  assert.throws(() => evaluateHardGate({ domain: "deploy", trustedIssuerIds: ["issuer-1"] }, receipt(), NOW), /is unsupported/);
});
