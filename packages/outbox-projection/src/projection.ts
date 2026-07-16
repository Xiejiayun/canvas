import type { BoardTransaction } from "@societas/board-schema";
import { buildBoardReadModel } from "@societas/board-read-model";
import type { OutboxEvent } from "@societas/persistence-ports";

import { rejectOutboxProjection } from "./errors.js";
import {
  BOARD_TRANSACTION_ACCEPTED,
  type OutboxProjectionResult,
  type ProjectBoardReadModelOptions,
} from "./types.js";

type RecordValue = Record<string, unknown>;

const EVENT_KEYS = new Set([
  "eventId",
  "sequence",
  "eventType",
  "tenantId",
  "projectId",
  "boardId",
  "actorId",
  "correlationId",
  "causationId",
  "payload",
  "createdAt",
  "publishedAt",
]);

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectOutboxProjection("invalid_type", "must be an object", path);
  }
  return value as RecordValue;
}

function noExtraKeys(
  value: RecordValue,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      rejectOutboxProjection(
        "forbidden_field",
        "field is not part of the outbox event contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectOutboxProjection("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectOutboxProjection("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectOutboxProjection("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function safeIntegerAt(value: RecordValue, key: string, path: string): number {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectOutboxProjection("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectOutboxProjection("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectOutboxProjection(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function transactionPayloadAt(value: RecordValue, path: string): unknown {
  const payloadPath = `${path}.payload`;
  const payload = recordAt(value["payload"], payloadPath);
  if (!("transaction" in payload)) {
    rejectOutboxProjection(
      "missing_required_field",
      "field is required",
      `${payloadPath}.transaction`,
    );
  }
  return payload["transaction"];
}

interface AcceptedEvent {
  eventId: string;
  sequence: number;
  transaction: unknown;
}

function acceptedEventAt(
  value: unknown,
  index: number,
): AcceptedEvent | undefined {
  const path = `$[${index}]`;
  const event = recordAt(value, path);
  noExtraKeys(event, EVENT_KEYS, path);
  const eventId = stringAt(event, "eventId", path);
  const sequence = safeIntegerAt(event, "sequence", path);
  const eventType = stringAt(event, "eventType", path);
  if (eventType !== BOARD_TRANSACTION_ACCEPTED) return undefined;
  const transaction = transactionPayloadAt(event, path);
  return { eventId, sequence, transaction };
}

export function projectBoardReadModelFromOutbox(
  events: readonly OutboxEvent[] | unknown,
  options?: ProjectBoardReadModelOptions,
): OutboxProjectionResult {
  if (!Array.isArray(events)) {
    rejectOutboxProjection("invalid_type", "must be an array", "$");
  }
  const accepted: AcceptedEvent[] = [];
  const seenSequences = new Set<number>();
  const seenEventIds = new Set<string>();
  for (const [index, value] of events.entries()) {
    const event = acceptedEventAt(value, index);
    if (event === undefined) continue;
    if (seenEventIds.has(event.eventId)) {
      rejectOutboxProjection(
        "invalid_value",
        "outbox event id must be unique",
        `$[${index}].eventId`,
      );
    }
    if (seenSequences.has(event.sequence)) {
      rejectOutboxProjection(
        "invalid_value",
        "outbox sequence must be unique",
        `$[${index}].sequence`,
      );
    }
    seenEventIds.add(event.eventId);
    seenSequences.add(event.sequence);
    accepted.push(event);
  }
  accepted.sort((left, right) => left.sequence - right.sequence);
  const transactions = accepted.map(
    (event) => event.transaction as BoardTransaction,
  );
  const readModel = buildBoardReadModel(
    transactions,
    options?.readModelOptions,
  );
  return {
    readModel,
    projectedEventIds: accepted.map((event) => event.eventId),
    transactions,
  };
}
