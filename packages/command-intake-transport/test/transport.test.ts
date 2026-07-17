import assert from "node:assert/strict";
import { test } from "node:test";

import type { BoardCommand, BoardTransaction } from "@societas/board-schema";
import type {
  ApplyCommandContext,
  ApplyCommandResult,
  BoardService,
} from "@societas/board-service";

import {
  handleBoardCommandRequest,
  type BoardCommandTransportDeps,
  type BoardCommandTransportPorts,
} from "../src/index.js";

const CLIENT_TIMESTAMP = "2026-07-16T17:00:00.000Z";
const PATH = "/api/boards/board-route/commands";

function request(body: unknown, path = PATH): Record<string, unknown> {
  return { method: "POST", path, body };
}

function commandBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    commandId: "command-client",
    boardId: "board-route",
    requestedIntent: "Add a shape",
    idempotencyKey: "idempotency-1",
    baseBoardRevision: 0,
    preconditions: [
      { entityType: "board", entityId: "board-route", expectedRevision: 0 },
    ],
    operations: [
      {
        operationId: "create-shape",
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
    clientTimestamp: CLIENT_TIMESTAMP,
    ...overrides,
  };
}

function deps(sequence: number): BoardCommandTransportDeps {
  const suffix = String(sequence);
  const timestamp = `2026-07-17T00:00:0${suffix}.000Z`;
  return {
    commandId: `command-server-${suffix}`,
    clientTimestamp: timestamp,
    applyContext: {
      tenantId: "tenant-server",
      actor: { actorId: "user-server", actorType: "human" },
      transactionId: `transaction-${suffix}`,
      acceptedAt: timestamp,
      snapshotId: `snapshot-${suffix}`,
      outboxEventId: `outbox-${suffix}`,
      correlationId: `correlation-${suffix}`,
      source: "human",
    },
  };
}

function acceptedTransaction(
  command: BoardCommand,
  context: ApplyCommandContext,
): BoardTransaction {
  return {
    transactionId: context.transactionId,
    boardId: command.boardId,
    actor: context.actor,
    source: context.source ?? "human",
    idempotencyKey: command.idempotencyKey,
    preconditions: command.preconditions,
    operations: command.operations,
    beforeBoardRevision: command.baseBoardRevision ?? 0,
    afterBoardRevision: (command.baseBoardRevision ?? 0) + 1,
    createdArtifactRevisionIds: [],
    acceptedAt: context.acceptedAt,
    boardSequence: (command.baseBoardRevision ?? 0) + 1,
  };
}

class RecordingBoardService implements Pick<BoardService, "applyCommand"> {
  readonly calls: Array<{ command: BoardCommand; context: ApplyCommandContext }> = [];
  readonly #run: (
    command: BoardCommand,
    context: ApplyCommandContext,
  ) => Promise<ApplyCommandResult>;

  constructor(
    run: (
      command: BoardCommand,
      context: ApplyCommandContext,
    ) => Promise<ApplyCommandResult>,
  ) {
    this.#run = run;
  }

  async applyCommand(
    command: BoardCommand,
    context: ApplyCommandContext,
  ): Promise<ApplyCommandResult> {
    this.calls.push({ command, context });
    return await this.#run(command, context);
  }
}

function acceptingService(): RecordingBoardService {
  return new RecordingBoardService(async (command, context) => ({
    status: "accepted",
    transaction: acceptedTransaction(command, context),
  }));
}

function ports(
  boardService: RecordingBoardService,
  depsFor?: (command: BoardCommand) => BoardCommandTransportDeps,
): BoardCommandTransportPorts {
  return { boardService, depsFor: depsFor ?? (() => deps(1)) };
}

test("valid requests call the dependency factory and board service once", async () => {
  const boardService = acceptingService();
  const decodedCommands: BoardCommand[] = [];

  const response = await handleBoardCommandRequest(
    request(commandBody()),
    ports(boardService, (command) => {
      decodedCommands.push(command);
      return deps(1);
    }),
  );

  assert.equal(response.statusCode, 200);
  assert.equal(decodedCommands.length, 1);
  assert.equal(boardService.calls.length, 1);
});

test("route boardId is authoritative and server request fields override client values", async () => {
  const boardService = acceptingService();
  let decodedCommand: BoardCommand | undefined;
  const serverDeps = deps(1);

  await handleBoardCommandRequest(
    request(commandBody()),
    ports(boardService, (command) => {
      decodedCommand = command;
      return serverDeps;
    }),
  );

  assert.equal(decodedCommand?.boardId, "board-route");
  assert.equal(decodedCommand?.commandId, "command-client");
  assert.equal(decodedCommand?.clientTimestamp, CLIENT_TIMESTAMP);
  assert.equal(boardService.calls[0]?.command.boardId, "board-route");
  assert.equal(boardService.calls[0]?.command.commandId, serverDeps.commandId);
  assert.equal(
    boardService.calls[0]?.command.clientTimestamp,
    serverDeps.clientTimestamp,
  );
  assert.deepEqual(boardService.calls[0]?.context, serverDeps.applyContext);
});

