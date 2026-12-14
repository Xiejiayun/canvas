import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BoardDocument, BoardOperation, BoardTransaction } from "@societas/board-schema";
import { CanvasApiError, type CanvasBoardHistoryMutation, type CanvasJsonObject } from "@societas/canvas-sdk";
import { canonicalNativeExportJson } from "@societas/editable-artifact-contracts";
import { canvasOrganizationInput, canvasOrganizationOperations, canvasOrganizationStateRejection } from "@societas/editable-artifact-contracts/canvas-organization";
import { assertInverseEligible, CommandRejected, reduce } from "@societas/operations";
import { digest } from "./documents.js";
import { actorId, conflict, projectId } from "./mutations.js";

export function wire<Value extends object>(value: Value): Value & CanvasJsonObject {
  return value as Value & CanvasJsonObject;
}

export function transaction<Value>(db: DatabaseSync, execute: () => Value): Value {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = execute();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    if (error instanceof CommandRejected) throw new CanvasApiError(409, error.rejection.code, error.rejection.message);
    throw error;
  }
}

function summary(row: Record<string, unknown>) {
  const board = JSON.parse(String(row.board)) as BoardDocument;
  return { canvasId: board.id, projectId, title: String(row.title), intent: String(row.intent), createdAt: board.createdAt,
    updatedAt: board.updatedAt, prototypeCount: Object.values(board.elements).filter(item => "artifactId" in item).length };
}

interface HistoryRow { original: string; before_board: string; action: "undo" | "redo"; event: string }
function inverse(row: HistoryRow, board: BoardDocument) {
  return assertInverseEligible(JSON.parse(row.before_board), JSON.parse(row.event), board);
}

function historyEntry(row: HistoryRow, board: BoardDocument) {
  const event = JSON.parse(row.event) as BoardTransaction;
  let unavailableReason: string | undefined;
  try { inverse(row, board); }
  catch (error) {
    if (!(error instanceof CommandRejected)) throw error;
    unavailableReason = error.rejection.message;
  }
  return {
    originalTransactionId: row.original, expectedTransactionId: event.transactionId, nextAction: row.action,
    acceptedAt: event.acceptedAt, lastActionSequence: event.boardSequence, operationTypes: event.operations.map(operation => operation.type),
    available: !unavailableReason, ...(unavailableReason ? { unavailableReason } : {}),
  };
}

export class LocalBoards {
  constructor(protected readonly db: DatabaseSync) {}

  protected board(boardId: string): BoardDocument {
    const row = this.db.prepare("SELECT board FROM canvases WHERE id=? AND deleted=0").get(boardId);
    if (!row) throw new CanvasApiError(404, "workspace_not_found", "Canvas not found in this local workspace.");
    return JSON.parse(String(row.board));
  }

  async listCanvases() {
    const rows = this.db.prepare("SELECT * FROM canvases WHERE deleted=0 ORDER BY updated DESC, id").all();
    return wire({ canvases: rows.map(summary) });
  }

  async getCanvas(_project: string, boardId: string) {
    return wire({ schemaVersion: 1, projectId, boardId, board: this.board(boardId) });
  }

  async createCanvas(_project: string, { canvasId, title, intent }: { canvasId: string; title: string; intent: string }) {
    return transaction(this.db, () => {
      const existing = this.db.prepare("SELECT * FROM canvases WHERE id=?").get(canvasId);
      if (existing) {
        if (existing.deleted || existing.title !== title || existing.intent !== intent) conflict("canvas_already_exists", "Canvas ID already used.");
        return wire({ canvas: summary(existing), replayed: true });
      }
      const now = new Date().toISOString();
      const board: BoardDocument = {
        id: canvasId, projectId, schemaVersion: 1, boardRevision: 0, contextRevisionId: randomUUID(),
        elements: {}, orderByParent: { root: [] }, createdAt: now, updatedAt: now,
      };
      const row = { title, intent, board: JSON.stringify(board) };
      this.db.prepare("INSERT INTO canvases (id, title, intent, board, updated) VALUES (?, ?, ?, ?, ?)").run(canvasId, title, intent, row.board, now);
      return wire({ canvas: summary(row), replayed: false });
    });
  }

  async deleteCanvas(_project: string, canvasId: string) {
    if (!this.db.prepare("UPDATE canvases SET deleted=1 WHERE id=? AND deleted=0").run(canvasId).changes) throw new CanvasApiError(404, "workspace_not_found", "Canvas not found.");
    return wire({ deleted: true, canvasId });
  }

  protected replay<Value>(boardId: string, key: string, request: unknown): Value | undefined {
    const row = this.db.prepare("SELECT hash, response FROM receipts WHERE board_id=? AND key=?").get(boardId, key);
    if (!row) return undefined;
    if (row.hash !== digest(canonicalNativeExportJson(request))) conflict("idempotency_conflict", "This idempotency key was already used for a different request.");
    return { ...JSON.parse(String(row.response)), replayed: true };
  }

