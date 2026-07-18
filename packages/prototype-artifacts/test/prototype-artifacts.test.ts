import assert from "node:assert/strict";
import test from "node:test";

import {
  generateDemoPrototype,
  PrototypeArtifactValidationError,
  validatePrototypeArtifactDocument,
  validatePrototypeArtifactRevisionRecord,
} from "../src/index.js";

const NOW = "2026-07-17T00:00:00.000Z";

test("deterministic generator produces editable multi-page mobile and web prototypes", () => {
  for (const kind of ["mobile", "web"] as const) {
    const first = generateDemoPrototype({ kind, prototypeId: `prototype-${kind}`, intent: "Customer onboarding", now: NOW });
    const second = generateDemoPrototype({ kind, prototypeId: `prototype-${kind}`, intent: "Customer onboarding", now: NOW });
    assert.deepEqual(first, second);
    assert.equal(first.kind, "ui");
    assert.equal(first.pageOrder.length, 3);
    assert.equal(Object.keys(first.pages).length, 3);
    const firstPage = first.pages[first.pageOrder[0] ?? ""];
    assert.ok(firstPage);
    const nodes = Object.values(firstPage.nodes);
    assert.ok(nodes.length >= 12);
    assert.ok(nodes.some((node) => node.type === "button"));
    assert.ok(nodes.some((node) => node.type === "image"));
    assert.ok(nodes.some((node) => node.type === "input"));
    assert.ok(nodes.filter((node) => node.type === "container").length >= 3);
    assert.ok(nodes.some((node) => node.type === "text" && node.fontSize >= 30));
  }
});

test("deterministic generator produces native architecture, flowchart, and sequence diagrams", () => {
  for (const kind of ["architecture", "flowchart", "sequence"] as const) {
    const document = generateDemoPrototype({ kind, prototypeId: `prototype-${kind}`, intent: "Order processing", now: NOW });
    assert.equal(document.kind, "diagram");
    assert.equal(document.diagramType, kind);
    assert.equal(document.nodeOrder.length, 4);
    assert.equal(document.edgeOrder.length, 3);
    if (kind === "sequence") {
      assert.ok(Object.values(document.nodes).every((node) => node.type === "lifeline"));
      assert.ok(Object.values(document.edges).every((edge) => edge.kind === "message"));
    }
  }
});

test("different intents produce visibly different deterministic UI copy", () => {
  const wellness = generateDemoPrototype({ kind: "mobile", prototypeId: "prototype-mobile", intent: "Calm wellness companion", now: NOW });
  const travel = generateDemoPrototype({ kind: "mobile", prototypeId: "prototype-mobile", intent: "Adventure travel planner", now: NOW });
  assert.equal(wellness.kind, "ui");
  assert.equal(travel.kind, "ui");
  const wellnessCopy = wellness.pages[wellness.pageOrder[0]!]!.nodes["prototype-mobile:page:1:copy"];
  const travelCopy = travel.pages[travel.pageOrder[0]!]!.nodes["prototype-mobile:page:1:copy"];
  assert.equal(wellnessCopy?.type, "text");
  assert.equal(travelCopy?.type, "text");
  assert.notEqual(wellnessCopy.text, travelCopy.text);
});

test("validators reject unknown keys, dangling UI children, and dangling Diagram edges", () => {
  const ui = generateDemoPrototype({ kind: "mobile", prototypeId: "prototype-mobile", intent: "Mobile", now: NOW });
  assert.equal(ui.kind, "ui");
  const pageId = ui.pageOrder[0]!;
  const page = ui.pages[pageId]!;
  const rootId = page.rootNodeIds[0]!;
  const root = page.nodes[rootId]!;
  assert.equal(root.type, "container");
  const badUi = structuredClone(ui) as unknown as Record<string, unknown>;
  const badPages = badUi["pages"] as Record<string, { nodes: Record<string, { childIds?: string[] }> }>;
  badPages[pageId]!.nodes[rootId]!.childIds!.push("missing-node");
  assert.throws(() => validatePrototypeArtifactDocument(badUi), PrototypeArtifactValidationError);

  const diagram = generateDemoPrototype({ kind: "architecture", prototypeId: "prototype-diagram", intent: "System", now: NOW });
  assert.equal(diagram.kind, "diagram");
  const badDiagram = structuredClone(diagram) as unknown as Record<string, unknown>;
  const badEdges = badDiagram["edges"] as Record<string, { targetNodeId: string }>;
  badEdges[diagram.edgeOrder[0]!]!.targetNodeId = "missing-node";
  assert.throws(() => validatePrototypeArtifactDocument(badDiagram), PrototypeArtifactValidationError);

  assert.throws(
    () => validatePrototypeArtifactDocument({ ...ui, unexpected: true }),
    PrototypeArtifactValidationError,
  );
});

test("revision validator binds document identity to artifact identity", () => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "artifact-1", intent: "Admin console", now: NOW });
  const revision = {
    revisionId: "revision-1",
    artifactId: "artifact-1",
    projectId: "project-1",
    revisionNumber: 1,
    status: "draft",
    document,
    contentHash: "hash-1",
    createdBy: "human-1",
    createdAt: NOW,
  };
  validatePrototypeArtifactRevisionRecord(revision);
  assert.throws(
    () => validatePrototypeArtifactRevisionRecord({ ...revision, artifactId: "artifact-2" }),
    PrototypeArtifactValidationError,
  );
});
