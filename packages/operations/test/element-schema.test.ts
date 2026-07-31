import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateNewElement,
  validateTransform,
  CommandRejected,
} from "../src/index.js";

function expectInvalidValue(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "invalid_field_value");
    return true;
  });
}

function shape(id: string): Record<string, unknown> {
  return {
    id,
    type: "shape",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    shape: "rectangle",
    width: 100,
    height: 100,
  };
}

test("create: rejects shape missing required fields (shape/width/height)", () => {
  const bad = shape("a");
  delete bad["shape"];
  delete bad["width"];
  expectInvalidValue(() => validateNewElement(bad));
});

test("create: rejects smuggled extra key not in schema (artifactId on shape)", () => {
  const bad = { ...shape("a"), artifactId: "smuggled" };
  expectInvalidValue(() => validateNewElement(bad));
});

test("create: accepts durable bookmark and frame organization metadata", () => {
  assert.doesNotThrow(() => validateNewElement({
    id: "frame-1",
    type: "frame",
    schemaVersion: 1,
    transform: { x: 10, y: 20, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    bookmarked: true,
    name: "Launch flow",
    width: 640,
    height: 480,
    clipContent: false,
    collapsed: true,
  }));
});

test("create: rejects empty/invalid transform", () => {
  const bad = { ...shape("a"), transform: {} };
  expectInvalidValue(() => validateNewElement(bad));
});

test("create: rejects arbitrary future type (must use 'unknown' envelope)", () => {
  const bad = { ...shape("a"), type: "future-widget" };
  expectInvalidValue(() => validateNewElement(bad));
});

test("create: valid unknown envelope is accepted", () => {
  const envelope = {
    id: "u",
    type: "unknown",
    unknownType: "future-widget",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    raw: { anything: "kept" },
  };
  assert.doesNotThrow(() => validateNewElement(envelope));
});

test("create: unknown envelope rejects extra structural key", () => {
  const bad = {
    id: "u",
    type: "unknown",
    unknownType: "w",
    schemaVersion: 1,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    raw: {},
    width: 100, // not part of the envelope schema
  };
  expectInvalidValue(() => validateNewElement(bad));
});

test("transformElements: rejects non-finite transform value", () => {
  expectInvalidValue(() =>
    validateTransform("a", {
      x: "bad",
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    }),
  );
});

test("transformElements: rejects zero scale (degenerate transform)", () => {
  expectInvalidValue(() =>
    validateTransform("a", { x: 0, y: 0, scaleX: 0, scaleY: 1, rotation: 0 }),
  );
});

test("transformElements: accepts a valid transform", () => {
  assert.doesNotThrow(() =>
    validateTransform("a", { x: 5, y: 6, scaleX: 2, scaleY: 2, rotation: 90 }),
  );
});
