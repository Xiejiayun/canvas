import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ContractRejected,
  validateCandidateRevision,
  type AgentTask,
  type SelectionProjection,
} from "@societas/agent-contracts";

import {
  CapabilityRegistry,
  DeterministicFakeProvider,
} from "../src/index.js";

function projection(): SelectionProjection {
  return {
    selectedElementIds: ["element-1", "element-2"],
    pinnedContextRevisionId: "context-revision-1",
    pinnedDesignSystemRevisionId: "design-system-revision-1",
    allowedOperationTypes: ["transformElements"],
  };
}

function task(selectionProjection = projection()): AgentTask {
  return {
    id: "task-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "transform-selection",
    structuredIntent: { instruction: "normalize selected transforms" },
    selectionProjection,
    contextRevisionId: selectionProjection.pinnedContextRevisionId,
    ...(selectionProjection.pinnedDesignSystemRevisionId === undefined
      ? {}
      : { designSystemRevisionId: selectionProjection.pinnedDesignSystemRevisionId }),
    baseBoardRevision: 7,
    visibility: "private",
    status: "running",
    createdAt: "2026-07-16T00:00:00.000Z",
  };
}

function registry(): CapabilityRegistry {
  return new CapabilityRegistry([
    {
      capability: "transform-selection",
      contractVersion: "1.0.0",
      allowedOperationTypes: ["transformElements", "updateElementFields"],
    },
  ]);
}

function expectRejected(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ContractRejected);
    assert.equal(error.rejection.code, code);
    return true;
  });
}

test("CapabilityRegistry returns closed immutable contracts", () => {
  const capabilities = registry();
  assert.deepEqual(capabilities.list(), [
    {
      capability: "transform-selection",
      contractVersion: "1.0.0",
      allowedOperationTypes: ["transformElements", "updateElementFields"],
    },
  ]);
  assert.ok(Object.isFrozen(capabilities.get("transform-selection")));
  assert.ok(Object.isFrozen(capabilities.get("transform-selection").allowedOperationTypes));
});

test("CapabilityRegistry rejects unknown and duplicate capabilities", () => {
  expectRejected(() => registry().get("unknown"), "unsupported_enum_value");
  expectRejected(
    () =>
      new CapabilityRegistry([
        {
          capability: "duplicate",
          contractVersion: "1",
          allowedOperationTypes: ["transformElements"],
        },
        {
          capability: "duplicate",
          contractVersion: "2",
          allowedOperationTypes: ["updateElementFields"],
        },
      ]),
    "invalid_field_value",
  );
});

test("CapabilityRegistry rejects off-menu, duplicate, and extra definition fields", () => {
  expectRejected(
    () =>
      new CapabilityRegistry([
        {
          capability: "future",
          contractVersion: "1",
          allowedOperationTypes: ["futureOperation"],
        } as never,
      ]),
    "unsupported_enum_value",
  );
  expectRejected(
    () =>
      new CapabilityRegistry([
        {
          capability: "duplicate-operations",
          contractVersion: "1",
          allowedOperationTypes: ["transformElements", "transformElements"],
        },
      ]),
    "invalid_field_value",
  );
  expectRejected(
    () =>
      new CapabilityRegistry([
        {
          capability: "extra-field",
          contractVersion: "1",
          allowedOperationTypes: ["transformElements"],
          providerId: "smuggled",
        } as never,
      ]),
    "forbidden_field",
  );
});

test("DeterministicFakeProvider is byte-identical and emits a valid candidate", () => {
  const inputProjection = projection();
  const inputTask = task(inputProjection);
  const first = new DeterministicFakeProvider(registry(), { attemptNumber: 3 }).generate(
    inputTask,
    inputProjection,
  );
  const second = new DeterministicFakeProvider(registry(), { attemptNumber: 3 }).generate(
    inputTask,
    inputProjection,
  );
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  validateCandidateRevision(first);
  assert.equal(first.id, "fake-candidate-revision:task-1:3:1");
  assert.equal(first.candidateSetId, "fake-candidate-set:task-1:3");
  assert.equal(first.provenance.attemptId, "fake-attempt:task-1:3");
  assert.deepEqual(
    first.proposedOperations.map((operation) => operation.type),
    ["transformElements"],
  );
});

test("DeterministicFakeProvider rejects capability and projection scope mismatches", () => {
  const inputProjection = projection();
  const mismatchedScope: SelectionProjection = {
    ...inputProjection,
    allowedOperationTypes: ["deleteElements"],
  };
  expectRejected(
    () => new DeterministicFakeProvider(registry()).generate(task(mismatchedScope), mismatchedScope),
    "unsupported_enum_value",
  );
  expectRejected(
    () => new DeterministicFakeProvider(registry()).generate(task(inputProjection), mismatchedScope),
    "invalid_field_value",
  );
});
