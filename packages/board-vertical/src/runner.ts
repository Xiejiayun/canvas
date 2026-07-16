import { buildBoardReadModel } from "@societas/board-read-model";
import { parseBoardCommandIntake } from "@societas/command-intake";

import type {
  BoardInteractionPorts,
  BoardInteractionResult,
} from "./types.js";

export async function runBoardInteraction(
  input: unknown,
  ports: BoardInteractionPorts,
): Promise<BoardInteractionResult> {
  const command = parseBoardCommandIntake(input);
  const result = await ports.boardService.applyCommand(
    command,
    ports.applyContext,
  );
  if (result.status === "conflict") return result;

  const readModel = buildBoardReadModel(
    [result.transaction],
    ports.readModelOptions,
  );
  return {
    status: "accepted",
    transaction: result.transaction,
    readModel: {
      boardRevision: readModel.boardRevision,
      document: readModel.document,
    },
  };
}