  protected write<Value>(boardId: string, key: string, request: unknown, execute: (board: BoardDocument) => Value): Value {
    return transaction(this.db, () => {
      const board = this.board(boardId);
      const replayed = this.replay<Value>(boardId, key, request);
      if (replayed) return replayed;
      const value = execute(board);
      this.db.prepare("INSERT INTO receipts (board_id, key, hash, response) VALUES (?, ?, ?, ?)").run(boardId, key, digest(canonicalNativeExportJson(request)), JSON.stringify(value));
      return value;
    });
  }

  protected apply(board: BoardDocument, key: string, operations: BoardOperation[], created: string[] = [], lineage?: HistoryRow) {
    const now = new Date().toISOString(), sequence = board.boardRevision + 1;
    const updated = reduce(board, operations, { actorId, acceptedBoardSequence: sequence, acceptedAt: now, allowElementRestore: !!lineage }).board;
    const event: BoardTransaction = {
      transactionId: randomUUID(), boardId: board.id, actor: { actorId, actorType: "agent" }, source: lineage?.action ?? "agent-apply",
      idempotencyKey: key, preconditions: [], operations, beforeBoardRevision: board.boardRevision, afterBoardRevision: sequence,
      createdArtifactRevisionIds: created, acceptedAt: now, boardSequence: sequence,
    };
    this.db.prepare("UPDATE canvases SET board=?, updated=? WHERE id=?").run(JSON.stringify(updated), now, board.id);
    this.db.prepare(`INSERT INTO history (board_id, original, sequence, action, before_board, event) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(board_id, original) DO UPDATE SET sequence=excluded.sequence, action=excluded.action, before_board=excluded.before_board, event=excluded.event`)
      .run(board.id, lineage?.original ?? event.transactionId, sequence, lineage?.action === "undo" ? "redo" : "undo", JSON.stringify(board), JSON.stringify(event));
    return { board: updated, event };
  }

  async organizeCanvas(_project: string, boardId: string, change: CanvasJsonObject) {
    const input = canvasOrganizationInput(change);
    if (!input) throw new CanvasApiError(400, "invalid_canvas_organization", "Invalid layout action, timestamp or frame data.");
    const key = `layout:${input.idempotencyKey}`;
    return this.write(boardId, key, change, board => {
      if (board.boardRevision !== input.expectedBoardRevision) conflict("board_changed", "Reload the canvas before arranging elements.");
      const planned = canvasOrganizationOperations(digest(`${boardId}\0${key}`).slice(7, 31), input);
      const rejection = canvasOrganizationStateRejection(board, input, planned.frameId);
      if (rejection) throw new CanvasApiError(rejection.statusCode, rejection.code, rejection.message);
      const applied = this.apply(board, key, planned.operations);
      return wire({ board: applied.board, boardId, organization: { action: input.action, frameId: planned.frameId, boardRevision: applied.board.boardRevision } });
    });
  }

  async listBoardHistory(_project: string, boardId: string, beforeSequence?: number) {
    const board = this.board(boardId);
    const rows = this.db.prepare("SELECT * FROM history WHERE board_id=? AND sequence<? ORDER BY sequence DESC LIMIT 51").all(boardId, beforeSequence ?? Number.MAX_SAFE_INTEGER) as unknown as HistoryRow[];
    const entries = rows.slice(0, 50).map(row => historyEntry(row, board));
    const next = (action: string) => {
      const row = this.db.prepare("SELECT * FROM history WHERE board_id=? AND action=? ORDER BY sequence DESC LIMIT 1").get(boardId, action) as unknown as HistoryRow | undefined;
      return row ? historyEntry(row, board) : null;
    };
    return wire({ boardId, boardRevision: board.boardRevision, entries, nextBeforeSequence: rows.length > 50 ? entries.at(-1)!.lastActionSequence : null, nextUndo: next("undo"), nextRedo: next("redo") });
  }

  async mutateBoardHistory(_project: string, boardId: string, action: "undo" | "redo", input: CanvasBoardHistoryMutation) {
    const key = `history:${input.mutationId}`;
    return this.write(boardId, key, { action, ...input }, board => {
      const row = this.db.prepare("SELECT * FROM history WHERE board_id=? AND original=?").get(boardId, input.originalTransactionId) as unknown as HistoryRow | undefined;
      if (!row || row.action !== action || JSON.parse(row.event).transactionId !== input.expectedTransactionId) conflict("history_changed", "History changed. Read the current undo and redo entries.");
      const { event } = this.apply(board, key, inverse(row, board), [], row);
      return wire({ boardId, action, originalTransactionId: input.originalTransactionId, transaction: event, replayed: false });
    });
  }
}
