import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ROOT_PARENT,
  type BoardDocument,
  type BoardTransaction,
} from "@societas/board-schema";

import {
  BoardReadModelRejected,
  buildBoardReadModel,
  type BoardReadModel,
} from "../src/index.js";

function shape(id: string): Record<string, unknown> {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 80,
  };
}

function transaction(sequence: number, id = `transaction-${sequence}`): BoardTransaction {
  return {
    transactionId: id,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: `idempotency-${sequence}`,
    preconditions: [],
    operations: [
      {
        operationId: `operation-${sequence}`,
        schemaVersion: 1,
        type: "createElement",
        element: shape(`element-${sequence}`) as never,
      },
    ],
    beforeBoardRevision: sequence - 1,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: `2026-07-16T14:00:0${sequence}.000Z`,
    boardSequence: sequence,
  };
}

function baseDocument(): BoardDocument {
  return {
    id: "board-1",
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: "2026-07-16T14:00:00.000Z",
    updatedAt: "2026-07-16T14:00:00.000Z",
  };
}

function expectRejected(
  invoke: () => unknown,
  code: BoardReadModelRejected["rejection"]["code"],
  path: string,
): void {
  assert.throws(invoke, (error: unknown) => {
    assert.ok(error instanceof BoardReadModelRejected);
    assert.equal(error.rejection.code, code);
    assert.equal(error.rejection.path, path);
    return true;
  });
}

test("empty transactions produce a deterministic revision-zero board", () => {
  const model = buildBoardReadModel([]);
  assert.equal(model.boardSequence, 0);
  assert.equal(model.boardRevision, 0);
  assert.equal(model.document.id, "board-read-model:empty");
  assert.deepEqual(model.document.elements, {});
});

test("one committed transaction builds the board read view", () => {
  const model = buildBoardReadModel([transaction(1)], {
    baseDocument: baseDocument(),
  });
  assert.equal(model.boardSequence, 1);
  assert.equal(model.document.elements["element-1"]?.type, "shape");
  assert.equal(model.elementRevision("element-1"), 1);
});

test("multiple transactions accumulate deterministically", () => {
  const model = buildBoardReadModel([transaction(1), transaction(2)], {
    baseDocument: baseDocument(),
  });
  assert.equal(model.boardRevision, 2);
  assert.deepEqual(Object.keys(model.document.elements).sort(), [
    "element-1",
    "element-2",
  ]);
});

test("out-of-order input is sorted by afterBoardRevision", () => {
  const first = buildBoardReadModel([transaction(2), transaction(1)], {
    baseDocument: baseDocument(),
  });
  const second = buildBoardReadModel([transaction(1), transaction(2)], {
    baseDocument: baseDocument(),
  });
  assert.deepEqual(first.document, second.document);
});

test("duplicate transactionId is idempotently ignored", () => {
  const duplicate = structuredClone(transaction(1));
  const model = buildBoardReadModel([transaction(1), duplicate], {
    baseDocument: baseDocument(),
  });
  assert.equal(model.boardRevision, 1);
  assert.deepEqual(Object.keys(model.document.elements), ["element-1"]);
});

test("sequence gaps and regressions are rejected with JSONPath", () => {
  expectRejected(
    () => buildBoardReadModel([transaction(2)], { baseDocument: baseDocument() }),
    "sequence_gap",
    "$[0].afterBoardRevision",
  );

  const base = { ...baseDocument(), boardRevision: 2 };
  expectRejected(
    () => buildBoardReadModel([transaction(1)], { baseDocument: base }),
    "sequence_regression",
    "$[0].afterBoardRevision",
  );
});

test("revision and metadata queries expose injected read state", () => {
  const model = buildBoardReadModel([transaction(1)], {
    baseDocument: baseDocument(),
    entityStates: [
      {
        entityType: "context",
        entityId: "context-1",
        revisionId: "context-revision-1",
      },
      {
        entityType: "artifact",
        entityId: "artifact-1",
        revisionId: "artifact-revision-1",
        contentHash: "hash-1",
      },
    ],
  });
  assert.equal(model.entityRevision("board", "board-1"), 1);
  assert.equal(model.entityRevision("element", "element-1"), 1);
  assert.equal(
    model.entityRevisionId("context", "context-1"),
    "context-revision-1",
  );
  assert.equal(
    model.entityRevisionId("artifact", "artifact-1"),
    "artifact-revision-1",
  );
  assert.equal(model.entityContentHash("artifact", "artifact-1"), "hash-1");
});

test("entity states are closed, unique, and never coerced", () => {
  expectRejected(
    () => buildBoardReadModel([], {
      entityStates: [
        {
          entityType: "artifact",
          entityId: "artifact-1",
          revisionId: "revision-1",
          secret: "forged",
        } as never,
      ],
    }),
    "forbidden_field",
    "$.options.entityStates[0].secret",
  );

  expectRejected(
    () => buildBoardReadModel([], {
      entityStates: [
        { entityType: "artifact", entityId: "artifact-1", revisionId: "one" },
        { entityType: "artifact", entityId: "artifact-1", revisionId: "two" },
      ],
    }),
    "invalid_value",
    "$.options.entityStates[1]",
  );

  const numeric = transaction(1) as unknown as Record<string, unknown>;
  numeric["afterBoardRevision"] = "1";
  expectRejected(
    () => buildBoardReadModel([numeric as never]),
    "invalid_type",
    "$[0].afterBoardRevision",
  );
});

test("read model is structurally compatible with both revision views", () => {
  interface BoardRevisionView {
    boardSequence: number;
    entityRevision(type: string, id: string): number | undefined;
    entityRevisionId(type: string, id: string): string | undefined;
    entityContentHash(type: string, id: string): string | undefined;
  }
  interface BoardStateView {
    elementRevision(id: string): number | undefined;
  }
  const model: BoardReadModel = buildBoardReadModel([]);
  const revisionView: BoardRevisionView = model;
  const stateView: BoardStateView = model;
  assert.equal(revisionView.boardSequence, 0);
  assert.equal(stateView.elementRevision("missing"), undefined);
});
