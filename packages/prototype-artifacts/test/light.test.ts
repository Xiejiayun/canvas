import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEVICE_FRAMES,
  DIAGRAM_TYPES,
  DIAGRAM_TYPE_LABELS,
  MAX_HTML_APP_BYTES,
  MAX_HTML_APP_FILES,
  buildDemoDiagramDocument,
  diagramEdgeAnchors,
  diagramSvgNodeShape,
  diagramSvgNodeStyle,
  diagramTypeForIntent,
  evaluateUiPrototype,
  getDeviceFrame,
  isDiagramType,
  parseHtmlAppPurpose,
  renderDiagramSvg,
  resolveUiPresentation,
} from "../src/light.js";
import { generateDemoPrototype, validatePrototypeArtifactDocument } from "../src/index.js";

test("light subpath exports browser-safe helpers and matches full generator diagram output", () => {
  assert.ok(DEVICE_FRAMES.length > 0);
  assert.equal(getDeviceFrame("iphone-17")?.id, "iphone-17");
  assert.equal(isDiagramType("architecture"), true);
  assert.equal(diagramTypeForIntent("architecture diagram"), "architecture");
  assert.equal(DIAGRAM_TYPE_LABELS.architecture, "Architecture");
  assert.ok(DIAGRAM_TYPES.includes("sequence"));
  assert.equal(MAX_HTML_APP_FILES, 64);
  assert.equal(MAX_HTML_APP_BYTES, 2 * 1024 * 1024);
  assert.equal(parseHtmlAppPurpose("design"), "design");
  assert.equal(parseHtmlAppPurpose(undefined), undefined);
  assert.throws(() => parseHtmlAppPurpose("invalid"));
  assert.equal(diagramSvgNodeShape("database"), "database");
  assert.ok(diagramSvgNodeStyle("service").fill.startsWith("#"));
  assert.equal(typeof diagramEdgeAnchors, "function");
  assert.equal(typeof renderDiagramSvg, "function");
  assert.equal(typeof resolveUiPresentation, "function");
  assert.equal(typeof evaluateUiPrototype, "function");

  const now = "2026-10-30T00:00:00.000Z";
  for (const diagramType of DIAGRAM_TYPES) {
    const lightDoc = buildDemoDiagramDocument({ diagramType, prototypeId: `p-${diagramType}`, intent: "System", now });
    const fullDoc = generateDemoPrototype({ kind: diagramType, prototypeId: `p-${diagramType}`, intent: "System", now });
    assert.deepEqual(lightDoc, fullDoc);
    validatePrototypeArtifactDocument(lightDoc);
  }
});
