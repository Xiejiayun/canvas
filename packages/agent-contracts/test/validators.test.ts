import { test } from "node:test";
import assert from "node:assert/strict";

import {
  validateSelectionProjection,
  validateProvenance,
  validateValidationResult,
  validateProposedArtifactRevision,
  validateAgentTask,
  validateAgentAttempt,
  validateCandidateRevision,
  validateCandidateSet,
  ContractRejected,
  type AgentRejectionCode,
} from "../src/index.js";

function rejectionCode(fn: () => void): AgentRejectionCode {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ContractRejected, "expected ContractRejected");
    return err.rejection.code;
  }
  assert.fail("expected a ContractRejected to be thrown");
}

// ---------- fixtures ----------

function selection(): unknown {
  return {
    selectedElementIds: ["el-1", "el-2"],
    selectedArtifactRevisionId: "artifact-revision-1",
    selectedPageId: "page-1",
    selectedSemanticObjectIds: ["node-1", "node-2"],
    pinnedContextRevisionId: "ctx-1",
    pinnedDesignSystemRevisionId: "ds-1",
    allowedOperationTypes: ["createElement", "updateElementFields"],
  };
}

function provenance(): unknown {
  return {
    source: "agent-apply",
    taskId: "task-1",
    attemptId: "attempt-1",
    providerId: "prov-1",
    modelOrAgentId: "model-1",
  };
}

function validationResult(): unknown {
  return { status: "valid", messages: [] };
}

function proposedArtifact(): unknown {
  return {
    proposedRevisionId: "par-1",
    artifactId: "art-1",
    baseArtifactRevisionId: "arev-1",
    recipeKind: "image",
    contentHash: "hash-1",
  };
}

