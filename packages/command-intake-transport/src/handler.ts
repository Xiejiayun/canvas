import { IntakeRejected } from "@societas/command-intake";

import { decodeBoardCommandRequest } from "./decode.js";
import {
  encodeApplyCommandResult,
  encodeCommandTransportError,
} from "./encode.js";
import { CommandTransportRejected } from "./errors.js";
import type {
  BoardCommandTransportPorts,
  BoardCommandTransportResponse,
} from "./types.js";

export async function handleBoardCommandRequest(
  raw: unknown,
  ports: BoardCommandTransportPorts,
): Promise<BoardCommandTransportResponse> {
  try {
    const command = decodeBoardCommandRequest(raw);
    const result = await ports.boardService.applyCommand(
      command,
      ports.applyContext,
    );
    return encodeApplyCommandResult(result);
  } catch (error: unknown) {
    if (
      error instanceof CommandTransportRejected ||
      error instanceof IntakeRejected
    ) {
      return encodeCommandTransportError(error);
    }
    throw error;
  }
}
