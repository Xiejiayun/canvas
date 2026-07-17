import { createHash } from "node:crypto";

import type { BoardCommand } from "@societas/board-schema";

const BOARD_COMMAND_HASH_VERSION = "board-command:v2";

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${fields.join(",")}}`;
}

export function hashCanonicalJson(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function boardCommandRequestHash(command: BoardCommand): string {
  const { commandId, clientTimestamp, ...semanticCommand } = command;
  void commandId;
  void clientTimestamp;
  return `${BOARD_COMMAND_HASH_VERSION}:${hashCanonicalJson(semanticCommand)}`;
}
