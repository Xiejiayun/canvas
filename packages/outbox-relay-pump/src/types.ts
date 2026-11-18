import type { ID } from "@canvas/board-schema";
import type {
  BoardReadModel,
  ProjectBoardReadModelOptions,
} from "@canvas/outbox-projection";
import type {
  OutboxRelayPort,
  RetryContext,
} from "@canvas/outbox-relay";
import type { OutboxEvent } from "@canvas/persistence-ports";
import type { UndoLineageStore } from "@canvas/undo-lineage-store";

export interface OutboxRelayProjectionPumpOptions {
  port: OutboxRelayPort;
  clock: () => string;
  maxAttempts?: number;
  backoff?: (context: RetryContext) => Promise<void>;
  /** Applies to baseDocument.id, or the first projected board when no base is supplied. */
  boardProjectionOptions?: ProjectBoardReadModelOptions;
  lineageStore?: UndoLineageStore;
}

export interface OutboxRelayPumpCursor {
  eventId: ID;
  sequence: number;
}

export type UndoLineageReadView = Pick<
  UndoLineageStore,
  "getLineage" | "isUndone"
>;

export interface OutboxRelayPumpSnapshot {
  /** Receipt position in the complete outbox stream, across all boards. */
  cursor?: OutboxRelayPumpCursor;
  collectedEventIds: ID[];
  /** The requested board, or the last updated one when snapshot() has no boardId. */
  boardReadModel: BoardReadModel;
  /** Independent projections keyed by Board ID. */
  boardReadModels: ReadonlyMap<ID, BoardReadModel>;
  lineageStore: UndoLineageReadView;
}

interface DrainResultBase {
  publishedEventIds: ID[];
  allPublishedEventIds: ID[];
  cursor?: OutboxRelayPumpCursor;
}

export type OutboxRelayPumpDrainResult =
  | (DrainResultBase & { status: "drained" | "stopped" })
  | (DrainResultBase & {
      status: "failed";
      failedEventId: ID;
      attempts: number;
      error: unknown;
    });

export type { OutboxEvent, OutboxRelayPort, UndoLineageStore };
