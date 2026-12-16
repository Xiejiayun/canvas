import assert from "node:assert/strict";
import test from "node:test";
import { canonicalNativeExportJson, parseNativeExportRequest, parseNativeExportSelection } from "../src/native-exports.js";

test("poster export selection normalizes transparent and confirmIssues options deterministically", () => {
  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1" } }),
    { kind: "poster", format: "png", options: { pageId: "p1", scale: 1 } },
  );
  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1", transparent: false } }),
    { kind: "poster", format: "png", options: { pageId: "p1", scale: 1 } },
  );
  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1", scale: 2, transparent: true } }),
    { kind: "poster", format: "png", options: { pageId: "p1", scale: 2, transparent: true } },
  );

  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "svg", options: { pageId: "p1", transparent: false } }),
    { kind: "poster", format: "svg", options: { pageId: "p1" } },
  );
  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "svg", options: { pageId: "p1", transparent: true } }),
    { kind: "poster", format: "svg", options: { pageId: "p1", transparent: true } },
  );

  assert.deepEqual(
    parseNativeExportSelection({ kind: "poster", format: "pdf", options: { pageIds: ["p1"], confirmIssues: false } }),
    { kind: "poster", format: "pdf", options: { pageIds: ["p1"], quality: 0.9 } },
  );
  assert.deepEqual(
    parseNativeExportRequest({ schemaVersion: 1, idempotencyKey: "exp-pdf", format: "pdf", options: { pageIds: ["p1", "p2"], quality: 0.85, confirmIssues: true } }, "poster"),
    { schemaVersion: 1, idempotencyKey: "exp-pdf", kind: "poster", format: "pdf", options: { pageIds: ["p1", "p2"], quality: 0.85, confirmIssues: true } },
  );

  assert.equal(
    canonicalNativeExportJson(parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1", transparent: false } })),
    canonicalNativeExportJson(parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1" } })),
  );
  assert.notEqual(
    canonicalNativeExportJson(parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1", transparent: true } })),
    canonicalNativeExportJson(parseNativeExportSelection({ kind: "poster", format: "png", options: { pageId: "p1" } })),
  );
});

test("poster export selection rejects non-boolean or unsupported transparent/confirmIssues flags", () => {
  for (const invalid of [
    { kind: "poster", format: "png", options: { pageId: "p1", transparent: "true" } },
    { kind: "poster", format: "png", options: { pageId: "p1", transparent: 1 } },
    { kind: "poster", format: "png", options: { pageId: "p1", confirmIssues: true } },
    { kind: "poster", format: "jpeg", options: { pageId: "p1", transparent: true } },
    { kind: "poster", format: "svg", options: { pageId: "p1", transparent: null } },
    { kind: "poster", format: "svg", options: { pageId: "p1", confirmIssues: true } },
    { kind: "poster", format: "pdf", options: { pageIds: ["p1"], confirmIssues: "yes" } },
    { kind: "poster", format: "pdf", options: { pageIds: ["p1"], transparent: true } },
    { kind: "scene", format: "png", options: { viewId: "default", width: 640, height: 480, transparent: true } },
  ]) {
    assert.throws(() => parseNativeExportSelection(invalid));
  }
});
