import assert from "node:assert/strict";
import test from "node:test";

import { generateDemoPrototype } from "@societas/prototype-artifacts";

import { buildDiagramRenderDocument, diagramToPng, diagramToSvg } from "../src/index.js";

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
  assert.match(svg, /marker-end="url\(#arrow\)"/);
  assert.match(svg, /<rect /);

  const depDiagram = structuredClone(diagram);
  depDiagram.edges[depDiagram.edgeOrder[0]!]!.kind = "dependency";
  assert.match(diagramToSvg(depDiagram), /stroke-dasharray="6 4"/);
});

test("PNG renders the same complete SVG through the isolated renderer", async () => {
  assert.equal(diagram.kind, "diagram");
  const output = Buffer.from("renderer-owned bytes");
  const signal = new AbortController().signal;
  const png = await diagramToPng(diagram, { async render() { throw new Error("Diagram PNG must not launch Chromium"); }, async renderDiagram(input) {
    assert.equal(input.signal, signal);
    assert.equal(input.document.svg, diagramToSvg(diagram));
    return { bytes: output, contentHash: "hash", mediaType: "image/png", rendererVersion: "test", pageCount: 1, widthPx: 960, heightPx: 620 };
  } }, signal);
  assert.equal(png, output);
});

test("exports preserve semantic shapes, multiline Chinese labels, and nodes outside the original viewport", () => {
  assert.equal(diagram.kind, "diagram");
  const document = structuredClone(diagram);
  const first = document.nodes[document.nodeOrder[0]!]!;
  first.type = "decision";
  first.label = "批准请求\nApproved & ready";
  first.x = -80;
  const last = document.nodes[document.nodeOrder.at(-1)!]!;
  last.type = "database";
  last.x = 1600;
  last.y = 900;
  const svg = diagramToSvg(document);
  assert.match(svg, /<polygon /u);
  assert.match(svg, /<ellipse /u);
  assert.match(svg, /批准请求/u);
  assert.match(svg, /Approved &amp; ready/u);
  assert.match(svg, /<tspan /u);
  const bounds = /viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/u.exec(svg)!;
  assert.ok(Number(bounds[1]) <= first.x);
  assert.ok(Number(bounds[1]) + Number(bounds[3]) >= last.x + last.width);
  assert.ok(Number(bounds[2]) + Number(bounds[4]) >= last.y + last.height);
});

test("oversized diagrams scale proportionally into the renderer without clipping content", () => {
  assert.equal(diagram.kind, "diagram");
  const document = structuredClone(diagram);
  document.nodes[document.nodeOrder.at(-1)!]!.x = 8000;
  const render = buildDiagramRenderDocument(document);
  assert.equal(render.widthPx, 4096);
  assert.equal(render.svg, diagramToSvg(document));
  assert.ok(render.heightPx > 0 && render.heightPx < 4096);
});

test("group boundaries render behind their internal connections and labels", () => {
  assert.equal(diagram.kind, "diagram");
  const document = structuredClone(diagram);
  const boundary = Object.values(document.nodes).find((node) => node.type === "boundary")!;
  const edge = document.edges[document.edgeOrder[0]!]!;
  edge.label = "Connection remains visible";
  const svg = diagramToSvg(document);
  assert.ok(svg.indexOf(`data-node-id="${boundary.id}"`) < svg.indexOf("Connection remains visible"));
});
