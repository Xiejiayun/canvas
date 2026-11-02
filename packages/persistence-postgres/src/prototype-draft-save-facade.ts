import type { ApplyCommandContext, ApplyCommandResult } from "@societas/board-service";
import { BoardService } from "@societas/board-service";
import type { BoardCommand, ID } from "@societas/board-schema";
import { assertLegacyPlacementCompatibility, assertWorkspaceArtifactCompatibility } from "@societas/editable-artifact-contracts";
import type {
  PrototypeArtifactRecord,
  PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";

import { PostgresPersistenceAdapter } from "./adapter.js";
import { PostgresPrototypeArtifactStore, PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { bindSqlClientToTransaction, type SqlClient } from "./sql-client.js";

export interface PrototypeDraftRevisionWrite {
  artifact: PrototypeArtifactRecord;
  revision: PrototypeArtifactRevisionRecord;
  expectedBaseRevisionId?: ID;
}

export interface PrototypeDraftBoardWrite {
  command: BoardCommand;
  context: ApplyCommandContext;
}

export interface PrototypeDraftSaveInput {
  /** Only a new generated legacy artifact may be added to a native-aware mixed Board. */
  newArtifactCapabilities?: unknown;
  revision?: PrototypeDraftRevisionWrite;
  board?: PrototypeDraftBoardWrite;
}

type BoardConflict = Extract<ApplyCommandResult, { status: "conflict" }>;

class BoardConflictRollback extends Error {
  constructor(readonly result: BoardConflict) {
    super("draft Board write conflicted");
    this.name = "BoardConflictRollback";
  }
}

export class PostgresPrototypeDraftSaveFacade {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async saveDraft(input: PrototypeDraftSaveInput): Promise<ApplyCommandResult | undefined> {
    if (input.revision === undefined && input.board === undefined) {
      throw new TypeError("draft save requires an artifact revision or Board write");
    }
    if (input.newArtifactCapabilities !== undefined) {
      const operations = input.board?.command.operations;
      if (operations?.length !== 1 || operations[0]?.type !== "createElement" || (operations[0].element.type !== "ui" && operations[0].element.type !== "diagram")
        || input.revision !== undefined && (input.revision.expectedBaseRevisionId !== undefined || input.revision.revision.revisionNumber !== 1 || operations[0].element.artifactId !== input.revision.artifact.artifactId)) {
        throw new TypeError("Mixed-Board generation must only create a new legacy artifact placement.");
      }
    }

    try {
      return await this.#client.transaction(async (tx) => {
        if (input.board !== undefined) {
          await tx.query(
            "SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE",
            [input.board.command.boardId],
          );
        }

        const bound = bindSqlClientToTransaction(tx);
        if (input.board !== undefined) {
          const current = await new PostgresPersistenceAdapter(bound).getLatestBoardSnapshot(input.board.command.boardId);
          if (current !== undefined) {
            if (input.newArtifactCapabilities !== undefined) {
              await assertWorkspaceArtifactCompatibility(new PostgresEditableArtifactStore(bound), current.document, current.document.projectId, input.newArtifactCapabilities);
            } else {
              const store = new PostgresPrototypeArtifactStore(bound);
              await assertWorkspaceArtifactCompatibility(store, current.document, current.document.projectId, undefined);
              await assertLegacyPlacementCompatibility(store, current.document);
            }
          }
        }
        if (input.revision !== undefined) {
          await new PostgresPrototypeArtifactStore(bound).saveArtifactRevision(
            input.revision.artifact,
            input.revision.revision,
            input.revision.expectedBaseRevisionId,
          );
        }
        if (input.board === undefined) return undefined;

        const result = await new BoardService(
          new PostgresPersistenceAdapter(bound),
        ).applyCommand(input.board.command, {
          ...input.board.context,
          ...(input.revision === undefined ? {} : {
            createdArtifactRevisionIds: [...new Set([
              ...(input.board.context.createdArtifactRevisionIds ?? []),
              input.revision.revision.revisionId,
            ])],
          }),
        });
        if (result.status === "conflict") throw new BoardConflictRollback(result);
        return result;
      });
    } catch (error) {
      if (error instanceof BoardConflictRollback) return error.result;
      throw error;
    }
  }
}
