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
    const decodedCommand = decodeBoardCommandRequest(raw);
    const deps = ports.depsFor(decodedCommand);
    const command = {
      ...decodedCommand,
      commandId: deps.commandId,
      clientTimestamp: deps.clientTimestamp,
    };
    const result = await ports.boardService.applyCommand(
      command,
      deps.applyContext,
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