test("exact retries receive fresh server-owned dependencies without changing semantic fields", async () => {
  const boardService = acceptingService();
  let sequence = 0;
  const transportPorts = ports(boardService, () => {
    sequence += 1;
    return deps(sequence);
  });

  await handleBoardCommandRequest(request(commandBody()), transportPorts);
  await handleBoardCommandRequest(request(commandBody()), transportPorts);

  assert.equal(sequence, 2);
  assert.equal(boardService.calls.length, 2);
  const first = boardService.calls[0];
  const second = boardService.calls[1];
  assert.ok(first !== undefined);
  assert.ok(second !== undefined);
  assert.notEqual(first.command.commandId, second.command.commandId);
  assert.notEqual(first.command.clientTimestamp, second.command.clientTimestamp);
  assert.notEqual(first.context.transactionId, second.context.transactionId);
  assert.notEqual(first.context.snapshotId, second.context.snapshotId);
  assert.notEqual(first.context.outboxEventId, second.context.outboxEventId);
  assert.notEqual(first.context.acceptedAt, second.context.acceptedAt);
  assert.notEqual(first.context.correlationId, second.context.correlationId);
  assert.deepEqual(
    {
      ...first.command,
      commandId: "regenerated",
      clientTimestamp: "regenerated",
    },
    {
      ...second.command,
      commandId: "regenerated",
      clientTimestamp: "regenerated",
    },
  );
});

test("route and body boardId mismatch is 400 before factory or service", async () => {
  const boardService = acceptingService();
  let factoryCalls = 0;

  const response = await handleBoardCommandRequest(
    request(commandBody({ boardId: "board-body" })),
    ports(boardService, () => {
      factoryCalls += 1;
      return deps(1);
    }),
  );

  assert.equal(response.statusCode, 400);
  if (response.statusCode !== 400) throw new Error("unreachable");
  assert.equal(response.body.rejection.detail?.["path"], "$.body.boardId");
  assert.equal(factoryCalls, 0);
  assert.equal(boardService.calls.length, 0);
});

test("server-owned identity smuggling is 422 before factory or service", async () => {
  for (const field of ["actorId", "tenantId", "projectId"]) {
    const boardService = acceptingService();
    let factoryCalls = 0;
    const response = await handleBoardCommandRequest(
      request(commandBody({ [field]: "forged" })),
      ports(boardService, () => {
        factoryCalls += 1;
        return deps(1);
      }),
    );

    assert.equal(response.statusCode, 422);
    if (response.statusCode !== 422) throw new Error("unreachable");
    assert.equal(response.body.rejection.code, "forbidden_field");
    assert.equal(response.body.rejection.detail?.["path"], `$.${field}`);
    assert.equal(factoryCalls, 0);
    assert.equal(boardService.calls.length, 0);
  }
});

test("envelope, method, path, and parsed body errors preserve status codes", async () => {
  const invalidRequests: Array<{ raw: unknown; statusCode: 400 | 422 }> = [
    { raw: { method: "POST", path: PATH }, statusCode: 400 },
    {
      raw: { method: "POST", path: PATH, body: commandBody(), extra: true },
      statusCode: 400,
    },
    { raw: request(commandBody(), "/api/boards/board-route"), statusCode: 400 },
    { raw: { ...request(commandBody()), method: "GET" }, statusCode: 400 },
    {
      raw: request(
        commandBody({
          operations: [
            {
              operationId: "unsupported-operation",
              schemaVersion: 1,
              type: "moveElement",
            },
          ],
        }),
      ),
      statusCode: 422,
    },
  ];

  for (const invalidRequest of invalidRequests) {
    const boardService = acceptingService();
    let factoryCalls = 0;
    const response = await handleBoardCommandRequest(
      invalidRequest.raw,
      ports(boardService, () => {
        factoryCalls += 1;
        return deps(1);
      }),
    );

    assert.equal(response.statusCode, invalidRequest.statusCode);
    assert.equal(factoryCalls, 0);
    assert.equal(boardService.calls.length, 0);
  }
});

test("domain conflicts map to 409 unchanged", async () => {
  const rejection = {
    code: "precondition_failed" as const,
    message: "stale board revision",
    detail: { expectedRevision: 0, actualRevision: 1 },
  };
  const boardService = new RecordingBoardService(async () => ({
    status: "conflict",
    rejection,
  }));

  const response = await handleBoardCommandRequest(
    request(commandBody()),
    ports(boardService),
  );

  assert.deepEqual(response, { statusCode: 409, body: { rejection } });
});

test("awaits the board service before resolving", async () => {
  let release: ((result: ApplyCommandResult) => void) | undefined;
  const delayed = new Promise<ApplyCommandResult>((resolve) => {
    release = resolve;
  });
  const boardService = new RecordingBoardService(async () => delayed);
  let settled = false;

  const pending = handleBoardCommandRequest(
    request(commandBody()),
    ports(boardService),
  ).then((response) => {
    settled = true;
    return response;
  });
  await Promise.resolve();
  assert.equal(settled, false);

  assert.ok(release !== undefined);
  const call = boardService.calls[0];
  assert.ok(call !== undefined);
  release({
    status: "accepted",
    transaction: acceptedTransaction(call.command, call.context),
  });

  assert.equal((await pending).statusCode, 200);
  assert.equal(settled, true);
  assert.equal(boardService.calls.length, 1);
});

test("unknown operational errors propagate unchanged", async () => {
  const operationalError = new Error("database unavailable");
  const boardService = new RecordingBoardService(async () => {
    throw operationalError;
  });

  await assert.rejects(
    handleBoardCommandRequest(request(commandBody()), ports(boardService)),
    (error: unknown) => error === operationalError,
  );
  assert.equal(boardService.calls.length, 1);
});
