import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_ARTIFACT_REFERENCE_CHARACTERS,
  MAX_ARTIFACT_REFERENCE_PINS,
  MAX_PROMPT_CONTEXT_CHARACTERS,
  buildPromptContextProjection,
  validateArtifactReferencePins,
  type ProjectContextRevision,
} from "../src/index.js";

const context: ProjectContextRevision = {
  id: "context-3",
  projectId: "project-1",
  revisionNumber: 3,
  parentRevisionId: "context-2",
  projectGoals: ["Make lineage visible"],
  targetAudiences: ["Product teams"],
  brandVoice: ["Clear", "Direct"],
  semanticRationale: [{ id: "decision-1", topic: "Evidence", rationale: "Keep sources beside claims", sourceRefs: ["brief-1"] }],
  accessibilityPolicy: {
    minimumContrastRatio: 4.5,
    requireKeyboardNavigation: true,
    respectReducedMotion: true,
    minimumTargetSizePx: 44,
    requireAltText: true,
  },
  forbiddenPatterns: ["Hidden destructive actions"],
  createdBy: "human-1",
  createdAt: "2026-07-31T10:00:00.000Z",
};

const document = {
  schemaVersion: 1 as const,
  kind: "diagram" as const,
  prototypeId: "artifact-1",
  name: "Checkout architecture",
  diagramType: "architecture" as const,
  nodeOrder: ["client", "api"],
  nodes: {
    client: { id: "client", type: "web-app" as const, label: "Checkout", x: 20, y: 30, width: 180, height: 80 },
    api: { id: "api", type: "api-gateway" as const, label: "Orders API", x: 280, y: 30, width: 180, height: 80 },
  },
  edgeOrder: ["request"],
  edges: {
    request: { id: "request", sourceNodeId: "client", targetNodeId: "api", kind: "flow" as const, label: "POST /orders" },
  },
  createdAt: "2026-07-31T09:00:00.000Z",
  updatedAt: "2026-07-31T09:00:00.000Z",
};

test("builds one deterministic bounded projection with exact revision pins", () => {
  const source = { label: "Checkout architecture", boardElementId: "element-1", artifactRevisionId: "artifact-revision-7", document };
  const first = buildPromptContextProjection(context, [source]);
  const second = buildPromptContextProjection(structuredClone(context), [structuredClone(source)]);

  assert.deepEqual(second, first);
  assert.equal(first.contextRevisionId, "context-3");
  assert.match(first.text, /PROJECT MEMORY @ revision context-3/u);
  assert.match(first.text, /ARTIFACT REFERENCE @Checkout architecture \[element=element-1; revision=artifact-revision-7\]/u);
  assert.match(first.text, /Orders API/u);
  assert.equal(first.estimatedTokens, Math.ceil(first.characterCount / 4));
  assert.ok(first.characterCount <= MAX_PROMPT_CONTEXT_CHARACTERS);
});

test("fails closed for malformed, duplicate, or excessive durable reference pins", () => {
  assert.throws(() => validateArtifactReferencePins([{ label: "A", boardElementId: "element-1", artifactRevisionId: "revision-1", extra: true }]));
  assert.throws(() => validateArtifactReferencePins([
    { label: "A", boardElementId: "element-1", artifactRevisionId: "revision-1" },
    { label: "B", boardElementId: "element-1", artifactRevisionId: "revision-2" },
  ]));
  assert.throws(() => validateArtifactReferencePins(Array.from({ length: MAX_ARTIFACT_REFERENCE_PINS + 1 }, (_, index) => ({
    label: `A${index}`,
    boardElementId: `element-${index}`,
    artifactRevisionId: `revision-${index}`,
  }))));
});

test("truncates large artifact excerpts without exceeding the provider contract", () => {
  const large = structuredClone(document);
  large.nodes.client.label = "x".repeat(MAX_ARTIFACT_REFERENCE_CHARACTERS * 2);
  const projection = buildPromptContextProjection(context, [{ label: "Large", boardElementId: "element-1", artifactRevisionId: "revision-1", document: large }]);

  assert.equal(projection.artifactReferences[0]?.truncated, true);
  assert.ok(projection.artifactReferences[0]!.characterCount <= MAX_ARTIFACT_REFERENCE_CHARACTERS);
  assert.ok(projection.characterCount <= MAX_PROMPT_CONTEXT_CHARACTERS);
});

test("resolved design resources must match the exact context pin and remain immutable in the projection", () => {
  const pinned = { ...context, designSystemRevisionId: "design-7" };
  const designSystem = { revisionId: "design-7", tokens: { accent: "#4338ca", spacing: 24 }, omittedTokenNames: ["animation"] };
  const projection = buildPromptContextProjection(pinned, [], designSystem);
  assert.deepEqual(projection.resolvedDesignSystem, designSystem);
  assert.match(projection.text, /RESOLVED DESIGN SYSTEM @ revision design-7/);
  assert.match(projection.text, /Unsupported tokens omitted: animation/);
  designSystem.tokens.accent = "#000000";
  assert.equal(projection.resolvedDesignSystem?.tokens["accent"], "#4338ca");
  assert.throws(() => buildPromptContextProjection(context, [], designSystem), /match the pinned/);
  const unavailable = buildPromptContextProjection(pinned, []);
  assert.equal(unavailable.resolvedDesignSystem, undefined);
  assert.match(unavailable.text, /resource unavailable; use local tokens without claiming this revision/);
});

test("HTML references identify canonical files and preserve source excerpts within context bounds", () => {
  const html = {
    schemaVersion: 1 as const, kind: "html" as const, prototypeId: "html-app", name: "Native booking", preset: "web" as const,
    defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", createdAt: context.createdAt, updatedAt: context.createdAt,
    files: [{ path: "index.html", content: '<!doctype html><html><body><main class="editorial-grid">Book a visit</main></body></html>' }, { path: "styles.css", content: ".editorial-grid { display: grid; color: #235747; }" }],
  };
  const projection = buildPromptContextProjection(context, [{ label: html.name, boardElementId: "app-element", artifactRevisionId: "html-revision", document: html }]);
  assert.match(projection.text, /Native HTML App/);
  assert.match(projection.text, /entrypoint=index.html/);
  assert.match(projection.text, /index.html, styles.css/);
  assert.match(projection.text, /editorial-grid/);
  assert.match(projection.text, /#235747/);
  assert.ok(projection.characterCount <= MAX_PROMPT_CONTEXT_CHARACTERS);
});
