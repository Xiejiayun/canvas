import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AgentTaskIntakeRejected,
  parseAgentTaskIntake,
} from "../src/index.js";

function validSubmission(): Record<string, unknown> {
  return {
    id: "task-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    capability: "generate-layout",
    structuredIntent: { goal: "Arrange the selected cards", options: { columns: 3 } },
    rawPromptRef: "prompt-1",
    selectionProjection: {
      selectedElementIds: ["element-1", "element-2"],
      pinnedContextRevisionId: "context-1",
      pinnedDesignSystemRevisionId: "design-system-1",
      allowedOperationTypes: ["transformElements", "reorderChildren"],
    },
    contextRevisionId: "context-1",
    designSystemRevisionId: "design-system-1",
    baseBoardRevision: 4,
    visibility: "private",
  };
}

function expectRejected(
  invoke: () => unknown,
  code: AgentTaskIntakeRejected["rejection"]["code"],
  path: string,
): void {
  assert.throws(invoke, (error: unknown) => {
    assert.ok(error instanceof AgentTaskIntakeRejected);
    assert.equal(error.rejection.code, code);
    assert.equal(error.rejection.path, path);
    return true;
  });
}

test("valid submission becomes an isolated created AgentTask", () => {
  const raw = validSubmission();
  const task = parseAgentTaskIntake(raw, {
    createdAt: "2026-07-16T14:00:00.000Z",
  });

  assert.equal(task.status, "created");
  assert.equal(task.createdAt, "2026-07-16T14:00:00.000Z");
  assert.notEqual(task, raw);
  assert.notEqual(task.selectionProjection, raw["selectionProjection"]);
  assert.notEqual(task.structuredIntent, raw["structuredIntent"]);

  const selection = raw["selectionProjection"] as Record<string, unknown>;
  (selection["selectedElementIds"] as string[])[0] = "mutated";
  (raw["structuredIntent"] as Record<string, unknown>)["goal"] = "mutated";
  assert.equal(task.selectionProjection.selectedElementIds[0], "element-1");
  assert.equal(task.structuredIntent["goal"], "Arrange the selected cards");
});

test("top-level intake is closed", () => {
  expectRejected(
    () => parseAgentTaskIntake({ ...validSubmission(), unknown: true }, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "forbidden_field",
    "$.unknown",
  );
});

test("server-owned status and createdAt cannot be smuggled", () => {
  for (const field of ["status", "createdAt"] as const) {
    expectRejected(
      () => parseAgentTaskIntake(
        { ...validSubmission(), [field]: field === "status" ? "running" : "2020-01-01T00:00:00Z" },
        { createdAt: "2026-07-16T14:00:00.000Z" },
      ),
      "forbidden_field",
      `$.${field}`,
    );
  }
});

test("visibility is restricted to private or shared", () => {
  expectRejected(
    () => parseAgentTaskIntake({ ...validSubmission(), visibility: "public" }, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "unsupported_value",
    "$.visibility",
  );
});

test("selectionProjection is closed and requires selected elements", () => {
  const raw = validSubmission();
  raw["selectionProjection"] = {
    ...(raw["selectionProjection"] as Record<string, unknown>),
    selectedElementIds: [],
  };
  expectRejected(
    () => parseAgentTaskIntake(raw, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "invalid_value",
    "$.selectionProjection.selectedElementIds",
  );

  const extra = validSubmission();
  extra["selectionProjection"] = {
    ...(extra["selectionProjection"] as Record<string, unknown>),
    fullDocument: {},
  };
  expectRejected(
    () => parseAgentTaskIntake(extra, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "forbidden_field",
    "$.selectionProjection.fullDocument",
  );

  const duplicate = validSubmission();
  duplicate["selectionProjection"] = {
    ...(duplicate["selectionProjection"] as Record<string, unknown>),
    selectedElementIds: ["element-1", "element-1"],
  };
  expectRejected(
    () => parseAgentTaskIntake(duplicate, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "invalid_value",
    "$.selectionProjection.selectedElementIds",
  );
});

test("allowed operation types are unique and limited to MVP-0", () => {
  const unsupported = validSubmission();
  unsupported["selectionProjection"] = {
    ...(unsupported["selectionProjection"] as Record<string, unknown>),
    allowedOperationTypes: ["transformElements", "executeScript"],
  };
  expectRejected(
    () => parseAgentTaskIntake(unsupported, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "unsupported_value",
    "$.selectionProjection.allowedOperationTypes[1]",
  );

  const duplicate = validSubmission();
  duplicate["selectionProjection"] = {
    ...(duplicate["selectionProjection"] as Record<string, unknown>),
    allowedOperationTypes: ["transformElements", "transformElements"],
  };
  expectRejected(
    () => parseAgentTaskIntake(duplicate, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "invalid_value",
    "$.selectionProjection.allowedOperationTypes",
  );
});

test("numeric identifiers are never coerced", () => {
  expectRejected(
    () => parseAgentTaskIntake({ ...validSubmission(), actorId: 42 }, {
      createdAt: "2026-07-16T14:00:00.000Z",
    }),
    "invalid_type",
    "$.actorId",
  );
});

test("server-created timestamp must satisfy the AgentTask contract", () => {
  expectRejected(
    () => parseAgentTaskIntake(validSubmission(), { createdAt: "not-a-date" }),
    "invalid_value",
    "$.createdAt",
  );
});
