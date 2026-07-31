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
  constructor(private readonly client: SqlClient) {}

  async save(input: ProjectContextSaveInput): Promise<ProjectContextSaveResult> {
    try {
      return await this.client.transaction(async (tx) => {
        await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [input.board.boardId]);
        const bound = bindSqlClientToTransaction(tx);
        const revision = await new PostgresProjectContextStore(bound).saveRevision(input.projectContext);
        const board = await new BoardService(new PostgresPersistenceAdapter(bound)).applyCommand({
          commandId: `project-context-board:${revision.id}`,
          boardId: input.board.boardId,
          requestedIntent: "Bind the saved Project context revision",
          idempotencyKey: `project-context-board:${input.projectContext.idempotencyKey}`,
          clientTimestamp: revision.createdAt,
          baseBoardRevision: input.board.expectedBoardRevision,
          preconditions: [{
            entityType: "board",
            entityId: input.board.boardId,
            expectedRevision: input.board.expectedBoardRevision,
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
        }, input.board.context);
        if (board.status === "conflict") throw new ProjectContextBoardConflict(board);
        return { status: "saved" as const, revision, board };
      });
    } catch (error) {
      if (error instanceof ProjectContextBoardConflict) return { status: "conflict", board: error.board };
      throw error;
    }
  }
}
