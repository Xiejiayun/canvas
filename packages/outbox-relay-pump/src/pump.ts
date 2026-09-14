import {
  BOARD_TRANSACTION_ACCEPTED,
  projectBoardReadModelFromOutbox,
  type BoardReadModel,
} from "@societas/outbox-projection";
import { OutboxRelay } from "@societas/outbox-relay";
import type { OutboxEvent } from "@societas/persistence-ports";
import { projectUndoLineageFromOutbox } from "@societas/undo-lineage-projection";
import { InMemoryUndoLineageStore } from "@societas/undo-lineage-store";

import { rejectOutboxRelayPump } from "./errors.js";
import type {
  OutboxRelayProjectionPumpOptions,
  OutboxRelayPumpCursor,
  OutboxRelayPumpDrainResult,
  OutboxRelayPumpSnapshot,
} from "./types.js";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function cloneBoardReadModel(model: BoardReadModel): BoardReadModel {
  return {
    boardSequence: model.boardSequence,
    boardRevision: model.boardRevision,
    document: clone(model.document),
    elementRevision: (id) => model.elementRevision(id),
    entityRevision: (entityType, entityId) =>
      model.entityRevision(entityType, entityId),
    entityRevisionId: (entityType, entityId) =>
      model.entityRevisionId(entityType, entityId),
    entityContentHash: (entityType, entityId) =>
      model.entityContentHash(entityType, entityId),
  };
}

function transactionBoardId(event: OutboxEvent): string | undefined {
  if (event.eventType !== BOARD_TRANSACTION_ACCEPTED || typeof event.payload !== "object" || event.payload === null || Array.isArray(event.payload)) return undefined;
  const transaction = event.payload["transaction"];
  if (typeof transaction !== "object" || transaction === null || Array.isArray(transaction)) return undefined;
  return typeof transaction["boardId"] === "string" ? transaction["boardId"] : undefined;
}

function withCursor<T extends object>(
  value: T,
  cursor: OutboxRelayPumpCursor | undefined,
): T & { cursor?: OutboxRelayPumpCursor } {
  return cursor === undefined ? value : { ...value, cursor: clone(cursor) };
}

export class OutboxRelayProjectionPump {
  readonly #relay: OutboxRelay;
  readonly #boardProjectionOptions:
    | OutboxRelayProjectionPumpOptions["boardProjectionOptions"]
    | undefined;
  readonly #lineageStore;
  readonly #events: OutboxEvent[] = [];
  readonly #fingerprints = new Map<string, string>();
  readonly #allPublishedEventIds: string[] = [];
  readonly #boardReadModels = new Map<string, BoardReadModel>();
  readonly #emptyBoardReadModel: BoardReadModel;
  #cursor: OutboxRelayPumpCursor | undefined;
  #optionsBoardId: string | undefined;
  #lastBoardId: string | undefined;

