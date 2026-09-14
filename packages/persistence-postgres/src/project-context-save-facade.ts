import type { ApplyCommandContext, ApplyCommandResult } from "@societas/board-service";
import { BoardService } from "@societas/board-service";

import { PostgresPersistenceAdapter } from "./adapter.js";
import {
  PostgresProjectContextStore,
  type SaveProjectContextInput,
} from "./project-context-store.js";
import { bindSqlClientToTransaction, type SqlClient } from "./sql-client.js";

export interface ProjectContextBoardWrite {
  boardId: string;
  expectedBoardRevision: number;
  context: ApplyCommandContext;
}

export interface ProjectContextSaveInput {
  projectContext: SaveProjectContextInput;
  board: ProjectContextBoardWrite;
}

export type ProjectContextSaveResult =
  | {
      status: "saved";
      revision: Awaited<ReturnType<PostgresProjectContextStore["saveRevision"]>>;
      board: Extract<ApplyCommandResult, { status: "accepted" }>;
    }
  | { status: "conflict"; board: Extract<ApplyCommandResult, { status: "conflict" }> };

class ProjectContextBoardConflict extends Error {
  constructor(readonly board: Extract<ApplyCommandResult, { status: "conflict" }>) {
    super("Project context Board binding conflicted");
    this.name = "ProjectContextBoardConflict";
  }
}

export class PostgresProjectContextSaveFacade {
  constructor(private readonly client: SqlClient, private readonly options?: { shareAcrossProjectBoards: boolean; legacyBoardId: string }) {}

  async save(input: ProjectContextSaveInput): Promise<ProjectContextSaveResult> {
    try {
      return await this.client.transaction(async (tx) => {
        let boardIds = [input.board.boardId];
        if (this.options?.shareAcrossProjectBoards) {
          // Serialize the set of Boards with Canvas creation, then lock in one order.
          await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`project-canvas-context:${input.projectContext.revision.projectId}`]);
          const heads = await tx.query(`SELECT h.board_id FROM board_head h
            WHERE h.board_id = $1 OR EXISTS (
              SELECT 1 FROM board_snapshot s WHERE s.board_id = h.board_id AND s.board_sequence = h.current_sequence AND s.document->>'projectId' = $2
            ) ORDER BY h.board_id FOR UPDATE`, [input.board.boardId, input.projectContext.revision.projectId]);
          boardIds = heads.rows.map((row) => String(row["board_id"]));
        } else {
          await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [input.board.boardId]);
        }
        const bound = bindSqlClientToTransaction(tx);
        const revision = await new PostgresProjectContextStore(bound).saveRevision(input.projectContext);
        const adapter = new PostgresPersistenceAdapter(bound);
        const service = new BoardService(adapter);
        let sourceBoard: Extract<ApplyCommandResult, { status: "accepted" }> | undefined;
        for (const boardId of boardIds) {
          const source = boardId === input.board.boardId;
          const snapshot = await adapter.getLatestBoardSnapshot(boardId);
          if (!source && snapshot?.document.contextRevisionId === revision.id) continue;
          const expectedBoardRevision = source ? input.board.expectedBoardRevision : snapshot?.boardSequence;
          if (expectedBoardRevision === undefined) throw new Error("Project Canvas snapshot is missing.");
          const suffix = this.options === undefined || boardId === this.options.legacyBoardId ? "" : `:${boardId}`;
          const context = source ? input.board.context : {
            ...input.board.context,
            transactionId: `${input.board.context.transactionId}:${boardId}`,
            snapshotId: `${input.board.context.snapshotId}:${boardId}`,
            outboxEventId: `${input.board.context.outboxEventId}:${boardId}`,
          };
          const board = await service.applyCommand({
            commandId: `project-context-board:${revision.id}${suffix}`,
            boardId,
            requestedIntent: "Bind the saved Project context revision",
            idempotencyKey: `project-context-board:${input.projectContext.idempotencyKey}`,
            clientTimestamp: revision.createdAt,
            baseBoardRevision: expectedBoardRevision,
            preconditions: [{
              entityType: "board",
              entityId: boardId,
              expectedRevision: expectedBoardRevision,
            }],
            operations: [{
              operationId: `set-board-context:${revision.id}`,
              schemaVersion: 1,
              type: "setBoardContext",
              contextRevisionId: revision.id,
              ...(revision.designSystemRevisionId === undefined ? {} : {
                designSystemRevisionId: revision.designSystemRevisionId,
              }),
            }],
          }, context);
          if (board.status === "conflict") throw new ProjectContextBoardConflict(board);
          if (source) sourceBoard = board;
        }
        if (sourceBoard === undefined) throw new Error("Project context source Canvas was not updated.");
        return { status: "saved" as const, revision, board: sourceBoard };
      });
    } catch (error) {
      if (error instanceof ProjectContextBoardConflict) return { status: "conflict", board: error.board };
      throw error;
    }
  }
}
