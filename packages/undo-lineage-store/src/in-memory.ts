import type { ID } from "@societas/board-schema";

import { reject } from "./errors.js";
import type { UndoLineageRecord, UndoLineageStore } from "./types.js";
import {
  parseRecordRedoInput,
  parseRecordUndoInput,
  parseRegisterOriginalInput,
  parseTransactionId,
} from "./validators.js";

type TransactionRole =
  | { kind: "original"; originalTransactionId: ID }
  | { kind: "undo" | "redo"; originalTransactionId: ID };

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryUndoLineageStore implements UndoLineageStore {
  readonly #records = new Map<ID, UndoLineageRecord>();
  readonly #transactionRoles = new Map<ID, TransactionRole>();

  async registerOriginal(rawInput: unknown): Promise<UndoLineageRecord> {
    const input = parseRegisterOriginalInput(rawInput);
    const existing = this.#records.get(input.originalTransactionId);
    if (existing !== undefined) return clone(existing);

    const role = this.#transactionRoles.get(input.originalTransactionId);
    if (role !== undefined) {
      reject("lineage_conflict", "transaction is already used by another lineage role", {
        transactionId: input.originalTransactionId,
        existingRole: role.kind,
      });
    }

    const record: UndoLineageRecord = {
      originalTransactionId: input.originalTransactionId,
      state: "active",
    };
    this.#records.set(input.originalTransactionId, record);
    this.#transactionRoles.set(input.originalTransactionId, {
      kind: "original",
      originalTransactionId: input.originalTransactionId,
    });
    return clone(record);
  }

  async recordUndo(rawInput: unknown): Promise<UndoLineageRecord> {
    const input = parseRecordUndoInput(rawInput);
    const existing = this.#requireLineage(input.originalTransactionId);

    const role = this.#transactionRoles.get(input.undoTransactionId);
    if (role?.kind === "undo" && role.originalTransactionId === input.originalTransactionId) {
      return clone(existing);
    }
    this.#assertTransactionAvailable(
      input.undoTransactionId,
      input.originalTransactionId,
      "undo",
    );
    if (existing.state !== "active" && existing.state !== "redone") {
      reject("lineage_conflict", "undo requires an active or redone transaction", {
        originalTransactionId: input.originalTransactionId,
        currentState: existing.state,
      });
    }

    const updated: UndoLineageRecord = {
      originalTransactionId: existing.originalTransactionId,
      state: "undone",
      undoTransactionId: input.undoTransactionId,
    };
    this.#records.set(input.originalTransactionId, updated);
    this.#transactionRoles.set(input.undoTransactionId, {
      kind: "undo",
      originalTransactionId: input.originalTransactionId,
    });
    return clone(updated);
  }

  async recordRedo(rawInput: unknown): Promise<UndoLineageRecord> {
    const input = parseRecordRedoInput(rawInput);
    const existing = this.#requireLineage(input.originalTransactionId);

    const role = this.#transactionRoles.get(input.redoTransactionId);
    if (role?.kind === "redo" && role.originalTransactionId === input.originalTransactionId) {
      return clone(existing);
    }
    this.#assertTransactionAvailable(
      input.redoTransactionId,
      input.originalTransactionId,
      "redo",
    );
    if (existing.state !== "undone") {
      reject("lineage_conflict", "redo requires an undone original transaction", {
        originalTransactionId: input.originalTransactionId,
        currentState: existing.state,
      });
    }
    const undoTransactionId = existing.undoTransactionId;
    if (undoTransactionId === undefined) {
      reject("lineage_conflict", "undone lineage is missing its undo transaction", {
        originalTransactionId: input.originalTransactionId,
      });
    }

    const updated: UndoLineageRecord = {
      originalTransactionId: existing.originalTransactionId,
      state: "redone",
      undoTransactionId,
      redoTransactionId: input.redoTransactionId,
    };
    this.#records.set(input.originalTransactionId, updated);
    this.#transactionRoles.set(input.redoTransactionId, {
      kind: "redo",
      originalTransactionId: input.originalTransactionId,
    });
    return clone(updated);
  }

  async getLineage(originalTransactionId: ID): Promise<UndoLineageRecord | undefined> {
    const transactionId = parseTransactionId(originalTransactionId);
    const record = this.#records.get(transactionId);
    return record === undefined ? undefined : clone(record);
  }

  async isUndone(originalTransactionId: ID): Promise<boolean> {
    const transactionId = parseTransactionId(originalTransactionId);
    return this.#records.get(transactionId)?.state === "undone";
  }

  #requireLineage(originalTransactionId: ID): UndoLineageRecord {
    const record = this.#records.get(originalTransactionId);
    if (record === undefined) {
      reject("lineage_target_unknown", "original transaction is not registered", {
        path: "$.originalTransactionId",
        originalTransactionId,
      });
    }
    return record;
  }

  #assertTransactionAvailable(
    transactionId: ID,
    originalTransactionId: ID,
    kind: "undo" | "redo",
  ): void {
    if (transactionId === originalTransactionId) {
      reject("lineage_conflict", "a compensation transaction cannot be its own target", {
        transactionId,
      });
    }
    const role = this.#transactionRoles.get(transactionId);
    if (role !== undefined) {
      reject("lineage_conflict", "transaction is already used by another lineage role", {
        transactionId,
        requestedRole: kind,
        existingRole: role.kind,
        existingOriginalTransactionId: role.originalTransactionId,
      });
    }
  }
}