function agentTask(): unknown {
  return {
    id: "task-1",
    projectId: "proj-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "generate",
    structuredIntent: { goal: "x" },
    rawPromptRef: "prompt-1",
    selectionProjection: selection(),
    contextRevisionId: "ctx-1",
    designSystemRevisionId: "ds-1",
    baseBoardRevision: 3,
    visibility: "private",
    status: "created",
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

function agentAttempt(): unknown {
  return {
    id: "attempt-1",
    taskId: "task-1",
    attemptNumber: 1,
    providerId: "prov-1",
    modelOrAgentId: "model-1",
    capabilityContractVersion: "1.0.0",
    status: "queued",
    inputProjectionHash: "in-hash",
    outputManifestHash: "out-hash",
    startedAt: "2026-07-16T00:00:00.000Z",
    finishedAt: "2026-07-16T00:00:01.000Z",
  };
}

function candidateRevision(): unknown {
  return {
    id: "rev-1",
    candidateSetId: "set-1",
    revisionNumber: 1,
    proposedOperations: [
      { operationId: "op-1", schemaVersion: 1, type: "createElement" },
    ],
    proposedArtifactRevisions: [proposedArtifact()],
    preconditions: [],
    previewRefs: ["preview-1"],
    validation: validationResult(),
    provenance: provenance(),
  };
}

function candidateSet(): unknown {
  return {
    id: "set-1",
    taskId: "task-1",
    baseSnapshotId: "snap-1",
    baseBoardSequence: 7,
    visibility: "shared",
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: ["rev-1"],
  };
}

// ---------- happy paths ----------

test("valid contracts pass", () => {
  validateSelectionProjection(selection());
  validateProvenance(provenance());
  validateValidationResult(validationResult());
  validateProposedArtifactRevision(proposedArtifact());
  validateAgentTask(agentTask());
  validateAgentAttempt(agentAttempt());
  validateCandidateRevision(candidateRevision());
  validateCandidateSet(candidateSet());
});

test("optional fields may be omitted", () => {
  const sel = selection() as Record<string, unknown>;
  delete sel["pinnedDesignSystemRevisionId"];
  delete sel["selectedArtifactRevisionId"];
  delete sel["selectedPageId"];
  delete sel["selectedSemanticObjectIds"];
  validateSelectionProjection(sel);

  // human-origin provenance may omit the four lineage fields
  const prov = provenance() as Record<string, unknown>;
  prov["source"] = "human";
  delete prov["taskId"];
  delete prov["attemptId"];
  delete prov["providerId"];
  delete prov["modelOrAgentId"];
  validateProvenance(prov);

  const task = agentTask() as Record<string, unknown>;
  delete task["rawPromptRef"];
  delete task["designSystemRevisionId"];
  validateAgentTask(task);
});

// ---------- closed-contract rejections ----------

test("extra keys are rejected", () => {
  const task = agentTask() as Record<string, unknown>;
  task["smuggled"] = true;
  assert.equal(rejectionCode(() => validateAgentTask(task)), "forbidden_field");
});

test("non-object input is rejected", () => {
  assert.equal(
    rejectionCode(() => validateAgentTask(null)),
    "invalid_contract_shape",
  );
  assert.equal(
    rejectionCode(() => validateAgentTask([])),
    "invalid_contract_shape",
  );
});

test("missing required string is rejected", () => {
  const task = agentTask() as Record<string, unknown>;
  delete task["capability"];
  assert.equal(
    rejectionCode(() => validateAgentTask(task)),
    "missing_required_field",
  );
});

test("bad enum values are rejected", () => {
  const task = agentTask() as Record<string, unknown>;
  task["status"] = "not-a-status";
  assert.equal(
    rejectionCode(() => validateAgentTask(task)),
    "unsupported_enum_value",
  );

  const prov = provenance() as Record<string, unknown>;
  prov["source"] = "hacker";
  assert.equal(
    rejectionCode(() => validateProvenance(prov)),
    "unsupported_enum_value",
  );
});

test("wrong-typed fields are rejected", () => {
  const task = agentTask() as Record<string, unknown>;
  task["baseBoardRevision"] = "3";
  assert.equal(
    rejectionCode(() => validateAgentTask(task)),
    "invalid_field_value",
  );

  const sel = selection() as Record<string, unknown>;
  sel["selectedElementIds"] = ["ok", 5];
  assert.equal(
    rejectionCode(() => validateSelectionProjection(sel)),
    "invalid_field_value",
  );

  const task2 = agentTask() as Record<string, unknown>;
  task2["structuredIntent"] = ["not", "an", "object"];
  assert.equal(
    rejectionCode(() => validateAgentTask(task2)),
    "invalid_field_value",
  );
});

test("attemptNumber must be a positive safe integer", () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const attempt = agentAttempt() as Record<string, unknown>;
    attempt["attemptNumber"] = bad;
    assert.equal(
      rejectionCode(() => validateAgentAttempt(attempt)),
      "invalid_field_value",
      `attemptNumber=${String(bad)}`,
    );
  }
});

// ---------- structural invariants ----------

test("CandidateSet must pin its base reference", () => {
  const noSnap = candidateSet() as Record<string, unknown>;
  delete noSnap["baseSnapshotId"];
  assert.equal(
    rejectionCode(() => validateCandidateSet(noSnap)),
    "missing_base_reference",
  );

  const noSeq = candidateSet() as Record<string, unknown>;
  delete noSeq["baseBoardSequence"];
  assert.equal(
    rejectionCode(() => validateCandidateSet(noSeq)),
    "missing_base_reference",
  );

  const negSeq = candidateSet() as Record<string, unknown>;
  negSeq["baseBoardSequence"] = -1;
  assert.equal(
    rejectionCode(() => validateCandidateSet(negSeq)),
    "missing_base_reference",
  );
});

test("CandidateRevision carries only proposals, no acceptance context", () => {
  const rev = candidateRevision() as Record<string, unknown>;
  rev["boardSequence"] = 9;
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev)),
    "forbidden_field",
  );

  const rev2 = candidateRevision() as Record<string, unknown>;
  rev2["proposedOperations"] = { not: "an array" };
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev2)),
    "invalid_field_value",
  );
});

