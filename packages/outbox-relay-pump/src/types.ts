import type { ID } from "@societas/board-schema";
import type {
  BoardReadModel,
  ProjectBoardReadModelOptions,
} from "@societas/outbox-projection";
import type {
  OutboxRelayPort,
  RetryContext,
} from "@societas/outbox-relay";
import type { OutboxEvent } from "@societas/persistence-ports";
import type { UndoLineageStore } from "@societas/undo-lineage-store";

export interface OutboxRelayProjectionPumpOptions {
  port: OutboxRelayPort;
  clock: () => string;
  maxAttempts?: number;
  backoff?: (context: RetryContext) => Promise<void>;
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
  cursor?: OutboxRelayPumpCursor;
  collectedEventIds: ID[];
  boardReadModel: BoardReadModel;
  /** Independent projections keyed by Board ID; boardReadModel is the last updated one. */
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
