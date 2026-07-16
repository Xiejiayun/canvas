import type { BoardCommand } from "@societas/board-schema";
import { parseBoardCommandIntake } from "@societas/command-intake";

import { rejectCommandTransport } from "./errors.js";

const REQUEST_KEYS = new Set(["method", "path", "body"]);
const REQUIRED_KEYS = ["method", "path", "body"] as const;
const COMMAND_PATH = /^\/api\/boards\/([^/]+)\/commands$/;

type RecordValue = Record<string, unknown>;

function requestRecord(raw: unknown): RecordValue {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    rejectCommandTransport("request envelope must be an object", "$");
  }
  return raw as RecordValue;
}

export function decodeBoardCommandRequest(raw: unknown): BoardCommand {
  const request = requestRecord(raw);
  for (const key of REQUIRED_KEYS) {
    if (!(key in request)) {
      rejectCommandTransport("field is required", `$.${key}`);
    }
  }
  for (const key of Object.keys(request)) {
    if (!REQUEST_KEYS.has(key)) {
      rejectCommandTransport("field is not part of the request envelope", `$.${key}`);
    }
  }
  if (typeof request["method"] !== "string") {
    rejectCommandTransport("method must be a string", "$.method");
  }
  if (request["method"] !== "POST") {
    rejectCommandTransport("method must be POST", "$.method");
  }
  if (typeof request["path"] !== "string") {
    rejectCommandTransport("path must be a string", "$.path");
  }
  const match = COMMAND_PATH.exec(request["path"]);
  if (match === null) {
    rejectCommandTransport(
      "path must match /api/boards/{boardId}/commands",
      "$.path",
    );
  }
  const routeBoardId = match[1];
  if (routeBoardId === undefined || routeBoardId === "") {
    rejectCommandTransport("path boardId must be non-empty", "$.path");
  }

  const command = parseBoardCommandIntake(request["body"]);
  if (command.boardId !== routeBoardId) {
    rejectCommandTransport(
      "body boardId must match the request path",
      "$.body.boardId",
      { routeBoardId, bodyBoardId: command.boardId },
    );
  }
  return command;
}
