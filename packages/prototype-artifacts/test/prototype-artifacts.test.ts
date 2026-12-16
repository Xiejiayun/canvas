import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDemoDiagramDocument,
  DIAGRAM_TEMPLATES,
  DIAGRAM_TYPES,
  diagramActorParts,
  diagramEdgeRoute,
  diagramPackagePath,
  diagramSelfLoopRoute,
  diagramSequenceLifelineEndY,
  diagramSequenceMessageY,
  diagramSvgBounds,
  diagramSvgNodeShape,
  diagramSvgNodeStyle,
  diagramTypeForIntent,
  generateDemoPrototype,
  isDiagramEdgeDashed,
  PrototypeArtifactValidationError,
  renderDiagramSvg,
  validatePrototypeArtifactDocument,
  validatePrototypeArtifactRevisionRecord,
  type DiagramSvgInput,
  type DiagramSvgNode,
} from "../src/index.js";
import {
  buildDemoDiagramDocument as lightBuildDemoDiagramDocument,
  DIAGRAM_TEMPLATES as lightDiagramTemplates,
  diagramActorParts as lightDiagramActorParts,
  diagramEdgeRoute as lightDiagramEdgeRoute,
  diagramPackagePath as lightDiagramPackagePath,
  renderDiagramSvg as lightRenderDiagramSvg,
} from "../src/light.js";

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

test("deterministic generator produces every Canvas diagram type with native editable content", () => {
  const nativeNodeType = {
    architecture: "boundary",
    class: "class",
    activity: "initial-node",
    "state-machine": "initial-state",
    "use-case": "use-case",
    component: "component",
    deployment: "device",
    object: "object-instance",
    package: "package",
    "composite-structure": "part",
    communication: "communication-lifeline",
    sequence: "lifeline",
    brainstorm: "root-topic",
    mindmap: "root-topic",
    flowchart: "start",
  } as const;
  for (const kind of DIAGRAM_TYPES) {
    const document = generateDemoPrototype({ kind, prototypeId: `prototype-${kind}`, intent: "Order processing", now: NOW });
    assert.equal(document.kind, "diagram");
    assert.equal(document.diagramType, kind);
    assert.ok(document.nodeOrder.length >= 4);
    assert.ok(document.edgeOrder.length >= 3);
    assert.ok(Object.values(document.nodes).some((node) => node.type === nativeNodeType[kind]));
    if (kind === "sequence") {
      assert.ok(Object.values(document.nodes).every((node) => node.type === "lifeline"));
      assert.ok(Object.values(document.edges).every((edge) => edge.kind === "message"));
    }
  }
});

test("generic Diagram generation has a deterministic architecture fallback", () => {
  const document = generateDemoPrototype({ kind: "diagram", prototypeId: "prototype-auto", intent: "Map the system", now: NOW });
  assert.equal(document.kind, "diagram");
  assert.equal(document.diagramType, "architecture");
});

test("diagram intent classification covers the latest English and Chinese Canvas vocabulary", () => {
  assert.equal(diagramTypeForIntent("Create a UML composite structure diagram"), "composite-structure");
  assert.equal(diagramTypeForIntent("画一个订单状态机图"), "state-machine");
  assert.equal(diagramTypeForIntent("在线购物用例图"), "use-case");
  assert.equal(diagramTypeForIntent("checkout communication diagram"), "communication");
  assert.equal(diagramTypeForIntent("release mind map"), "mindmap");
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
  validatePrototypeArtifactRevisionRecord({
    ...revision,
    revisionId: "revision-3",
    revisionNumber: 3,
    parentRevisionId: "revision-2",
    restoredFromRevisionId: "revision-1",
    status: "kept",
  });
  assert.throws(
    () => validatePrototypeArtifactRevisionRecord({
      ...revision,
      revisionId: "revision-3",
      revisionNumber: 3,
      parentRevisionId: "revision-2",
      restoredFromRevisionId: "revision-2",
      status: "kept",
    }),
    PrototypeArtifactValidationError,
  );
});

function makeSvgNode(overrides: Partial<DiagramSvgNode> & Pick<DiagramSvgNode, "id" | "label" | "shape">): DiagramSvgNode {
  const style = diagramSvgNodeStyle("service");
  return {
    x: 100,
    y: 80,
    width: 200,
    height: 120,
    fill: style.fill,
    stroke: style.stroke,
    color: style.color,
    ...overrides,
  };
}

