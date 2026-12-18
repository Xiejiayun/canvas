import { createHash } from "node:crypto";

import {
  BOARD_TRANSACTION_ACCEPTED,
  projectBoardReadModelFromOutbox,
  type BoardReadModel,
  type ProjectBoardReadModelOptions,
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

const DEFAULT_MAX_RETAINED_EVENT_HISTORY = 10_000;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function fingerprintOf(event: OutboxEvent): string {
  return createHash("sha256").update(JSON.stringify(event)).digest("hex");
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
  readonly #maxRetainedHistory: number;
  readonly #collectedEventIds: string[] = [];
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
    this.#maxRetainedHistory =
      options.maxRetainedEventHistory !== undefined
      && Number.isSafeInteger(options.maxRetainedEventHistory)
      && options.maxRetainedEventHistory >= 1
        ? options.maxRetainedEventHistory
        : DEFAULT_MAX_RETAINED_EVENT_HISTORY;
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
      ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }),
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
    const rawEntries = new Map(this.#boardReadModels);
    const collectedEventIds = this.#collectedEventIds.slice();
    let lazyBoardReadModels: Map<string, BoardReadModel> | undefined;
    let lazySelectedReadModel: BoardReadModel | undefined;
    return withCursor(
      {
        collectedEventIds,
        get boardReadModel(): BoardReadModel {
          lazySelectedReadModel ??= cloneBoardReadModel(boardReadModel);
          return lazySelectedReadModel;
        },
        get boardReadModels(): Map<string, BoardReadModel> {
          if (lazyBoardReadModels === undefined) {
            lazyBoardReadModels = new Map<string, BoardReadModel>();
            for (const [id, model] of rawEntries) {
              lazyBoardReadModels.set(id, cloneBoardReadModel(model));
            }
          }
          return lazyBoardReadModels;
        },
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
    if (events.length === 0) return;

    // Single-pass validation, deduplication, and per-board bucketing so recovery
    // runs in O(N) instead of O(N^2) full-history replays per event.
    const pending: Array<{ event: OutboxEvent; fingerprint: string; boardId: string | undefined }> = [];
    const seenInBatch = new Map<string, string>();
    let simulatedCursorSequence = this.#cursor?.sequence;

    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      const fingerprint = fingerprintOf(event);
      const previous = this.#fingerprints.get(event.eventId) ?? seenInBatch.get(event.eventId);
      if (previous !== undefined) {
        if (previous !== fingerprint) {
          rejectOutboxRelayPump(
            "duplicate_event",
            "outbox event id was redelivered with a different body",
            { eventId: event.eventId },
          );
        }
        continue;
      }
      if (simulatedCursorSequence !== undefined && event.sequence <= simulatedCursorSequence) {
        rejectOutboxRelayPump(
          "non_monotonic_sequence",
          "new outbox event sequence must advance the projection cursor",
          {
            eventId: event.eventId,
            sequence: event.sequence,
            cursorSequence: simulatedCursorSequence,
          },
        );
      }
      seenInBatch.set(event.eventId, fingerprint);
      simulatedCursorSequence = event.sequence;
      pending.push({ event, fingerprint, boardId: transactionBoardId(event) });
    }

    if (pending.length === 0) return;

    // Validate all non-board / board-envelope events and group board-transaction
    // events per board so each board reduces its recovered batch in one O(K) pass.
    let nextOptionsBoardId = this.#optionsBoardId;
    const perBoardEvents = new Map<string, OutboxEvent[]>();
    const nonBoardOrMalformed: OutboxEvent[] = [];

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]!;
      const { event, boardId } = item;
      if (boardId !== undefined && event.boardId !== undefined && event.boardId !== boardId) {
        throw new Error("Outbox event boardId must match its transaction boardId.");
      }
      if (boardId === undefined) {
        nonBoardOrMalformed.push(event);
        continue;
      }
      nextOptionsBoardId ??= boardId;
      let bucket = perBoardEvents.get(boardId);
      if (bucket === undefined) {
        bucket = [];
        perBoardEvents.set(boardId, bucket);
      }
      bucket.push(event);
    }

    if (nonBoardOrMalformed.length > 0) {
      // Preserves exact OutboxProjectionRejected semantics for malformed events.
      projectBoardReadModelFromOutbox(nonBoardOrMalformed, undefined);
    }

    const updatedBoardModels = new Map<string, BoardReadModel>();
    for (const [boardId, boardEvents] of perBoardEvents) {
      const options = this.#incrementalBoardProjectionOptions(boardId, nextOptionsBoardId);
      const projection = projectBoardReadModelFromOutbox(boardEvents, options);
      updatedBoardModels.set(boardId, projection.readModel);
    }

    await projectUndoLineageFromOutbox(
      pending.map((item) => item.event),
      { store: this.#lineageStore },
    );

    // Commit all validated state atomically after projections succeed.
    this.#optionsBoardId = nextOptionsBoardId;
    for (const [boardId, model] of updatedBoardModels) {
      this.#boardReadModels.set(boardId, model);
    }
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]!;
      this.#recordEvent(item.event.eventId, item.fingerprint);
      this.#cursor = { eventId: item.event.eventId, sequence: item.event.sequence };
      if (item.boardId !== undefined) {
        this.#lastBoardId = item.boardId;
      }
    }
  }

  async drain(): Promise<OutboxRelayPumpDrainResult> {
    const publishedEventIds: string[] = [];
    while (true) {
      const result = await this.#relay.runOnce();
      publishedEventIds.push(...result.publishedEventIds);
      this.#appendPublishedIds(result.publishedEventIds);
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

  #incrementalBoardProjectionOptions(
    boardId: string,
    effectiveOptionsBoardId: string | undefined,
  ): ProjectBoardReadModelOptions | undefined {
    const existing = this.#boardReadModels.get(boardId);
    const appliesConfigured =
      effectiveOptionsBoardId === undefined || effectiveOptionsBoardId === boardId;
    const configuredEntityStates = appliesConfigured
      ? this.#boardProjectionOptions?.readModelOptions?.entityStates
      : undefined;
    if (existing !== undefined) {
      return {
        readModelOptions: {
          baseDocument: existing.document,
          ...(configuredEntityStates === undefined ? {} : { entityStates: configuredEntityStates }),
        },
      };
    }
    return appliesConfigured ? this.#boardProjectionOptions : undefined;
  }

  #recordEvent(eventId: string, fingerprint: string): void {
    this.#collectedEventIds.push(eventId);
    this.#fingerprints.set(eventId, fingerprint);
    while (this.#collectedEventIds.length > this.#maxRetainedHistory) {
      const evicted = this.#collectedEventIds.shift();
      if (evicted !== undefined) {
        this.#fingerprints.delete(evicted);
      }
    }
  }

  #appendPublishedIds(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.#allPublishedEventIds.push(...ids);
    const overflow = this.#allPublishedEventIds.length - this.#maxRetainedHistory;
    if (overflow > 0) {
      this.#allPublishedEventIds.splice(0, overflow);
    }
  }

  async #publish(event: OutboxEvent): Promise<void> {
    const fingerprint = fingerprintOf(event);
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

    const boardId = transactionBoardId(event);
    if (boardId !== undefined && event.boardId !== undefined && event.boardId !== boardId) {
      throw new Error("Outbox event boardId must match its transaction boardId.");
    }
    const boardProjection = projectBoardReadModelFromOutbox(
      [event],
      boardId === undefined
        ? undefined
        : this.#incrementalBoardProjectionOptions(boardId, this.#optionsBoardId),
    );
    await projectUndoLineageFromOutbox([event], { store: this.#lineageStore });

    this.#recordEvent(event.eventId, fingerprint);
    this.#cursor = { eventId: event.eventId, sequence: event.sequence };
    if (boardId !== undefined) {
      this.#optionsBoardId ??= boardId;
      this.#boardReadModels.set(boardId, boardProjection.readModel);
      this.#lastBoardId = boardId;
    }
  }
}
