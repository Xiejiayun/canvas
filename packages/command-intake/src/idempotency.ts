import type { BoardCommand } from "@societas/board-schema";
import type { ApplyCommandContext } from "@societas/board-service";

export interface BoardCommandIdempotencyScope {
  tenantId: string;
  actorId: string;
  operation: "board-command";
  boardId: string;
}

export interface DerivedBoardCommandIdempotency {
  scope: BoardCommandIdempotencyScope;
  idempotencyKey: string;
}

export function deriveBoardCommandIdempotency(
  command: BoardCommand,
  context: Pick<ApplyCommandContext, "tenantId" | "actor">,
): DerivedBoardCommandIdempotency {
  return {
    scope: {
      tenantId: context.tenantId,
      actorId: context.actor.actorId,
      operation: "board-command",
      boardId: command.boardId,
    },
    idempotencyKey: command.idempotencyKey,
  };
}
