import type { ID } from "@societas/board-schema";
import { projectUndoLineageFromOutbox } from "@societas/undo-lineage-projection";
import { runRedo, runUndo } from "@societas/undo-redo-vertical";

import type {
  ReplayedLineage,
  RunUndoRedoDeps,
  UndoRedoLineageInput,
  UndoRedoLineageServicePorts,
  UndoRedoResult,
} from "./types.js";

/**
 * Folds the persisted outbox stream into a live undo-lineage store. The store
 * is the single source of truth consulted by undo/redo preparation, so the
 * facade always rebuilds it from the durable event log rather than trusting an
 * in-memory cache.
 */
export async function replayLineage(
  ports: Pick<UndoRedoLineageServicePorts, "port">,
): Promise<ReplayedLineage> {
  const events = await ports.port.listPendingOutboxEvents();
  const result = await projectUndoLineageFromOutbox(events);
  return { store: result.store, projectedEventIds: result.projectedEventIds };
}

async function currentBoard(
  ports: UndoRedoLineageServicePorts,
  boardId: ID,
) {
  const snapshot = await ports.port.getLatestBoardSnapshot(boardId);
  return snapshot === undefined ? undefined : snapshot.document;
}

export async function undoWithLineage(
  input: UndoRedoLineageInput,
  ports: UndoRedoLineageServicePorts,
  deps: RunUndoRedoDeps,
): Promise<UndoRedoResult> {
  const { store } = await replayLineage(ports);
  return runUndo(input, {
    boardService: ports.boardService,
    applyContext: { ...deps.applyContext, source: "undo" },
    lineageStore: store,
    undoContext: {
      transactions: {
        getBoardTransaction: (id: ID) => ports.port.getBoardTransaction(id),
      },
      boardView: {
        getCurrentBoard: (boardId: ID) => currentBoard(ports, boardId),
        getBoardAtSequence: (boardId: ID, sequence: number) =>
          ports.history.getBoardAtSequence(boardId, sequence),
      },
      actorId: ports.actorId,
      commandId: deps.commandId,
      clientTimestamp: ports.clientTimestamp,
    },
  });
}

export async function redoWithLineage(
  input: UndoRedoLineageInput,
  ports: UndoRedoLineageServicePorts,
  deps: RunUndoRedoDeps,
): Promise<UndoRedoResult> {
  const { store } = await replayLineage(ports);
  return runRedo(input, {
    boardService: ports.boardService,
    applyContext: deps.applyContext,
    lineageStore: store,
    redoContext: {
      transactions: {
        getBoardTransaction: (id: ID) => ports.port.getBoardTransaction(id),
      },
      boardView: {
        getCurrentBoard: (boardId: ID) => currentBoard(ports, boardId),
      },
      undoLineage: {
        isUndone: (id: ID) => store.isUndone(id),
      },
      actorId: ports.actorId,
      commandId: deps.commandId,
      clientTimestamp: ports.clientTimestamp,
    },
  });
}
