import { test } from "node:test";
import assert from "node:assert/strict";
import type { ApplyCommandResult } from "@societas/board-service";
import type { Rejection } from "@societas/operations";
import {
  IntakeRejected,
  deriveBoardCommandIdempotency,
  parseBoardCommandIntake,
  toApiError,
} from "../src/index.js";

function validCommand(): Record<string, unknown> {
  return {
    commandId: "command-1",
    boardId: "board-1",
    requestedIntent: "Add a shape",
    idempotencyKey: "idempotency-1",
    baseBoardRevision: 0,
    preconditions: [
      {
        entityType: "board",
        entityId: "board-1",
        expectedRevision: 0,
      },
    ],
    operations: [
      {
        operationId: "operation-1",
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: "shape-1",
          type: "shape",
          schemaVersion: 1,
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
          opacity: 1,
          visible: true,
          locked: false,
          shape: "rectangle",
          width: 100,
          height: 80,
        },
      },
    ],
    clientTimestamp: "2026-07-16T12:00:00.000Z",
  };
}

function expectIntakeRejected(
  invoke: () => unknown,
  code: IntakeRejected["rejection"]["code"],
  path: string,
): void {
  assert.throws(invoke, (error: unknown) => {
    assert.ok(error instanceof IntakeRejected);
    assert.equal(error.rejection.code, code);
    assert.equal(error.rejection.path, path);
    return true;
  });
}

test("valid board command intake returns an isolated domain command", () => {
  const raw = validCommand();

  const command = parseBoardCommandIntake(raw);

  assert.equal(command.commandId, "command-1");
  assert.equal(command.operations[0]?.type, "createElement");
  assert.notEqual(command, raw);
  ((raw["operations"] as Record<string, unknown>[])[0] as Record<string, unknown>)[
    "operationId"
  ] = "mutated";
  assert.equal(command.operations[0]?.operationId, "operation-1");
});

test("top-level intake is closed and reports the extra field path", () => {
  const raw = { ...validCommand(), actorId: "forged-actor" };

  expectIntakeRejected(
    () => parseBoardCommandIntake(raw),
    "forbidden_field",
    "$.actorId",
  );
});

test("intake never coerces a numeric identifier into a string", () => {
  const raw = { ...validCommand(), commandId: 42 };

  expectIntakeRejected(
    () => parseBoardCommandIntake(raw),
    "invalid_type",
    "$.commandId",
  );
});

test("operation base rejects unsupported schema versions with an exact path", () => {
  const raw = validCommand();
  ((raw["operations"] as Record<string, unknown>[])[0] as Record<string, unknown>)[
    "schemaVersion"
  ] = 2;

  expectIntakeRejected(
    () => parseBoardCommandIntake(raw),
    "unsupported_value",
    "$.operations[0].schemaVersion",
  );
});

test("preconditions reject revision-id pins for a board CAS", () => {
  const raw = validCommand();
  const precondition = (raw["preconditions"] as Record<string, unknown>[])[0];
  assert.ok(precondition);
  precondition["expectedRevisionId"] = "revision-1";

  expectIntakeRejected(
    () => parseBoardCommandIntake(raw),
    "forbidden_field",
    "$.preconditions[0].expectedRevisionId",
  );
});

test("create payload validation preserves the owning field path", () => {
  const raw = validCommand();
  const operation = (raw["operations"] as Record<string, unknown>[])[0];
  assert.ok(operation);
  const element = operation["element"] as Record<string, unknown>;
  element["createdBy"] = "forged-actor";

  expectIntakeRejected(
    () => parseBoardCommandIntake(raw),
    "invalid_value",
    "$.operations[0].element",
  );
});

test("board-command idempotency scope matches board-service semantics", () => {
  const command = parseBoardCommandIntake(validCommand());

  const derived = deriveBoardCommandIdempotency(command, {
    tenantId: "tenant-1",
    actor: { actorId: "user-1", actorType: "human" },
  });

  assert.deepEqual(derived, {
    scope: {
      tenantId: "tenant-1",
      actorId: "user-1",
      operation: "board-command",
      boardId: "board-1",
    },
    idempotencyKey: "idempotency-1",
  });
});

test("API error mapping preserves rejection detail and DESIGN status codes", () => {
  const precondition: Rejection = {
    code: "precondition_failed",
    message: "stale board revision",
    detail: { expectedRevision: 1, actualRevision: 2 },
  };
  const idempotency: ApplyCommandResult = {
    status: "conflict",
    rejection: {
      code: "idempotency_key_reused",
      message: "key reused",
    },
  };

  assert.deepEqual(toApiError(precondition), {
    httpStatus: 409,
    code: "precondition_failed",
    message: "stale board revision",
    detail: { expectedRevision: 1, actualRevision: 2 },
  });
  assert.deepEqual(toApiError(idempotency), {
    httpStatus: 409,
    code: "idempotency_key_reused",
    message: "key reused",
  });
  assert.equal(
    toApiError({ code: "board_not_found", message: "missing" }).httpStatus,
    404,
  );
  assert.equal(
    toApiError({ code: "invalid_field_value", message: "bad field" }).httpStatus,
    400,
  );
});