  constructor(options: OutboxRelayProjectionPumpOptions) {
    this.#boardProjectionOptions = options.boardProjectionOptions;
    this.#lineageStore = options.lineageStore ?? new InMemoryUndoLineageStore();
    this.#emptyBoardReadModel = projectBoardReadModelFromOutbox(
      [],
      this.#boardProjectionOptions,
    ).readModel;
    this.#optionsBoardId = this.#boardProjectionOptions?.readModelOptions?.baseDocument?.id;
    if (this.#optionsBoardId !== undefined) this.#boardReadModels.set(this.#optionsBoardId, this.#emptyBoardReadModel);
    this.#relay = new OutboxRelay({
      port: options.port,
      clock: options.clock,
      publish: (event) => this.#publish(event),
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
      ...(options.backoff === undefined ? {} : { backoff: options.backoff }),
    });
  }

  requestStop(): void {
    this.#relay.requestStop();
  }

  resume(): void {
    this.#relay.resume();
  }

  snapshot(boardId?: string): OutboxRelayPumpSnapshot {
    const selectedBoardId = boardId ?? this.#lastBoardId;
    const boardReadModel = selectedBoardId === undefined
      ? this.#boardReadModels.values().next().value ?? this.#emptyBoardReadModel
      : this.#boardReadModels.get(selectedBoardId);
    if (boardReadModel === undefined) throw new Error(`Unknown board: ${boardId}`);
    return withCursor(
      {
        collectedEventIds: this.#events.map((event) => event.eventId),
        boardReadModel: cloneBoardReadModel(boardReadModel),
        boardReadModels: new Map([...this.#boardReadModels].map(([id, model]) => [id, cloneBoardReadModel(model)])),
        lineageStore: {
          getLineage: (originalTransactionId) =>
            this.#lineageStore.getLineage(originalTransactionId),
          isUndone: (originalTransactionId) =>
            this.#lineageStore.isUndone(originalTransactionId),
        },
      },
      this.#cursor,
    );
  }

  async recover(events: readonly OutboxEvent[]): Promise<void> {
    for (const event of events) {
      await this.#publish(event);
    }
  }

  async drain(): Promise<OutboxRelayPumpDrainResult> {
    const publishedEventIds: string[] = [];
    while (true) {
      const result = await this.#relay.runOnce();
      publishedEventIds.push(...result.publishedEventIds);
      this.#allPublishedEventIds.push(...result.publishedEventIds);
      const base = {
        publishedEventIds: [...publishedEventIds],
        allPublishedEventIds: [...this.#allPublishedEventIds],
      };
      if (result.status === "failed") {
        return withCursor(
          {
            ...base,
            status: "failed" as const,
            failedEventId: result.failedEventId,
            attempts: result.attempts,
            error: result.error,
          },
          this.#cursor,
        );
      }
      if (result.status === "stopped") {
        return withCursor({ ...base, status: "stopped" as const }, this.#cursor);
      }
      if (result.publishedEventIds.length === 0) {
        return withCursor({ ...base, status: "drained" as const }, this.#cursor);
      }
    }
  }

  async #publish(event: OutboxEvent): Promise<void> {
    const fingerprint = JSON.stringify(event);
    const previous = this.#fingerprints.get(event.eventId);
    if (previous !== undefined) {
      if (previous !== fingerprint) {
        rejectOutboxRelayPump(
          "duplicate_event",
          "outbox event id was redelivered with a different body",
          { eventId: event.eventId },
        );
      }
      return;
    }
    if (this.#cursor !== undefined && event.sequence <= this.#cursor.sequence) {
      rejectOutboxRelayPump(
        "non_monotonic_sequence",
        "new outbox event sequence must advance the projection cursor",
        {
          eventId: event.eventId,
          sequence: event.sequence,
          cursorSequence: this.#cursor.sequence,
        },
      );
    }

    const stored = clone(event);
    const candidate = [...this.#events, stored];
    const boardId = transactionBoardId(stored);
    const boardProjection = projectBoardReadModelFromOutbox(
      candidate.filter((item) => item.eventType !== BOARD_TRANSACTION_ACCEPTED || transactionBoardId(item) === boardId),
      this.#optionsBoardId === undefined || this.#optionsBoardId === boardId ? this.#boardProjectionOptions : undefined,
    );
    if (boardId !== undefined && stored.boardId !== undefined && stored.boardId !== boardId) {
      throw new Error("Outbox event boardId must match its transaction boardId.");
    }
    await projectUndoLineageFromOutbox(candidate, { store: this.#lineageStore });

    this.#events.push(stored);
    this.#fingerprints.set(stored.eventId, fingerprint);
    this.#cursor = { eventId: stored.eventId, sequence: stored.sequence };
    if (boardId !== undefined) {
      this.#optionsBoardId ??= boardId;
      this.#boardReadModels.set(boardId, boardProjection.readModel);
      this.#lastBoardId = boardId;
    }
  }
}
