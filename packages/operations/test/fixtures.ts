import type {
  BoardDocument,
  BoardOperation,
  BoardTransaction,
  CreateElementOperation,
  NewElementInput,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";
import type { ReduceContext } from "../src/index.js";

export function emptyBoard(): BoardDocument {
  return {
    id: "board-1",
    projectId: "proj-1",
    schemaVersion: 1,
    boardRevision: 0,
    contextRevisionId: "ctx-1",
    elements: {},
    orderByParent: { [ROOT_PARENT]: [] },
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
  };
}

// Server-derived acceptance context for tests. actorId is assigned by the server,
// never by client input, so create input never carries createdBy/updatedBy.
export function ctx(
  acceptedBoardSequence: number,
  actorId = "user-1",
): ReduceContext {
  return {
    actorId,
    acceptedBoardSequence,
    acceptedAt: "2026-07-16T00:00:00.000Z",
  };
}

export function shapeInput(id: string, parentId?: string): NewElementInput {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    ...(parentId !== undefined ? { parentId } : {}),
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 100,
  };
}

export function frameInput(id: string, parentId?: string): NewElementInput {
  return {
    id,
    type: "frame",
    schemaVersion: 1,
    ...(parentId !== undefined ? { parentId } : {}),
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    width: 400,
    height: 400,
    clipContent: true,
  };
}

let opCounter = 0;
export function createOp(
  element: NewElementInput,
  parentId?: string,
  index?: number,
): CreateElementOperation {
  opCounter += 1;
  return {
    operationId: `op-${opCounter}`,
    schemaVersion: 1,
    type: "createElement",
    element,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(index !== undefined ? { index } : {}),
  };
}

let seq = 0;
export function tx(
  operations: BoardOperation[],
  preconditions: BoardTransaction["preconditions"] = [],
): BoardTransaction {
  seq += 1;
  return {
    transactionId: `tx-${seq}`,
    boardId: "board-1",
    actor: { actorId: "user-1", actorType: "human" },
    source: "human",
    idempotencyKey: `key-${seq}`,
    preconditions,
    operations,
    beforeBoardRevision: seq - 1,
    afterBoardRevision: seq,
    createdArtifactRevisionIds: [],
    acceptedAt: "2026-07-16T00:00:00.000Z",
    boardSequence: seq,
  };
}

export function resetSeq(): void {
  seq = 0;
}
