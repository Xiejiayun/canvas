import type { BoardTransaction } from "@societas/board-schema";
import type { OutboxEvent } from "@societas/persistence-ports";
import { InMemoryUndoLineageStore } from "@societas/undo-lineage-store";

import { rejectUndoLineageProjection } from "./errors.js";
import {
  BOARD_TRANSACTION_ACCEPTED,
  type ProjectUndoLineageOptions,
  type UndoLineageProjectionResult,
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
const PAYLOAD_KEYS = new Set(["transaction", "requestedIntent"]);
const TRANSACTION_KEYS = new Set([
  "transactionId",
  "boardId",
  "actor",
  "source",
  "idempotencyKey",
  "preconditions",
  "operations",
  "inverseOperations",
  "beforeBoardRevision",
  "afterBoardRevision",
  "createdArtifactRevisionIds",
  "acceptedAt",
  "boardSequence",
]);
const ACTOR_KEYS = new Set(["actorId", "actorType"]);
const TRANSACTION_SOURCES = new Set([
  "human",
  "agent-apply",
  "undo",
  "redo",
  "migration",
  "system",
]);
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectUndoLineageProjection("invalid_type", "must be an object", path);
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
      rejectUndoLineageProjection(
        "forbidden_field",
        "field is not part of the undo-lineage projection contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectUndoLineageProjection(
      "missing_required_field",
      "field is required",
      fieldPath,
    );
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectUndoLineageProjection("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectUndoLineageProjection("invalid_value", "must be non-empty", fieldPath);
  }
  return field;
}

function optionalStringAt(
  value: RecordValue,
  key: string,
  path: string,
): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string") {
    rejectUndoLineageProjection(
      "invalid_type",
      "must be a string when present",
      `${path}.${key}`,
    );
  }
  if (field === "") {
    rejectUndoLineageProjection(
      "invalid_value",
      "must be non-empty when present",
      `${path}.${key}`,
    );
  }
  return field;
}

function safeIntegerAt(value: RecordValue, key: string, path: string): number {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectUndoLineageProjection(
      "missing_required_field",
      "field is required",
      fieldPath,
    );
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectUndoLineageProjection("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectUndoLineageProjection(
      "invalid_value",
      "must be a safe integer >= 0",
      fieldPath,
    );
  }
  return field;
}

function arrayAt(value: RecordValue, key: string, path: string): unknown[] {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectUndoLineageProjection(
      "missing_required_field",
      "field is required",
      fieldPath,
    );
  }
  const field = value[key];
  if (!Array.isArray(field)) {
    rejectUndoLineageProjection("invalid_type", "must be an array", fieldPath);
  }
  return field;
}

function transactionAt(value: unknown, path: string): BoardTransaction {
  const transaction = recordAt(value, path);
  noExtraKeys(transaction, TRANSACTION_KEYS, path);
  const actor = recordAt(transaction["actor"], `${path}.actor`);
  noExtraKeys(actor, ACTOR_KEYS, `${path}.actor`);
  const actorType = stringAt(actor, "actorType", `${path}.actor`);
  if (actorType !== "human" && actorType !== "agent") {
    rejectUndoLineageProjection(
      "unsupported_value",
      "must be human or agent",
      `${path}.actor.actorType`,
    );
  }
  const source = stringAt(transaction, "source", path);
  if (!TRANSACTION_SOURCES.has(source)) {
    rejectUndoLineageProjection(
      "unsupported_value",
      "must be a declared transaction source",
      `${path}.source`,
    );
  }
  arrayAt(transaction, "preconditions", path);
  arrayAt(transaction, "operations", path);
  arrayAt(transaction, "createdArtifactRevisionIds", path);
  if (
    transaction["inverseOperations"] !== undefined &&
    !Array.isArray(transaction["inverseOperations"])
  ) {
    rejectUndoLineageProjection(
      "invalid_type",
      "must be an array when present",
      `${path}.inverseOperations`,
    );
  }
  const acceptedAt = stringAt(transaction, "acceptedAt", path);
  if (!ISO_DATE_TIME.test(acceptedAt) || !Number.isFinite(Date.parse(acceptedAt))) {
    rejectUndoLineageProjection(
      "invalid_value",
      "must be an ISO-8601 date-time",
      `${path}.acceptedAt`,
    );
  }
  return {
    ...(transaction as unknown as BoardTransaction),
    transactionId: stringAt(transaction, "transactionId", path),
    boardId: stringAt(transaction, "boardId", path),
    actor: {
      actorId: stringAt(actor, "actorId", `${path}.actor`),
      actorType,
    },
    source: source as BoardTransaction["source"],
    idempotencyKey: stringAt(transaction, "idempotencyKey", path),
    beforeBoardRevision: safeIntegerAt(transaction, "beforeBoardRevision", path),
    afterBoardRevision: safeIntegerAt(transaction, "afterBoardRevision", path),
    acceptedAt,
    boardSequence: safeIntegerAt(transaction, "boardSequence", path),
  };
}

