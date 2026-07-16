import assert from "node:assert/strict";
import { test } from "node:test";

import type { Precondition } from "@societas/board-schema";

import {
  RebasePreviewRejected,
  buildRebasePreview,
  type BoardRevisionView,
  type RebasePreviewInput,
} from "../src/index.js";

interface BoardState {
  boardSequence: number;
  revisions?: Record<string, number>;
  revisionIds?: Record<string, string>;
  contentHashes?: Record<string, string>;
}

function key(entityType: Precondition["entityType"], entityId: string): string {
  return `${entityType}:${entityId}`;
}

function view(state: BoardState): BoardRevisionView {
  return {
    boardSequence: state.boardSequence,
    entityRevision: (entityType, entityId) => state.revisions?.[key(entityType, entityId)],
    entityRevisionId: (entityType, entityId) => state.revisionIds?.[key(entityType, entityId)],
    entityContentHash: (entityType, entityId) => state.contentHashes?.[key(entityType, entityId)],
  };
}

function input(overrides: Partial<RebasePreviewInput> = {}): RebasePreviewInput {
  return {
    candidateSetId: "cs-1",
    baseBoardSequence: 7,
    preconditions: [
      { entityType: "element", entityId: "el-1", expectedRevision: 3 },
    ],
    ...overrides,
  };
}

test("a candidate whose base matches and preconditions hold is clean", () => {
  const preview = buildRebasePreview(
    input(),
    view({ boardSequence: 7, revisions: { "element:el-1": 3 } }),
  );
  assert.equal(preview.verdict, "clean");
  assert.deepEqual(preview.drifts, []);
  assert.equal(preview.currentBoardSequence, 7);
});

test("a board that advanced past the base records base_sequence_drift", () => {
  const preview = buildRebasePreview(
    input(),
    view({ boardSequence: 9, revisions: { "element:el-1": 3 } }),
  );
  assert.equal(preview.verdict, "stale");
  const drift = preview.drifts.find((d) => d.kind === "base_sequence_drift");
  assert.ok(drift);
  assert.equal(drift.expected, 7);
  assert.equal(drift.current, 9);
});

test("an element revision that moved records revision_drift", () => {
  const preview = buildRebasePreview(
    input(),
    view({ boardSequence: 7, revisions: { "element:el-1": 5 } }),
  );
  const drift = preview.drifts.find((d) => d.kind === "revision_drift");
  assert.ok(drift);
  assert.equal(drift.expected, 3);
  assert.equal(drift.current, 5);
});

test("a deleted precondition target records entity_absent with null current", () => {
  const preview = buildRebasePreview(input(), view({ boardSequence: 7 }));
  const drift = preview.drifts.find((d) => d.kind === "entity_absent");
  assert.ok(drift);
  assert.equal(drift.current, null);
});

test("revision-id and content-hash pins drift independently", () => {
  const preview = buildRebasePreview(
    input({
      preconditions: [
        { entityType: "context", entityId: "ctx-1", expectedRevisionId: "rev-a" },
        { entityType: "artifact", entityId: "art-1", expectedContentHash: "hash-a" },
      ],
    }),
    view({
      boardSequence: 7,
      revisionIds: { "context:ctx-1": "rev-b" },
      contentHashes: { "artifact:art-1": "hash-b" },
    }),
  );
  assert.equal(preview.verdict, "stale");
  assert.ok(preview.drifts.some((d) => d.kind === "revision_id_drift" && d.current === "rev-b"));
  assert.ok(preview.drifts.some((d) => d.kind === "content_hash_drift" && d.current === "hash-b"));
});

test("drifts are ordered deterministically by entityId then kind", () => {
  const preview = buildRebasePreview(
    input({
      baseBoardSequence: 4,
      preconditions: [
        { entityType: "element", entityId: "el-b", expectedRevision: 1 },
        { entityType: "element", entityId: "el-a", expectedRevision: 1 },
      ],
    }),
    view({ boardSequence: 6, revisions: { "element:el-a": 2, "element:el-b": 2 } }),
  );
  const ids = preview.drifts.map((d) => d.entityId);
  assert.deepEqual(ids, ["cs-1", "el-a", "el-b"]);
});

test("a board sequence preceding the base is rejected as impossible", () => {
  try {
    buildRebasePreview(input({ baseBoardSequence: 7 }), view({ boardSequence: 5 }));
  } catch (error: unknown) {
    assert.ok(error instanceof RebasePreviewRejected);
    assert.equal(error.rejection.code, "invalid_value");
    assert.equal(error.rejection.path, "$.baseBoardSequence");
    return;
  }
  assert.fail("expected rejection");
});

test("a precondition with an unknown field is rejected", () => {
  try {
    buildRebasePreview(
      input({
        preconditions: [
          { entityType: "element", entityId: "el-1", expectedRevision: 3, sneaky: true } as unknown as Precondition,
        ],
      }),
      view({ boardSequence: 7 }),
    );
  } catch (error: unknown) {
    assert.ok(error instanceof RebasePreviewRejected);
    assert.equal(error.rejection.code, "forbidden_field");
    assert.equal(error.rejection.path, "$.preconditions[0].sneaky");
    return;
  }
  assert.fail("expected rejection");
});

test("numeric sequence fields are never coerced from strings", () => {
  try {
    buildRebasePreview(
      input({ baseBoardSequence: "7" as unknown as number }),
      view({ boardSequence: 7 }),
    );
  } catch (error: unknown) {
    assert.ok(error instanceof RebasePreviewRejected);
    assert.equal(error.rejection.code, "invalid_type");
    assert.equal(error.rejection.path, "$.baseBoardSequence");
    return;
  }
  assert.fail("expected rejection");
});
