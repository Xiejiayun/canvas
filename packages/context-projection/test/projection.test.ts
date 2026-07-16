import assert from "node:assert/strict";
import { test } from "node:test";

import type { SelectionProjection } from "@societas/agent-contracts";
import type {
  BoardDocument,
  BoardElement,
  FrameElement,
  ImageElement,
  ShapeElement,
} from "@societas/board-schema";

import {
  ProjectionRejected,
  buildContextProjection,
  type BuildProjectionInput,
  type CapabilityAllowlist,
} from "../src/index.js";

function transform() {
  return { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 };
}

function base(id: string, parentId?: string) {
  return {
    id,
    schemaVersion: 1,
    elementRevision: 1,
    ...(parentId === undefined ? {} : { parentId }),
    transform: transform(),
    opacity: 1,
    visible: true,
    locked: false,
    createdBy: "u-1",
    updatedBy: "u-1",
  };
}

function shape(id: string, parentId?: string): ShapeElement {
  return { ...base(id, parentId), type: "shape", shape: "rectangle", width: 10, height: 10 };
}

function frame(id: string, parentId?: string): FrameElement {
  return { ...base(id, parentId), type: "frame", width: 100, height: 100, clipContent: true };
}

function image(id: string, parentId: string): ImageElement {
  return {
    ...base(id, parentId),
    type: "image",
    artifactId: "art-1",
    artifactRevisionId: "art-rev-1",
    width: 20,
    height: 20,
  };
}

// frame-1 [root]
//   shape-1  (selected)
//   image-1  (child of frame, media)
// shape-far  [root]  (unrelated, must never appear)
function board(): BoardDocument {
  const elements: Record<string, BoardElement> = {
    "frame-1": frame("frame-1"),
    "shape-1": shape("shape-1", "frame-1"),
    "image-1": image("image-1", "frame-1"),
    "shape-far": shape("shape-far"),
  };
  return {
    id: "board-1",
    projectId: "proj-1",
    schemaVersion: 1,
    boardRevision: 7,
    contextRevisionId: "ctx-1",
    designSystemRevisionId: "ds-1",
    elements,
    orderByParent: {
      root: ["frame-1", "shape-far"],
      "frame-1": ["shape-1", "image-1"],
    },
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
  };
}

function selection(overrides: Partial<SelectionProjection> = {}): SelectionProjection {
  return {
    selectedElementIds: ["shape-1"],
    pinnedContextRevisionId: "ctx-1",
    pinnedDesignSystemRevisionId: "ds-1",
    allowedOperationTypes: ["updateElementFields", "deleteElements"],
    ...overrides,
  };
}

const CAPABILITY: CapabilityAllowlist = {
  allowedOperationTypes: ["updateElementFields", "createElement"],
};

function signer(): BuildProjectionInput["signMedia"] {
  return ({ artifactId, artifactRevisionId }) =>
    `signed:${artifactId}:${artifactRevisionId}`;
}

function input(overrides: Partial<BuildProjectionInput> = {}): BuildProjectionInput {
  return {
    board: board(),
    selection: selection(),
    capability: CAPABILITY,
    signMedia: signer(),
    ...overrides,
  };
}

test("projects the selection with its ancestor frame, not unrelated subtrees", () => {
  const projection = buildContextProjection(input());
  const ids = projection.elements.map((element) => element.id);
  assert.deepEqual(ids, ["frame-1", "shape-1"]);
  assert.equal(projection.baseBoardRevision, 7);
  const selected = projection.elements.find((element) => element.id === "shape-1");
  assert.equal(selected?.selected, true);
  const ancestor = projection.elements.find((element) => element.id === "frame-1");
  assert.equal(ancestor?.selected, false);
});

test("a selected container pulls in its direct children including media", () => {
  const projection = buildContextProjection(input({ selection: selection({ selectedElementIds: ["frame-1"] }) }));
  const ids = projection.elements.map((element) => element.id);
  assert.deepEqual(ids, ["frame-1", "image-1", "shape-1"]);
  assert.deepEqual(projection.visibleFrames, [{ id: "frame-1", childCount: 2 }]);
});

test("media is emitted as a signed reference, never inline blob", () => {
  const projection = buildContextProjection(input({ selection: selection({ selectedElementIds: ["frame-1"] }) }));
  assert.deepEqual(projection.mediaRefs, [
    { artifactId: "art-1", artifactRevisionId: "art-rev-1", ref: "signed:art-1:art-rev-1" },
  ]);
  const serialized = JSON.stringify(projection);
  assert.equal(serialized.includes("width"), false);
});

test("operation allowlist is the intersection of selection and capability", () => {
  const projection = buildContextProjection(input());
  assert.deepEqual(projection.allowedOperationTypes, ["updateElementFields"]);
});

test("an empty operation intersection is rejected", () => {
  try {
    buildContextProjection(
      input({ selection: selection({ allowedOperationTypes: ["deleteElements"] }) }),
    );
  } catch (error: unknown) {
    assert.ok(error instanceof ProjectionRejected);
    assert.equal(error.rejection.code, "empty_operation_allowlist");
    return;
  }
  assert.fail("expected rejection");
});

test("a selected element absent from the board is rejected", () => {
  try {
    buildContextProjection(input({ selection: selection({ selectedElementIds: ["ghost"] }) }));
  } catch (error: unknown) {
    assert.ok(error instanceof ProjectionRejected);
    assert.equal(error.rejection.code, "unknown_selected_element");
    return;
  }
  assert.fail("expected rejection");
});

test("a stale context pin is rejected before any projection is built", () => {
  try {
    buildContextProjection(input({ selection: selection({ pinnedContextRevisionId: "ctx-old" }) }));
  } catch (error: unknown) {
    assert.ok(error instanceof ProjectionRejected);
    assert.equal(error.rejection.code, "stale_context_pin");
    return;
  }
  assert.fail("expected rejection");
});

test("a stale design-system pin is rejected", () => {
  try {
    buildContextProjection(input({ selection: selection({ pinnedDesignSystemRevisionId: "ds-old" }) }));
  } catch (error: unknown) {
    assert.ok(error instanceof ProjectionRejected);
    assert.equal(error.rejection.code, "stale_design_system_pin");
    return;
  }
  assert.fail("expected rejection");
});

test("an omitted design-system pin skips the design-system check", () => {
  const sel = selection();
  delete (sel as { pinnedDesignSystemRevisionId?: string }).pinnedDesignSystemRevisionId;
  const projection = buildContextProjection(input({ selection: sel }));
  assert.equal(projection.pinnedDesignSystemRevisionId, undefined);
});