test("proposed operations must carry a well-formed OperationBase", () => {
  for (const badOp of [
    { schemaVersion: 1, type: "createElement" }, // missing operationId
    { operationId: "op-1", type: "createElement" }, // missing schemaVersion
    { operationId: "op-1", schemaVersion: 0, type: "createElement" }, // bad version
    { operationId: "op-1", schemaVersion: 1.5, type: "createElement" }, // non-integer
    { operationId: "op-1", schemaVersion: 1, type: "" }, // empty type
    "not-an-object",
  ]) {
    const rev = candidateRevision() as Record<string, unknown>;
    rev["proposedOperations"] = [badOp];
    assert.notEqual(
      rejectionCode(() => validateCandidateRevision(rev)),
      undefined,
      `badOp=${JSON.stringify(badOp)}`,
    );
  }
});

test("CandidateSet revisionIds must be deduped and non-empty when ready/applied", () => {
  const dup = candidateSet() as Record<string, unknown>;
  dup["revisionIds"] = ["rev-1", "rev-1"];
  assert.equal(
    rejectionCode(() => validateCandidateSet(dup)),
    "invalid_field_value",
  );

  for (const state of ["ready", "applied"]) {
    const empty = candidateSet() as Record<string, unknown>;
    empty["state"] = state;
    empty["revisionIds"] = [];
    assert.equal(
      rejectionCode(() => validateCandidateSet(empty)),
      "invalid_field_value",
      `state=${state}`,
    );
  }

  // draft may legitimately have no revisions yet
  const draft = candidateSet() as Record<string, unknown>;
  draft["state"] = "draft";
  draft["revisionIds"] = [];
  validateCandidateSet(draft);
});

test("CandidateRevision enforces immutable-chain lineage", () => {
  // revision 1 must not carry a parent
  const rev1WithParent = candidateRevision() as Record<string, unknown>;
  rev1WithParent["parentRevisionId"] = "rev-0";
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev1WithParent)),
    "invalid_field_value",
  );

  // revision >1 must carry a non-empty parent
  const rev2NoParent = candidateRevision() as Record<string, unknown>;
  rev2NoParent["revisionNumber"] = 2;
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev2NoParent)),
    "missing_required_field",
  );

  // a valid successor revision passes
  const rev2 = candidateRevision() as Record<string, unknown>;
  rev2["revisionNumber"] = 2;
  rev2["parentRevisionId"] = "rev-1";
  rev2["id"] = "rev-2";
  validateCandidateRevision(rev2);

  // cannot parent itself
  const selfParent = candidateRevision() as Record<string, unknown>;
  selfParent["revisionNumber"] = 2;
  selfParent["parentRevisionId"] = selfParent["id"];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(selfParent)),
    "invalid_field_value",
  );
});

test("timestamps must be ISO-8601 date-times", () => {
  const task = agentTask() as Record<string, unknown>;
  task["createdAt"] = "not-a-date";
  assert.equal(
    rejectionCode(() => validateAgentTask(task)),
    "invalid_field_value",
  );

  const attempt = agentAttempt() as Record<string, unknown>;
  attempt["startedAt"] = "yesterday";
  assert.equal(
    rejectionCode(() => validateAgentAttempt(attempt)),
    "invalid_field_value",
  );

  // optional timestamp omitted is fine
  const attempt2 = agentAttempt() as Record<string, unknown>;
  delete attempt2["startedAt"];
  delete attempt2["finishedAt"];
  validateAgentAttempt(attempt2);
});

