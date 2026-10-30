import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChangeSetValidationError,
  computePayloadHash,
  validateChangeSetDelta,
  validateCreateDraftChangeSetInput,
  validateApplySealedChangeSetInput,
} from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;
const access = {
  actorId: "actor-1",
  projectId: "project-1",
  capabilities: ["read", "write", "retain", "gc"],
  changeSetCapabilities: ["draft:create", "draft:read", "draft:edit", "draft:seal", "changeset:apply"],
};

function delta() {
  return {
    schemaVersion: 1 as const,
    readSet: [], writeSet: [], selectedEntities: [], requirementRefs: [], artifactRevisions: [],
    sourceBlobs: [], fileOperations: [], declaredWrites: [], actualWrites: [], allowedSideEffects: [], evidenceGates: [],
    approvalRefs: [], evidenceReceiptRefs: [], risk: "low" as const, knownLimitations: [],
    explanation: "test candidate", recoveryPath: "revert the candidate",
  };
}

test("create rejects forged server-owned fields", () => {
  assert.throws(
    () => validateCreateDraftChangeSetInput({ access, draftChangeSetId: "draft-1", branchId: "branch-1", intentRevisionId: "intent-1", status: "applied" }),
    ChangeSetValidationError,
  );
});

test("create requires the trusted capability", () => {
  assert.throws(
    () => validateCreateDraftChangeSetInput({ access: { ...access, changeSetCapabilities: [] }, draftChangeSetId: "draft-1", branchId: "branch-1", intentRevisionId: "intent-1" }),
    /requires draft:create/,
  );
});

test("trusted capability arrays are closed and Apply requires blob read plus retain", () => {
  assert.throws(
    () => validateCreateDraftChangeSetInput({ access: { ...access, capabilities: ["read", "root"] }, draftChangeSetId: "draft-1", branchId: "branch-1", intentRevisionId: "intent-1" }),
    /unsupported/,
  );
  const apply = {
    access: { ...access, capabilities: ["write"] },
    idempotencyKey: "idem-1", requestHash: hash, draftChangeSetId: "draft-1", candidateRevisionId: "revision-1",
    nextHead: { headId: "head-2", specRevisionId: "spec-2", codeRevisionId: "code-1", designSystemRevisionId: "design-1", requirementSetRevisionId: "requirements-1" },
    outboxEventId: "event-1",
  };
  assert.throws(() => validateApplySealedChangeSetInput(apply), /requires read/);
  assert.throws(() => validateApplySealedChangeSetInput({ ...apply, access: { ...access, capabilities: ["read"] } }), /requires retain/);
});

test("delta is closed and source blobs use canonical source scope", () => {
  const value = { ...delta(), sourceBlobs: [{ hash, scope: { class: "source", ownerKind: "candidate_revision", ownerRevisionId: "revision-1" }, mediaType: "text/plain", sizeBytes: 1 }] };
  assert.doesNotThrow(() => validateChangeSetDelta(value));
  assert.throws(() => validateChangeSetDelta({ ...value, unknown: true }), /not allowed/);
  const missing = { ...value };
  Reflect.deleteProperty(missing, "readSet");
  assert.throws(() => validateChangeSetDelta(missing), /readSet/);
});

test("payload hashing is stable across object key order", () => {
  const original = {
    ...delta(),
    sourceBlobs: [{ hash, scope: { class: "source" as const, ownerKind: "candidate_revision" as const, ownerRevisionId: "revision-1" }, mediaType: "text/plain", sizeBytes: 1 }],
    placementTransaction: { transactionId: "tx-1", boardId: "board-1", operationsHash: hash, payload: { z: 1, a: true } },
  };
  const reordered = JSON.parse(JSON.stringify(original)) as typeof original;
  reordered.placementTransaction = {
    payload: original.placementTransaction.payload,
    operationsHash: original.placementTransaction.operationsHash,
    boardId: original.placementTransaction.boardId,
    transactionId: original.placementTransaction.transactionId,
  };
  assert.equal(computePayloadHash(original), computePayloadHash(reordered));
});