test("UML package folder-tab path is closed with tab separator on normal and narrow nodes", () => {
  const normal = makeSvgNode({ id: "pkg-normal", label: "Ordering", shape: "package", x: 100, y: 200, width: 200, height: 120 });
  const normalPath = diagramPackagePath(normal);
  assert.equal(
    normalPath,
    "M 100 218 V 200 H 170 L 184 218 H 300 V 320 H 100 Z M 100 218 H 184",
  );
  // Must not end with open vertical antenna segment
  assert.doesNotMatch(normalPath, /V\s+200\s*$/);

  const narrow = makeSvgNode({ id: "pkg-narrow", label: "Core", shape: "package", x: 50, y: 60, width: 48, height: 32 });
  const tiny = makeSvgNode({ id: "pkg-tiny", label: "X", shape: "package", x: 10, y: 12, width: 6, height: 6 });
  for (const candidate of [narrow, tiny]) {
    const path = diagramPackagePath(candidate);
    const tokens = path.trim().split(/\s+/);
    for (let i = 0; i < tokens.length; i += 1) {
      const cmd = tokens[i];
      if (cmd === "M" || cmd === "L") {
        const x = Number(tokens[i + 1]);
        const y = Number(tokens[i + 2]);
        assert.ok(x >= candidate.x && x <= candidate.x + candidate.width, `Expected X=${x} inside [${candidate.x}, ${candidate.x + candidate.width}]`);
        assert.ok(y >= candidate.y && y <= candidate.y + candidate.height, `Expected Y=${y} inside [${candidate.y}, ${candidate.y + candidate.height}]`);
        i += 2;
      } else if (cmd === "H") {
        const x = Number(tokens[i + 1]);
        assert.ok(x >= candidate.x && x <= candidate.x + candidate.width, `Expected H=${x} inside [${candidate.x}, ${candidate.x + candidate.width}]`);
        i += 1;
      } else if (cmd === "V") {
        const y = Number(tokens[i + 1]);
        assert.ok(y >= candidate.y && y <= candidate.y + candidate.height, `Expected V=${y} inside [${candidate.y}, ${candidate.y + candidate.height}]`);
        i += 1;
      }
    }
    assert.match(path, new RegExp(`Z M ${candidate.x} [\\d.]+ H [\\d.]+$`));
  }
  const narrowPath = diagramPackagePath(narrow);

  const svg = renderDiagramSvg({
    title: "Package diagram",
    diagramType: "package",
    width: 400,
    height: 400,
    nodes: [normal, narrow],
    edges: [],
  });
  assert.ok(svg.includes(`d="${normalPath}"`));
  assert.ok(svg.includes(`d="${narrowPath}"`));
});

test("actor stick-figure geometry scales proportionally within small and standard nodes without overflowing", () => {
  for (const size of [
    { width: 120, height: 160 },
    { width: 80, height: 90 },
    { width: 48, height: 48 },
    { width: 32, height: 28 },
    { width: 24, height: 24 },
  ]) {
    const actorNode = makeSvgNode({
      id: `actor-${size.width}x${size.height}`,
      label: "Customer",
      shape: "actor",
      x: 40,
      y: 50,
      width: size.width,
      height: size.height,
    });
    const parts = diagramActorParts(actorNode);
    const topY = parts.head.cy - parts.head.r;
    const bottomFigureY = Math.max(parts.leftLeg.y2, parts.rightLeg.y2);
    const leftX = Math.min(parts.arms.x1, parts.leftLeg.x2);
    const rightX = Math.max(parts.arms.x2, parts.rightLeg.x2);

    assert.ok(topY >= actorNode.y, `head top ${topY} should be >= node.y ${actorNode.y}`);
    assert.ok(bottomFigureY <= parts.labelBox.y + 0.001, `feet ${bottomFigureY} should not collide with label box y ${parts.labelBox.y}`);
    assert.ok(bottomFigureY <= actorNode.y + actorNode.height, `feet ${bottomFigureY} should stay inside node bottom`);
    assert.ok(parts.labelBox.baselineY <= actorNode.y + actorNode.height, `label baseline ${parts.labelBox.baselineY} should stay inside node bottom`);
    assert.ok(leftX >= actorNode.x, `left arm/leg ${leftX} should be >= node.x ${actorNode.x}`);
    assert.ok(rightX <= actorNode.x + actorNode.width, `right arm/leg ${rightX} should be <= node right ${actorNode.x + actorNode.width}`);
  }
});