test("proposed operations must use an MVP-0 type and schemaVersion 1", () => {
  const offMenu = candidateRevision() as Record<string, unknown>;
  offMenu["proposedOperations"] = [
    { operationId: "op-1", schemaVersion: 1, type: "future-op" },
  ];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(offMenu)),
    "unsupported_enum_value",
  );

  const badVersion = candidateRevision() as Record<string, unknown>;
  badVersion["proposedOperations"] = [
    { operationId: "op-1", schemaVersion: 99, type: "createElement" },
  ];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(badVersion)),
    "invalid_field_value",
  );
});

test("SelectionProjection restricts and dedupes operation/element lists", () => {
  const offMenu = selection() as Record<string, unknown>;
  offMenu["allowedOperationTypes"] = ["future-op"];
  assert.equal(
    rejectionCode(() => validateSelectionProjection(offMenu)),
    "unsupported_enum_value",
  );

  const dupOps = selection() as Record<string, unknown>;
  dupOps["allowedOperationTypes"] = ["createElement", "createElement"];
  assert.equal(
    rejectionCode(() => validateSelectionProjection(dupOps)),
    "invalid_field_value",
  );

  const dupEls = selection() as Record<string, unknown>;
  dupEls["selectedElementIds"] = ["el-1", "el-1"];
  assert.equal(
    rejectionCode(() => validateSelectionProjection(dupEls)),
    "invalid_field_value",
  );
});

test("agent-apply provenance requires full lineage", () => {
  const bare = { source: "agent-apply" };
  assert.equal(
    rejectionCode(() => validateProvenance(bare)),
    "missing_required_field",
  );

  // human/system may omit lineage
  validateProvenance({ source: "human" });
  validateProvenance({ source: "system" });
});

test("preconditions are closed-validated per entity type", () => {
  const rev = candidateRevision() as Record<string, unknown>;

  rev["preconditions"] = [{ evil: true }];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev)),
    "forbidden_field",
  );

  // element/board require a numeric expectedRevision only
  rev["preconditions"] = [
    { entityType: "element", entityId: "el-1", expectedRevision: 2 },
  ];
  validateCandidateRevision(rev);

  rev["preconditions"] = [
    { entityType: "element", entityId: "el-1", expectedRevisionId: "r-1" },
  ];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev)),
    "invalid_field_value",
  );

  // artifact requires at least one of revisionId/contentHash
  rev["preconditions"] = [{ entityType: "artifact", entityId: "art-1" }];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev)),
    "missing_required_field",
  );

  rev["preconditions"] = [
    { entityType: "artifact", entityId: "art-1", expectedContentHash: "h-1" },
  ];
  validateCandidateRevision(rev);
});

test("AgentAttempt enforces temporal + lifecycle coherence", () => {
  const reversed = agentAttempt() as Record<string, unknown>;
  reversed["startedAt"] = "2026-07-16T00:00:05.000Z";
  reversed["finishedAt"] = "2026-07-16T00:00:01.000Z";
  assert.equal(
    rejectionCode(() => validateAgentAttempt(reversed)),
    "invalid_field_value",
  );

  const terminalNoFinish = agentAttempt() as Record<string, unknown>;
  terminalNoFinish["status"] = "succeeded";
  delete terminalNoFinish["finishedAt"];
  assert.equal(
    rejectionCode(() => validateAgentAttempt(terminalNoFinish)),
    "missing_required_field",
  );

  const runningNoStart = agentAttempt() as Record<string, unknown>;
  runningNoStart["status"] = "running";
  delete runningNoStart["startedAt"];
  delete runningNoStart["finishedAt"];
  assert.equal(
    rejectionCode(() => validateAgentAttempt(runningNoStart)),
    "missing_required_field",
  );
});

test("nested proposed artifact revisions are validated", () => {
  const rev = candidateRevision() as Record<string, unknown>;
  const badArtifact = proposedArtifact() as Record<string, unknown>;
  delete badArtifact["contentHash"];
  rev["proposedArtifactRevisions"] = [badArtifact];
  assert.equal(
    rejectionCode(() => validateCandidateRevision(rev)),
    "missing_required_field",
  );
});
