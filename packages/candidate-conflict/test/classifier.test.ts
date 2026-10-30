import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ConflictClassifierRejected,
  classifyConflicts,
  type BoardStateView,
} from "../src/index.js";

function board(revisions: Record<string, number> = {}): BoardStateView {
  return {
    elementRevision: (id) => revisions[id],
  };
}

function operation(
  operationId: string,
  preconditions: Array<Record<string, unknown>> = [],
): Record<string, unknown> {
  return {
    operation: {
      operationId,
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: "element-1",
      fields: { opacity: 0.5 },
    },
    preconditions,
  };
}

function input(): Record<string, unknown> {
  return {
    baseSnapshotId: "snapshot-1",
    baseBoardSequence: 5,
    currentBoardSequence: 5,
    proposedOperations: [
      operation("operation-1", [
        {
          entityType: "element",
          entityId: "element-1",
          expectedRevision: 3,
        },
      ]),
    ],
    currentPreconditionStates: [],
  };
}

function expectRejected(
  invoke: () => unknown,
  code: ConflictClassifierRejected["rejection"]["code"],
  path: string,
): void {
  assert.throws(invoke, (error: unknown) => {
    assert.ok(error instanceof ConflictClassifierRejected);
    assert.equal(error.rejection.code, code);
    assert.equal(error.rejection.path, path);
    return true;
  });
}

test("candidate proposals cannot restore history-owned element identities", () => {
  expectRejected(() => classifyConflicts({ ...input(), proposedOperations: [{
    operation: { operationId: "forged", schemaVersion: 1, type: "restoreElements", elements: [] }, preconditions: [],
  }] }, board()), "unsupported_value", "$.proposedOperations[0].operation.type");
});

test("matching state returns an empty conflict report", () => {
  assert.deepEqual(classifyConflicts(input(), board({ "element-1": 3 })), {
    conflicts: [],
  });
});

test("base sequence drift is reported per operation", () => {
  const raw = input();
  raw["currentBoardSequence"] = 6;
  raw["proposedOperations"] = [operation("operation-b"), operation("operation-a")];
  assert.deepEqual(
    classifyConflicts(raw, board()).conflicts.map((conflict) => [
      conflict.operationId,
      conflict.kind,
    ]),
    [
      ["operation-a", "base_sequence_drift"],
      ["operation-b", "base_sequence_drift"],
    ],
  );
});

test("element revision drift includes expected and actual revision", () => {
  const conflict = classifyConflicts(input(), board({ "element-1": 4 })).conflicts[0];
  assert.deepEqual(conflict, {
    kind: "element_revision_drift",
    operationId: "operation-1",
    elementId: "element-1",
    detail: { expectedRevision: 3, actualRevision: 4 },
  });
});

test("missing target is classified as target_deleted", () => {
  const conflict = classifyConflicts(input(), board()).conflicts[0];
  assert.deepEqual(conflict, {
    kind: "target_deleted",
    operationId: "operation-1",
    elementId: "element-1",
    detail: { expectedRevision: 3, actualRevision: null },
  });
});

test("non-element revision and content pins use injected current state", () => {
  const raw = input();
  raw["proposedOperations"] = [
    operation("operation-1", [
      {
        entityType: "artifact",
        entityId: "artifact-1",
        expectedRevisionId: "revision-1",
        expectedContentHash: "hash-1",
      },
    ]),
  ];
  raw["currentPreconditionStates"] = [
    {
      entityType: "artifact",
      entityId: "artifact-1",
      revisionId: "revision-2",
      contentHash: "hash-2",
    },
  ];
  assert.deepEqual(classifyConflicts(raw, board()).conflicts, [
    {
      kind: "precondition_mismatch",
      operationId: "operation-1",
      detail: {
        entityType: "artifact",
        entityId: "artifact-1",
        expectedRevisionId: "revision-1",
        actualRevisionId: "revision-2",
        expectedContentHash: "hash-1",
        actualContentHash: "hash-2",
      },
    },
  ]);
});

test("multiple conflicts have deterministic operation-kind-entity ordering", () => {
  const raw = input();
  raw["currentBoardSequence"] = 6;
  raw["proposedOperations"] = [
    operation("operation-b", [
      { entityType: "element", entityId: "element-z", expectedRevision: 1 },
      { entityType: "element", entityId: "element-a", expectedRevision: 1 },
    ]),
    operation("operation-a", [
      { entityType: "element", entityId: "element-a", expectedRevision: 1 },
    ]),
  ];
  const conflicts = classifyConflicts(raw, board({
    "element-a": 2,
  })).conflicts;
  assert.deepEqual(
    conflicts.map((conflict) => [
      conflict.operationId,
      conflict.kind,
      conflict.elementId ?? "",
    ]),
    [
      ["operation-a", "base_sequence_drift", ""],
      ["operation-a", "element_revision_drift", "element-a"],
      ["operation-b", "base_sequence_drift", ""],
      ["operation-b", "element_revision_drift", "element-a"],
      ["operation-b", "target_deleted", "element-z"],
    ],
  );
});

test("pure data input is closed against smuggled fields", () => {
  expectRejected(
    () => classifyConflicts({ ...input(), actorId: "forged" }, board()),
    "forbidden_field",
    "$.actorId",
  );

  const envelope = input();
  envelope["proposedOperations"] = [
    { ...operation("operation-1"), candidateSetId: "forged" },
  ];
  expectRejected(
    () => classifyConflicts(envelope, board()),
    "forbidden_field",
    "$.proposedOperations[0].candidateSetId",
  );

  const state = input();
  state["currentPreconditionStates"] = [
    {
      entityType: "context",
      entityId: "context-1",
      revisionId: "revision-1",
      secret: "forged",
    },
  ];
  expectRejected(
    () => classifyConflicts(state, board()),
    "forbidden_field",
    "$.currentPreconditionStates[0].secret",
  );

  const precondition = input();
  precondition["proposedOperations"] = [
    operation("operation-1", [
      {
        entityType: "element",
        entityId: "element-1",
        expectedRevision: 3,
        actorId: "forged",
      },
    ]),
  ];
  expectRejected(
    () => classifyConflicts(precondition, board()),
    "forbidden_field",
    "$.proposedOperations[0].preconditions[0].actorId",
  );
});

test("numeric sequences are never coerced", () => {
  expectRejected(
    () => classifyConflicts({ ...input(), baseBoardSequence: "5" }, board()),
    "invalid_type",
    "$.baseBoardSequence",
  );
});
