import assert from "node:assert/strict";
import test from "node:test";
import { canonicalNativeExportJson, parseNativeExportRequest, parseNativeExportSelection, selectNativeExportDiagnostics, parseMeshExportReport } from "../src/native-exports.js";
import { createDeskDocument, exportSceneStl } from "@societas/scene-core";

test("fixed-revision export options normalize defaults without losing PDF page order", () => {
  assert.deepEqual(parseNativeExportRequest({ schemaVersion: 1, idempotencyKey: "export-1", format: "jpeg", options: { pageId: "p1" } }, "poster"),
    { schemaVersion: 1, idempotencyKey: "export-1", kind: "poster", format: "jpeg", options: { pageId: "p1", scale: 1, quality: 0.9 } });
  assert.deepEqual(parseNativeExportSelection({ kind: "poster", format: "pdf", options: { pageIds: ["p2", "p1"] } }),
    { kind: "poster", format: "pdf", options: { pageIds: ["p2", "p1"], quality: 0.9 } });
  assert.equal(canonicalNativeExportJson({ b: 2, a: ["p2", "p1"] }), '{"a":["p2","p1"],"b":2}');
});

test("export requests reject untrusted source overrides, unsupported options and allocations", () => {
  const request = { schemaVersion: 1, idempotencyKey: "export-1", format: "png", options: { pageId: "p1" } };
  for (const extra of [{ kind: "scene" }, { revisionId: "mutable-head" }, { sourceContentHash: "forged" }, { url: "https://example.com" }]) {
    assert.throws(() => parseNativeExportRequest({ ...request, ...extra }, "poster"));
  }
  for (const options of [{ pageId: "p1", scale: null }, { pageId: "p1", scale: 4 }, { pageId: "p1", scale: 1.5 }, { pageId: "p1", quality: 0.9 }, { pageId: "p1", url: "x" }]) {
    assert.throws(() => parseNativeExportRequest({ ...request, options }, "poster"));
  }
  for (const selection of [
    { kind: "scene", format: "png", options: { viewId: "v1", width: 2049, height: 100 } },
    { kind: "poster", format: "pdf", options: { pageIds: ["p1", "p1"] } },
    { kind: "poster", format: "pdf", options: { pageIds: Array.from({ length: 21 }, (_, i) => `p${i}`) } },
    { kind: "poster", format: "pdf", options: { pageIds: ["p1"], printSettings: {} } },
    { kind: "scene", format: "glb", options: { viewId: "v1" } },
    { kind: "scene", format: "pdf", options: { pageIds: ["p1"] } },
    { kind: "poster", format: "poster", options: { includeRemote: true } },
  ]) assert.throws(() => parseNativeExportSelection(selection));
});


test("native failure diagnostics retain only bounded state for the matching export", () => {
  const selection = { kind: "scene", format: "png" } as const;
  const diagnostics = { kind: "scene-export", stage: "ready", format: "png", widthPx: 640, heightPx: 480,
    viewport: { disposed: false, contextLost: true, canvasConnected: true } };
  assert.deepEqual(selectNativeExportDiagnostics({ ...diagnostics, stack: "private", document: { name: "private" },
    viewport: { ...diagnostics.viewport, driver: "private" } }, selection), diagnostics);
  for (const patch of [{ stage: "private" }, { widthPx: 2049 }, { widthPx: 1.5 }, { heightPx: NaN }, { format: "glb" },
    { viewport: { ...diagnostics.viewport, contextLost: "true" } }, { viewport: [] }]) {
    assert.equal(selectNativeExportDiagnostics({ ...diagnostics, ...patch }, selection), undefined);
  }
  assert.equal(selectNativeExportDiagnostics(diagnostics, { kind: "poster", format: "png" }), undefined);
  assert.equal(selectNativeExportDiagnostics(diagnostics, { kind: "scene", format: "scene" }), undefined);
  assert.equal(selectNativeExportDiagnostics({ findings: [] }, selection), undefined);
  assert.equal(selectNativeExportDiagnostics(undefined, selection), undefined);
  assert.deepEqual(selectNativeExportDiagnostics({ ...diagnostics, stage: "initialize", viewport: null }, selection),
    { ...diagnostics, stage: "initialize", viewport: null });
});
test("STL uses fixed saved-version selection and retains the actual mesh audit with bounded units", () => {
  assert.deepEqual(parseNativeExportRequest({ schemaVersion: 1, idempotencyKey: "stl", format: "stl", options: {} }, "scene"), { schemaVersion: 1, idempotencyKey: "stl", kind: "scene", format: "stl", options: {} });
  assert.throws(() => parseNativeExportSelection({ kind: "poster", format: "stl", options: {} }));
  assert.throws(() => parseNativeExportSelection({ kind: "scene", format: "stl", options: { scale: 1000 } }));
  const content = createDeskDocument();
  assert.throws(() => exportSceneStl(content), /overlap|touch/);
  const first = Object.entries(content.scene.nodes).find(([, node]) => node.kind === "primitive")!;
  content.scene.nodes = { [first[0]]: { ...first[1], parentId: null } };
  const { report } = exportSceneStl(content);
  assert.deepEqual(parseMeshExportReport(JSON.parse(JSON.stringify(report)), "stl"), report);
  for (const patch of [{ format: "glb" }, { unit: "m" }, { upAxis: "Y" }, { certifiedTriangles: report.triangles + 1 }, { maxVertexDisplacement: Infinity }, { budget: { work: 40_000_001, allocations: 0 } }, { uncertifiedNodes: [{ nodeId: "x", name: "x", reason: "x", secret: true }] }]) assert.throws(() => parseMeshExportReport({ ...report, ...patch }, "stl"));
});
