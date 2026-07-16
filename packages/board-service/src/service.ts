import { createHash } from "node:crypto";
import type {
  ActorRef,
  BoardCommand,
  BoardTransaction,
  ID,
  ISODateTime,
  TransactionSource,
} from "@societas/board-schema";
import {
  CommandRejected,
  evaluateBoardPreconditions,
  reduce,
  type Rejection,
} from "@societas/operations";
import type {
  BoardSnapshotRecord,
  IdempotencyRecord,
  IdempotencyScope,
  JsonValue,
  OutboxEvent,
  PersistencePort,
} from "@societas/persistence-ports";
import {
  type BoardServiceRejection,
  BoardServiceRejected,
  reject,
} from "./errors.js";

export interface BootstrapBoardInput {
  initialSnapshot: BoardSnapshotRecord;
  afterBoardSequence?: number;
}

export interface BoardBootstrap {
  snapshot: BoardSnapshotRecord;
  boardSequence: number;
  transactions: BoardTransaction[];
}

export interface ApplyCommandContext {
  tenantId: ID;
  actor: ActorRef;
  transactionId: ID;
  acceptedAt: ISODateTime;
  snapshotId: ID;
  outboxEventId: ID;
  outboxSequence: number;
  correlationId: ID;
  causationId?: ID;
  source?: TransactionSource;
}

export type BoardCommandConflict = Rejection | BoardServiceRejection;

export type ApplyCommandResult =
  | { status: "accepted"; transaction: BoardTransaction }
  | { status: "conflict"; rejection: BoardCommandConflict };

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${fields.join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function idempotencyScope(
  command: BoardCommand,
  context: ApplyCommandContext,
): IdempotencyScope {
  return {
    tenantId: context.tenantId,
    actorId: context.actor.actorId,
    operation: "board-command",
    boardId: command.boardId,
  };
}

function conflict(
  code: BoardServiceRejection["code"],
  message: string,
  detail?: Record<string, unknown>,
): ApplyCommandResult {
  return {
    status: "conflict",
    rejection:
      detail === undefined ? { code, message } : { code, message, detail },
  };
}

function isApplyCommandResult(value: unknown): value is ApplyCommandResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const status = (value as Record<string, unknown>)["status"];
  return status === "accepted" || status === "conflict";
}

export class BoardService {
  readonly #port: PersistencePort;

  constructor(port: PersistencePort) {
    this.#port = port;
  }

  async bootstrapBoard(input: BootstrapBoardInput): Promise<BoardBootstrap> {
    const { initialSnapshot } = input;
    if (
      initialSnapshot.boardId !== initialSnapshot.document.id ||
      initialSnapshot.boardSequence !== initialSnapshot.document.boardRevision
    ) {
      reject("invalid_bootstrap", "snapshot identity or sequence is inconsistent", {
        snapshotId: initialSnapshot.snapshotId,
        boardId: initialSnapshot.boardId,
        documentBoardId: initialSnapshot.document.id,
        boardSequence: initialSnapshot.boardSequence,
        documentBoardRevision: initialSnapshot.document.boardRevision,
      });
    }
    let snapshot = await this.#port.getLatestBoardSnapshot(
      initialSnapshot.boardId,
    );
    if (snapshot === undefined) {
      await this.#port.saveBoardSnapshot(initialSnapshot);
      snapshot = clone(initialSnapshot);
    }
    const transactions = await this.#port.listBoardTransactions(
      snapshot.boardId,
      input.afterBoardSequence,
    );
    return {
      snapshot,
      boardSequence: snapshot.boardSequence,
      transactions,
    };
  }

  async applyCommand(
    command: BoardCommand,
    context: ApplyCommandContext,
  ): Promise<ApplyCommandResult> {
    const scope = idempotencyScope(command, context);
    const requestHash = hash(command);
    const existing = await this.#port.getIdempotencyRecord(
      scope,
      command.idempotencyKey,
    );
    if (existing !== undefined) {
      if (existing.requestHash !== requestHash) {
        return conflict(
          "idempotency_key_reused",
          "idempotency key was already used for a different request",
          {
            idempotencyKey: command.idempotencyKey,
            existingRequestHash: existing.requestHash,
            requestHash,
          },
        );
      }
      if (!isApplyCommandResult(existing.result)) {
        throw new BoardServiceRejected({
          code: "invalid_bootstrap",
          message: "idempotency record contains an invalid board-command result",
          detail: { idempotencyKey: command.idempotencyKey },
        });
      }
      return clone(existing.result);
    }

    const current = await this.#port.getLatestBoardSnapshot(command.boardId);
    if (current === undefined) {
      const result = conflict("board_not_found", "command targets an unknown board", {
        boardId: command.boardId,
      });
      await this.#port.saveIdempotencyRecord(
        this.#idempotencyRecord(scope, command, requestHash, result, context),
      );
      return result;
    }

    let nextDocument;
    try {
      evaluateBoardPreconditions(current.document, command.preconditions);
      nextDocument = reduce(current.document, command.operations, {
        actorId: context.actor.actorId,
        acceptedBoardSequence: current.boardSequence + 1,
        acceptedAt: context.acceptedAt,
      }).board;
    } catch (error: unknown) {
      if (!(error instanceof CommandRejected)) throw error;
      const result: ApplyCommandResult = {
        status: "conflict",
        rejection: clone(error.rejection),
      };
      await this.#port.saveIdempotencyRecord(
        this.#idempotencyRecord(scope, command, requestHash, result, context),
      );
      return result;
    }

    const transaction: BoardTransaction = {
      transactionId: context.transactionId,
      boardId: command.boardId,
      actor: { ...context.actor },
      source: context.source ?? "human",
      idempotencyKey: command.idempotencyKey,
      preconditions: clone(command.preconditions),
      operations: clone(command.operations),
      beforeBoardRevision: current.boardSequence,
      afterBoardRevision: nextDocument.boardRevision,
      createdArtifactRevisionIds: [],
      acceptedAt: context.acceptedAt,
      boardSequence: nextDocument.boardRevision,
    };
    const result: ApplyCommandResult = { status: "accepted", transaction };
    const snapshot: BoardSnapshotRecord = {
      snapshotId: context.snapshotId,
      boardId: command.boardId,
      boardSequence: nextDocument.boardRevision,
      document: nextDocument,
      contentHash: hash(nextDocument),
      createdAt: context.acceptedAt,
      verified: true,
    };
    const outboxEvent: OutboxEvent = {
      eventId: context.outboxEventId,
      sequence: context.outboxSequence,
      eventType: "board.transaction.accepted",
      tenantId: context.tenantId,
      projectId: nextDocument.projectId,
      boardId: command.boardId,
      actorId: context.actor.actorId,
      correlationId: context.correlationId,
      causationId: context.causationId ?? command.commandId,
      payload: toJsonValue(
        command.requestedIntent === undefined
          ? { transaction }
          : { transaction, requestedIntent: command.requestedIntent },
      ),
      createdAt: context.acceptedAt,
    };
    await this.#port.commitBoardTransaction({
      snapshot,
      transaction,
      idempotencyRecord: this.#idempotencyRecord(
        scope,
        command,
        requestHash,
        result,
        context,
      ),
      outboxEvent,
    });
    return result;
  }

  #idempotencyRecord(
    scope: IdempotencyScope,
    command: BoardCommand,
    requestHash: string,
    result: ApplyCommandResult,
    context: ApplyCommandContext,
  ): IdempotencyRecord {
    return {
      scope,
      idempotencyKey: command.idempotencyKey,
      requestHash,
      result: clone(result),
      createdAt: context.acceptedAt,
    };
  }
}
