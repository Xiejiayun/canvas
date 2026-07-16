import { buildBoardReadModel } from "@societas/board-read-model";
import { runBoardInteraction } from "@societas/board-vertical";

import type {
  BoardSessionPorts,
  BoardSessionReadModel,
  BoardSessionResult,
} from "./types.js";

export async function runBoardSession(
  inputs: readonly unknown[],
  ports: BoardSessionPorts,
): Promise<BoardSessionResult> {
  const initial = buildBoardReadModel([], ports.readModelOptions);
  let currentReadModel: BoardSessionReadModel = {
    boardRevision: initial.boardRevision,
    document: initial.document,
  };
  const transactions = [];

  for (const [index, input] of inputs.entries()) {
    const readModelOptions =
      ports.readModelOptions === undefined
        ? { baseDocument: currentReadModel.document }
        : {
            ...ports.readModelOptions,
            baseDocument: currentReadModel.document,
          };
    const interaction = await runBoardInteraction(input, {
      boardService: ports.boardService,
      applyContext: ports.applyContextAt(index),
      readModelOptions,
    });
    if (interaction.status === "conflict") {
      return {
        status: "conflict",
        appliedCount: transactions.length,
        rejection: interaction.rejection,
      };
    }
    transactions.push(interaction.transaction);
    currentReadModel = interaction.readModel;
  }

  return {
    status: "completed",
    transactions,
    readModel: currentReadModel,
  };
}
