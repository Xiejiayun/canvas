import {
  ROOT_PARENT,
  type BoardDocument,
  type BoardTransaction,
  type Precondition,
} from "@societas/board-schema";
import {
  cloneBoardDocument,
  reduceMany,
  validateInvariants,
  type ReduceBatchEntry,
} from "@societas/operations";

import { rejectBoardReadModel } from "./errors.js";
import type {
  BoardReadModel,
  BuildBoardReadModelOptions,
  EntityReadState,
} from "./types.js";

type RecordValue = Record<string, unknown>;

const EPOCH = "1970-01-01T00:00:00.000Z";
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
const OPTIONS_KEYS = new Set(["baseDocument", "entityStates"]);
const ENTITY_STATE_KEYS = new Set([
  "entityType",
  "entityId",
  "revisionId",
  "contentHash",
]);
const ENTITY_STATE_TYPES = new Set(["artifact", "context", "designSystem"]);
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function recordAt(value: unknown, path: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    rejectBoardReadModel("invalid_type", "must be an object", path);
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
      rejectBoardReadModel(
        "forbidden_field",
        "field is not part of the read-model contract",
        `${path}.${key}`,
      );
    }
  }
}

function stringAt(value: RecordValue, key: string, path: string): string {
  const fieldPath = `${path}.${key}`;
  if (!(key in value)) {
    rejectBoardReadModel("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "string") {
    rejectBoardReadModel("invalid_type", "must be a string", fieldPath);
  }
  if (field === "") {
    rejectBoardReadModel("invalid_value", "must be non-empty", fieldPath);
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
    rejectBoardReadModel(
      "invalid_type",
      "must be a string when present",
      `${path}.${key}`,
    );
  }
  if (field === "") {
    rejectBoardReadModel(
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
    rejectBoardReadModel("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (typeof field !== "number") {
    rejectBoardReadModel("invalid_type", "must be a number", fieldPath);
  }
  if (!Number.isSafeInteger(field) || field < 0) {
    rejectBoardReadModel(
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
    rejectBoardReadModel("missing_required_field", "field is required", fieldPath);
  }
  const field = value[key];
  if (!Array.isArray(field)) {
    rejectBoardReadModel("invalid_type", "must be an array", fieldPath);
  }
  return field;
}

function transactionAt(value: unknown, index: number): BoardTransaction {
  const path = `$[${index}]`;
  const transaction = recordAt(value, path);
  noExtraKeys(transaction, TRANSACTION_KEYS, path);
  const actor = recordAt(transaction["actor"], `${path}.actor`);
  noExtraKeys(actor, ACTOR_KEYS, `${path}.actor`);
  const actorType = stringAt(actor, "actorType", `${path}.actor`);
  if (actorType !== "human" && actorType !== "agent") {
    rejectBoardReadModel(
      "unsupported_value",
      "must be human or agent",
      `${path}.actor.actorType`,
    );
  }
  const source = stringAt(transaction, "source", path);
  if (!TRANSACTION_SOURCES.has(source)) {
    rejectBoardReadModel(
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
    rejectBoardReadModel(
      "invalid_type",
      "must be an array when present",
      `${path}.inverseOperations`,
    );
  }
  const acceptedAt = stringAt(transaction, "acceptedAt", path);
  if (!ISO_DATE_TIME.test(acceptedAt) || !Number.isFinite(Date.parse(acceptedAt))) {
    rejectBoardReadModel(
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
    beforeBoardRevision: safeIntegerAt(
      transaction,
      "beforeBoardRevision",
      path,
    ),
    afterBoardRevision: safeIntegerAt(transaction, "afterBoardRevision", path),
    acceptedAt,
    boardSequence: safeIntegerAt(transaction, "boardSequence", path),
  };
}

function entityStateAt(value: unknown, index: number): EntityReadState {
  const path = `$.options.entityStates[${index}]`;
  const state = recordAt(value, path);
  noExtraKeys(state, ENTITY_STATE_KEYS, path);
  const entityType = stringAt(state, "entityType", path);
  if (!ENTITY_STATE_TYPES.has(entityType)) {
    rejectBoardReadModel(
      "unsupported_value",
      "must be artifact, context, or designSystem",
      `${path}.entityType`,
    );
  }
  const revisionId = optionalStringAt(state, "revisionId", path);
  const contentHash = optionalStringAt(state, "contentHash", path);
  if (revisionId === undefined && contentHash === undefined) {
    rejectBoardReadModel(
      "missing_required_field",
      "revisionId or contentHash is required",
      path,
    );
  }
  const parsed: EntityReadState = {
    entityType: entityType as EntityReadState["entityType"],
    entityId: stringAt(state, "entityId", path),
  };
  if (revisionId !== undefined) parsed.revisionId = revisionId;
  if (contentHash !== undefined) parsed.contentHash = contentHash;
  return parsed;
}

function parseOptions(
  options: BuildBoardReadModelOptions | undefined,
): {
  baseDocument: BoardDocument | undefined;
  entityStates: EntityReadState[];
} {
  if (options === undefined) return { baseDocument: undefined, entityStates: [] };
  const value = recordAt(options, "$.options");
  noExtraKeys(value, OPTIONS_KEYS, "$.options");
  const baseDocument = value["baseDocument"];
  if (
    baseDocument !== undefined &&
    (typeof baseDocument !== "object" ||
      baseDocument === null ||
      Array.isArray(baseDocument))
  ) {
    rejectBoardReadModel(
      "invalid_type",
      "must be a BoardDocument when present",
      "$.options.baseDocument",
    );
  }
  const rawStates = value["entityStates"] ?? [];
  if (!Array.isArray(rawStates)) {
    rejectBoardReadModel(
      "invalid_type",
      "must be an array when present",
      "$.options.entityStates",
    );
  }
  const entityStates = rawStates.map(entityStateAt);
  const seen = new Set<string>();
  for (const [index, state] of entityStates.entries()) {
    const key = `${state.entityType}:${state.entityId}`;
    if (seen.has(key)) {
      rejectBoardReadModel(
        "invalid_value",
        "entity state must be unique",
        `$.options.entityStates[${index}]`,
      );
    }
    seen.add(key);
  }
  return {
    baseDocument:
      baseDocument === undefined
        ? undefined
        : cloneBoardDocument(baseDocument as BoardDocument),
    entityStates,
  };
}

function emptyDocument(boardId: string): BoardDocument {
  return {
    id: boardId,
    projectId: "project:unknown",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "context:unset",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: EPOCH,
    updatedAt: EPOCH,
  };
}

function compareTransactions(
  left: BoardTransaction,
  right: BoardTransaction,
): number {
  if (left.afterBoardRevision !== right.afterBoardRevision) {
    return left.afterBoardRevision - right.afterBoardRevision;
  }
  return left.transactionId < right.transactionId
    ? -1
    : left.transactionId > right.transactionId
      ? 1
      : 0;
}

function stateKey(
  entityType: Precondition["entityType"],
  entityId: string,
): string {
  return `${entityType}:${entityId}`;
}

export function buildBoardReadModel(
  transactions: readonly BoardTransaction[],
  options?: BuildBoardReadModelOptions,
): BoardReadModel {
  if (!Array.isArray(transactions)) {
    rejectBoardReadModel("invalid_type", "must be an array", "$");
  }
  const parsedTransactions = transactions.map(transactionAt).sort(compareTransactions);
  const parsedOptions = parseOptions(options);
  const uniqueTransactions: Array<{ transaction: BoardTransaction; sortedIndex: number }> = [];
  const seenTransactionIds = new Set<string>();
  for (let i = 0; i < parsedTransactions.length; i++) {
    const transaction = parsedTransactions[i]!;
    if (seenTransactionIds.has(transaction.transactionId)) continue;
    seenTransactionIds.add(transaction.transactionId);
    uniqueTransactions.push({ transaction, sortedIndex: i });
  }

  const fallbackBoardId = uniqueTransactions[0]?.transaction.boardId ?? "board-read-model:empty";
  const baseDocument = parsedOptions.baseDocument ?? emptyDocument(fallbackBoardId);
  validateInvariants(baseDocument);
  let currentRevision = baseDocument.boardRevision;
  const batchEntries: ReduceBatchEntry[] = new Array(uniqueTransactions.length);

  for (let index = 0; index < uniqueTransactions.length; index++) {
    const { transaction, sortedIndex } = uniqueTransactions[index]!;
    const path = `$[${sortedIndex}]`;
    if (transaction.boardId !== baseDocument.id) {
      rejectBoardReadModel(
        "invalid_value",
        "transaction boardId must match the read-model board",
        `${path}.boardId`,
        { expectedBoardId: baseDocument.id, actualBoardId: transaction.boardId },
      );
    }
    if (
      transaction.afterBoardRevision <= currentRevision ||
      transaction.beforeBoardRevision < currentRevision
    ) {
      rejectBoardReadModel(
        "sequence_regression",
        "transaction revision regresses the read-model cursor",
        `${path}.afterBoardRevision`,
        {
          currentRevision,
          beforeBoardRevision: transaction.beforeBoardRevision,
          afterBoardRevision: transaction.afterBoardRevision,
        },
      );
    }
    const expectedAfter = currentRevision + 1;
    if (
      transaction.beforeBoardRevision !== currentRevision ||
      transaction.afterBoardRevision !== expectedAfter
    ) {
      rejectBoardReadModel(
        "sequence_gap",
        "transaction revisions must continue contiguously",
        `${path}.afterBoardRevision`,
        {
          currentRevision,
          expectedBeforeBoardRevision: currentRevision,
          actualBeforeBoardRevision: transaction.beforeBoardRevision,
          expectedAfterBoardRevision: expectedAfter,
          actualAfterBoardRevision: transaction.afterBoardRevision,
          orderedIndex: index,
        },
      );
    }
    if (transaction.boardSequence !== transaction.afterBoardRevision) {
      rejectBoardReadModel(
        "invalid_value",
        "boardSequence must equal afterBoardRevision",
        `${path}.boardSequence`,
      );
    }
    batchEntries[index] = {
      operations: transaction.operations,
      ctx: {
        allowElementRestore: transaction.source === "undo" || transaction.source === "redo",
        actorId: transaction.actor.actorId,
        acceptedBoardSequence: transaction.boardSequence,
        acceptedAt: transaction.acceptedAt,
      },
    };
    currentRevision = transaction.afterBoardRevision;
  }

  // `baseDocument` is already freshly created or cloned in `parseOptions` and validated above.
  const workingDocument = batchEntries.length === 0
    ? baseDocument
    : reduceMany(baseDocument, batchEntries, { baseValidated: true, cloneBase: false });

  // Snapshot element revisions & board metadata into an isolated internal index so
  // caller mutations to `model.document` cannot affect `elementRevision`/`entityRevision`
  // without paying for a second full-document deep clone.
  const boardId = workingDocument.id;
  const boardRevision = workingDocument.boardRevision;
  const elementRevisions = new Map<string, number>();
  for (const id in workingDocument.elements) {
    if (Object.hasOwn(workingDocument.elements, id)) {
      elementRevisions.set(id, workingDocument.elements[id]!.elementRevision);
    }
  }
  const states = new Map<string, EntityReadState>();
  for (let i = 0; i < parsedOptions.entityStates.length; i++) {
    const state = parsedOptions.entityStates[i]!;
    states.set(stateKey(state.entityType, state.entityId), { ...state });
  }
  const elementRevision = (id: string): number | undefined =>
    elementRevisions.get(id);
  const entityRevision = (
    entityType: Precondition["entityType"],
    entityId: string,
  ): number | undefined => {
    if (entityType === "element") return elementRevisions.get(entityId);
    if (entityType === "board" && entityId === boardId) {
      return boardRevision;
    }
    return undefined;
  };

  return {
    boardSequence: boardRevision,
    boardRevision,
    document: workingDocument,
    elementRevision,
    entityRevision,
    entityRevisionId: (entityType, entityId) =>
      states.get(stateKey(entityType, entityId))?.revisionId,
    entityContentHash: (entityType, entityId) =>
      states.get(stateKey(entityType, entityId))?.contentHash,
  };
}