interface AcceptedEvent {
  eventId: string;
  sequence: number;
  transaction: BoardTransaction;
  requestedIntent?: string;
  path: string;
}

function acceptedEventAt(value: unknown, index: number): AcceptedEvent | undefined {
  const path = `$[${index}]`;
  const event = recordAt(value, path);
  noExtraKeys(event, EVENT_KEYS, path);
  const eventId = stringAt(event, "eventId", path);
  const sequence = safeIntegerAt(event, "sequence", path);
  const eventType = stringAt(event, "eventType", path);
  if (eventType !== BOARD_TRANSACTION_ACCEPTED) return undefined;
  const payloadPath = `${path}.payload`;
  const payload = recordAt(event["payload"], payloadPath);
  noExtraKeys(payload, PAYLOAD_KEYS, payloadPath);
  if (!("transaction" in payload)) {
    rejectUndoLineageProjection(
      "missing_required_field",
      "field is required",
      `${payloadPath}.transaction`,
    );
  }
  const requestedIntent = optionalStringAt(payload, "requestedIntent", payloadPath);
  const transaction = transactionAt(payload["transaction"], `${payloadPath}.transaction`);
  return requestedIntent === undefined
    ? { eventId, sequence, transaction, path }
    : { eventId, sequence, transaction, requestedIntent, path };
}

type ReservedIntent =
  | { kind: "ordinary" }
  | { kind: "undo" | "redo"; originalTransactionId: string };

function parseReservedIntent(
  requestedIntent: string | undefined,
  path: string,
): ReservedIntent {
  if (requestedIntent === undefined) return { kind: "ordinary" };
  for (const kind of ["undo", "redo"] as const) {
    const prefix = `${kind}:`;
    if (!requestedIntent.startsWith(prefix)) continue;
    const originalTransactionId = requestedIntent.slice(prefix.length);
    if (originalTransactionId === "") {
      rejectUndoLineageProjection(
        "invalid_value",
        `${kind} intent target must be non-empty`,
        path,
      );
    }
    return { kind, originalTransactionId };
  }
  return { kind: "ordinary" };
}

function rejectIntentMismatch(event: AcceptedEvent, message: string): never {
  rejectUndoLineageProjection(
    "unsupported_value",
    message,
    `${event.path}.payload.requestedIntent`,
    { source: event.transaction.source },
  );
}

export async function projectUndoLineageFromOutbox(
  events: readonly OutboxEvent[] | unknown,
  options?: ProjectUndoLineageOptions,
): Promise<UndoLineageProjectionResult> {
  if (!Array.isArray(events)) {
    rejectUndoLineageProjection("invalid_type", "must be an array", "$");
  }
  const accepted: AcceptedEvent[] = [];
  const seenSequences = new Set<number>();
  const seenEventIds = new Set<string>();
  for (const [index, value] of events.entries()) {
    const event = acceptedEventAt(value, index);
    if (event === undefined) continue;
    if (seenEventIds.has(event.eventId)) {
      rejectUndoLineageProjection(
        "invalid_value",
        "outbox event id must be unique",
        `$[${index}].eventId`,
      );
    }
    if (seenSequences.has(event.sequence)) {
      rejectUndoLineageProjection(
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

  const store = options?.store ?? new InMemoryUndoLineageStore();
  const projectedEventIds: string[] = [];
  for (const event of accepted) {
    const { source, transactionId } = event.transaction;
    const intent = parseReservedIntent(
      event.requestedIntent,
      `${event.path}.payload.requestedIntent`,
    );
    if (source === "migration" || source === "system") continue;
    if (source === "redo") {
      if (intent.kind !== "redo") {
        rejectIntentMismatch(event, "redo transaction requires redo:<transactionId> intent");
      }
      await store.recordRedo({
        originalTransactionId: intent.originalTransactionId,
        redoTransactionId: transactionId,
      });
    } else if (source === "undo") {
      if (intent.kind !== "undo") {
        rejectIntentMismatch(event, "undo transaction requires undo:<transactionId> intent");
      }
      await store.recordUndo({
        originalTransactionId: intent.originalTransactionId,
        undoTransactionId: transactionId,
      });
    } else if (intent.kind === "undo") {
      rejectIntentMismatch(event, "undo intent requires an undo transaction source");
    } else if (intent.kind === "redo") {
      await store.recordRedo({
        originalTransactionId: intent.originalTransactionId,
        redoTransactionId: transactionId,
      });
    } else {
      await store.registerOriginal({ originalTransactionId: transactionId });
    }
    projectedEventIds.push(event.eventId);
  }
  return { store, projectedEventIds };
}
