import assert from "node:assert/strict";
import test from "node:test";

import { generateDemoPrototype } from "@societas/prototype-artifacts";

import { diagramToPng, diagramToSvg } from "../src/index.js";

const diagram = generateDemoPrototype({
  kind: "architecture",
  prototypeId: "artifact-export",
  intent: "Architecture & operations",
  now: "2026-07-17T00:00:00.000Z",
});

test("exports a native Diagram as standalone SVG", () => {
  assert.equal(diagram.kind, "diagram");
  const svg = diagramToSvg(diagram);
  assert.match(svg, /^<svg /);
  assert.match(svg, /Architecture &amp; operations/);
  assert.match(svg, /<line /);
  assert.match(svg, /<rect /);
});

test("exports a native Diagram as a valid RGBA PNG", () => {
  assert.equal(diagram.kind, "diagram");
  const png = diagramToPng(diagram);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  assert.ok(png.length > 1_000);
});