test("dependency edges render with dashed stroke-dasharray by default while flow and association remain solid unless dashed", () => {
  const source = makeSvgNode({ id: "n1", label: "Web App", shape: "component", x: 60, y: 120, width: 180, height: 90 });
  const target = makeSvgNode({ id: "n2", label: "API", shape: "component", x: 360, y: 120, width: 180, height: 90 });
  const third = makeSvgNode({ id: "n3", label: "DB", shape: "database", x: 660, y: 120, width: 160, height: 90 });

  assert.equal(isDiagramEdgeDashed({ kind: "dependency" }), true);
  assert.equal(isDiagramEdgeDashed({ kind: "dependency", dashed: false }), true);
  assert.equal(isDiagramEdgeDashed({ kind: "flow" }), false);
  assert.equal(isDiagramEdgeDashed({ kind: "flow", dashed: true }), true);
  assert.equal(isDiagramEdgeDashed({ kind: "association" }), false);

  const svg = renderDiagramSvg({
    title: "Dependencies",
    diagramType: "component",
    width: 900,
    height: 360,
    nodes: [source, target, third],
    edges: [
      { id: "e-dep", sourceId: "n1", targetId: "n2", kind: "dependency", label: "REST" },
      { id: "e-flow", sourceId: "n2", targetId: "n3", kind: "flow", label: "write" },
      { id: "e-explicit", sourceId: "n1", targetId: "n3", kind: "association", dashed: true },
    ],
  });

  const edgePaths = [...svg.matchAll(/<g><path d="[^"]+"[^>]*\/><text[\s\S]*?<\/g>|<g><path d="[^"]+"[^>]*\/><\/g>/gu)].map((m) => m[0]);
  assert.equal(edgePaths.length, 3);
  assert.match(edgePaths[0]!, /stroke-dasharray="7 5"/);
  assert.doesNotMatch(edgePaths[1]!, /stroke-dasharray=/);
  assert.match(edgePaths[2]!, /stroke-dasharray="7 5"/);
});

test("sequence diagrams with 12+ messages dynamically extend lifeline stems and SVG bounds", () => {
  const lifelines = [
    makeSvgNode({ id: "l1", label: "Client", shape: "lifeline", x: 60, y: 55, width: 140, height: 430 }),
    makeSvgNode({ id: "l2", label: "Gateway", shape: "lifeline", x: 300, y: 55, width: 140, height: 430 }),
    makeSvgNode({ id: "l3", label: "Worker", shape: "lifeline", x: 540, y: 55, width: 140, height: 430 }),
  ];
  const edges = Array.from({ length: 12 }, (_, index) => ({
    id: `m-${index + 1}`,
    sourceId: lifelines[index % lifelines.length]!.id,
    targetId: lifelines[(index + 1) % lifelines.length]!.id,
    kind: "message" as const,
    label: `${index + 1}: step_${index + 1}()`,
  }));

  const input: DiagramSvgInput = {
    title: "Long sequence",
    diagramType: "sequence",
    width: 800,
    height: 520,
    nodes: lifelines,
    edges,
  };

  const lastMessageY = diagramSequenceMessageY(lifelines[0]!, lifelines[1]!, 11);
  assert.equal(lastMessageY, 55 + 116 + 11 * 68); // 919 > 485 (55 + 430)
  const expectedLifelineEnd = diagramSequenceLifelineEndY(lifelines[0]!, lastMessageY);
  assert.ok(expectedLifelineEnd >= lastMessageY + 36);

  const bounds = diagramSvgBounds(input);
  assert.ok(bounds.y + bounds.height >= expectedLifelineEnd + 24);

  const svg = renderDiagramSvg(input);
  const lifelineStems = [...svg.matchAll(/<line x1="[\d.]+" y1="97" x2="[\d.]+" y2="([\d.]+)" stroke="#94a3b8"/gu)];
  assert.equal(lifelineStems.length, 3);
  for (const stem of lifelineStems) {
    assert.equal(Number(stem[1]), expectedLifelineEnd);
  }

  // Also test 48 messages (max allowed)
  const edges48 = Array.from({ length: 48 }, (_, index) => ({
    id: `m48-${index + 1}`,
    sourceId: lifelines[index % lifelines.length]!.id,
    targetId: lifelines[(index + 1) % lifelines.length]!.id,
    kind: "message" as const,
    label: `${index + 1}: msg`,
  }));
  const bounds48 = diagramSvgBounds({ ...input, edges: edges48 });
  const maxMsg48 = diagramSequenceMessageY(lifelines[0]!, lifelines[1]!, 47);
  assert.ok(bounds48.y + bounds48.height >= maxMsg48 + 60);
});

test("self-loop edges route cleanly and expand diagramSvgBounds on flowchart and sequence diagrams", () => {
  const flowNode = makeSvgNode({ id: "self-node", label: "Retry", shape: "rounded", x: 380, y: 20, width: 120, height: 60 });
  const flowInput: DiagramSvgInput = {
    title: "Self-loop flow",
    diagramType: "flowchart",
    width: 500,
    height: 200,
    nodes: [flowNode],
    edges: [{ id: "e-self", sourceId: "self-node", targetId: "self-node", kind: "flow", label: "retry loop" }],
  };
  const route = diagramEdgeRoute("flowchart", flowNode, flowNode, 0);
  assert.equal(route.path, diagramSelfLoopRoute(flowNode, { diagramType: "flowchart", index: 0 }).path);
  assert.match(route.path, /^M 500 [\d.]+ C 556 /);

  const bounds = diagramSvgBounds(flowInput);
  // Right control points reach x + 56 = 556, bounds right edge should cover loop + padding
  assert.ok(bounds.x + bounds.width >= 580);
  // Top control point at centerY (50) - 56 = -6, so bounds.y must be negative
  assert.ok(bounds.y <= -18);

  // Sequence self-call loop
  const seqNode = makeSvgNode({ id: "seq-self", label: "Worker", shape: "lifeline", x: 200, y: 55, width: 140, height: 300 });
  const seqRoute = diagramEdgeRoute("sequence", seqNode, seqNode, 2);
  assert.match(seqRoute.path, /^M 270 307 H 312 V 333 H 270$/);
  const seqBounds = diagramSvgBounds({
    title: "Seq self-call",
    diagramType: "sequence",
    width: 400,
    height: 360,
    nodes: [seqNode],
    edges: [
      { id: "s1", sourceId: "seq-self", targetId: "seq-self", kind: "message", label: "1: validate()" },
    ],
  });
  assert.ok(seqBounds.x + seqBounds.width >= 336);
});

test("diagram-templates module deduplicates templates with 100% parity between light.ts and generator.ts", () => {
  assert.equal(DIAGRAM_TEMPLATES, lightDiagramTemplates);
  assert.equal(buildDemoDiagramDocument, lightBuildDemoDiagramDocument);
  assert.equal(diagramPackagePath, lightDiagramPackagePath);
  assert.equal(diagramActorParts, lightDiagramActorParts);
  assert.equal(diagramEdgeRoute, lightDiagramEdgeRoute);
  assert.equal(renderDiagramSvg, lightRenderDiagramSvg);

  for (const diagramType of DIAGRAM_TYPES) {
    const fromLight = lightBuildDemoDiagramDocument({
      diagramType,
      prototypeId: `parity-${diagramType}`,
      intent: "Unified diagram template parity",
      now: NOW,
    });
    const fromGenerator = generateDemoPrototype({
      kind: diagramType,
      prototypeId: `parity-${diagramType}`,
      intent: "Unified diagram template parity",
      now: NOW,
    });
    assert.equal(fromGenerator.kind, "diagram");
    assert.deepEqual(fromLight, fromGenerator);

    // Every generated diagram template must also render valid SVG cleanly
    const svg = renderDiagramSvg({
      title: fromGenerator.name,
      diagramType: fromGenerator.diagramType,
      width: 960,
      height: 620,
      nodes: fromGenerator.nodeOrder.map((id) => {
        const node = fromGenerator.nodes[id]!;
        return {
          ...node,
          shape: diagramSvgNodeShape(node.type),
          ...diagramSvgNodeStyle(node.type),
        };
      }),
      edges: fromGenerator.edgeOrder.map((id) => {
        const edge = fromGenerator.edges[id]!;
        return {
          id: edge.id,
          sourceId: edge.sourceNodeId,
          targetId: edge.targetNodeId,
          kind: edge.kind,
          ...(edge.label === undefined ? {} : { label: edge.label }),
        };
      }),
    });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.ok(svg.endsWith("</svg>"));
  }
});
