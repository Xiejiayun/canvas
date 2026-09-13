import assert from "node:assert/strict";
import { test } from "node:test";

import { generateDemoPrototype } from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";
import { buildDocument } from "../src/prototype-generation-provider.js";
import { generatedExperienceFixture } from "./fixtures/ui-experience.js";

import {
  AerialPrototypeSemanticEditProvider,
  deterministicPrototypeSemanticEditProvider,
} from "../src/prototype-semantic-edit-provider.js";

const CREATED_AT = "2026-07-31T09:00:00.000Z";
const UPDATED_AT = "2026-07-31T09:05:00.000Z";

test("a scoped input label edit preserves experience, forms, navigation and presentation through serialization", async () => {
  const document = buildDocument(generatedExperienceFixture(), { kind: "web", prototypeId: "semantic-new", intent: "Book a community session", now: CREATED_AT });
  if (document.kind !== "ui") throw new Error("expected UI");
  const pageId = document.pageOrder[1]!;
  const field = Object.values(document.pages[pageId]!.nodes).find((node) => node.type === "input")!;
  const response = textPatch(field.id, "unused");
  Object.assign(response.changes[0]!, { text: null, label: "Confirmation email" });
  const provider = new AerialPrototypeSemanticEditProvider({ baseUrl: "http://model.test/v1", apiKeyFile: "key", model: "test", timeoutMs: 1000, readApiKey: async () => "test-key", fetchImpl: async () => patchResponse(response) });
  const result = await provider.edit({ document, scope: "selection", pageId, semanticObjectIds: [field.id], intent: "Clarify the email label", now: UPDATED_AT });
  if (result.document.kind !== "ui") throw new Error("expected UI");
  const restored = JSON.parse(JSON.stringify(result.document)) as typeof document;
  assert.deepEqual(restored.experience, document.experience);
  for (const originalPage of Object.values(document.pages)) for (const node of Object.values(originalPage.nodes)) {
    const nextNode = restored.pages[originalPage.id]!.nodes[node.id];
    assert.deepEqual(nextNode, node.id === field.id ? { ...node, label: "Confirmation email" } : node);
  }
});

test("semantic color edits update effective presentation and repair newly introduced contrast failures", async () => {
  const document = buildDocument(generatedExperienceFixture(), { kind: "web", prototypeId: "semantic-color", intent: "Book a session", now: CREATED_AT });
  if (document.kind !== "ui") throw new Error("expected UI");
  const pageId = document.pageOrder[0]!;
  const node = Object.values(document.pages[pageId]!.nodes).find((item) => item.type === "text")!;
  const requests: string[] = [];
  const provider = new AerialPrototypeSemanticEditProvider({ baseUrl: "http://model.test/v1", apiKeyFile: "key", model: "test", timeoutMs: 1000, readApiKey: async () => "test-key", fetchImpl: async (_url, init) => {
    requests.push(String(init?.body));
    const patch = textPatch(node.id, "unused");
    Object.assign(patch.changes[0]!, { text: null, color: requests.length === 1 ? "#ffffff" : "#111111" });
    return patchResponse(patch);
  } });
  const result = await provider.edit({ document, scope: "selection", pageId, semanticObjectIds: [node.id], intent: "Adjust the heading color", now: UPDATED_AT });
  assert.equal(requests.length, 2);
  assert.match(requests[1]!, /contrast-text/);
  if (result.document.kind !== "ui") throw new Error("expected UI");
  assert.equal(result.document.pages[pageId]!.nodes[node.id]?.presentation?.color, "#111111");
  assert.deepEqual(result.document.experience, document.experience);
});

const promptContext: PromptContextProjection = {
  contextRevisionId: "context-3",
  projectMemory: { revisionId: "context-3", revisionNumber: 3, excerpt: "Brand voice\n- Direct", characterCount: 20, sourceCharacterCount: 20, estimatedTokens: 5, truncated: false },
  artifactReferences: [{ label: "Source dashboard", boardElementId: "element-2", artifactRevisionId: "artifact-revision-9", excerpt: "Artifact Source dashboard (ui)", characterCount: 30, sourceCharacterCount: 30, estimatedTokens: 8, truncated: false }],
  text: "PROJECT MEMORY @ revision context-3\nBrand voice\n- Direct\n\nARTIFACT REFERENCE @Source dashboard [element=element-2; revision=artifact-revision-9]",
  characterCount: 150,
  estimatedTokens: 38,
  truncated: false,
};

function uiFixture() {
  const document = generateDemoPrototype({
    kind: "web",
    prototypeId: "prototype-1",
    intent: "Operations dashboard",
    now: CREATED_AT,
  });
  assert.equal(document.kind, "ui");
  if (document.kind !== "ui") throw new Error("expected UI fixture");
  const pageId = document.pageOrder[0]!;
  const page = document.pages[pageId]!;
  const node = Object.values(page.nodes).find((candidate) => candidate.type === "text");
  if (node === undefined || node.type !== "text") throw new Error("expected text node");
  return { document, pageId, node };
}

function patchResponse(patch: unknown): Response {
  return new Response(JSON.stringify({
    output: [{ content: [{ type: "output_text", text: JSON.stringify(patch) }] }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function textPatch(objectId: string, text: string, x: number | null = null) {
  return {
    summary: "Updated the selected heading",
    pageName: null,
    changes: [{
      objectId,
      x,
      y: null,
      width: null,
      height: null,
      text,
      label: null,
      placeholder: null,
      alt: null,
      fill: null,
      color: null,
    }],
  };
}

test("deterministic semantic edit changes only the declared selection", async () => {
  const fixture = uiFixture();
  const before = structuredClone(fixture.document.pages[fixture.pageId]!.nodes);

  const result = await deterministicPrototypeSemanticEditProvider.edit({
    document: fixture.document,
    scope: "selection",
    pageId: fixture.pageId,
    semanticObjectIds: [fixture.node.id],
    intent: "Move the selected heading",
    now: UPDATED_AT,
  });

  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") return;
  assert.equal(result.document.pages[fixture.pageId]!.nodes[fixture.node.id]!.x, fixture.node.x + 24);
  for (const [nodeId, node] of Object.entries(before)) {
    if (nodeId !== fixture.node.id) assert.deepEqual(result.document.pages[fixture.pageId]!.nodes[nodeId], node);
  }
  assert.deepEqual(result.previewRefs, [fixture.node.id]);
});

test("Aerial semantic edit sends a bounded projection and repairs an undeclared target", async () => {
  const fixture = uiFixture();
  const unselected = Object.values(fixture.document.pages[fixture.pageId]!.nodes)
    .find((node) => node.id !== fixture.node.id && node.type === "text");
  assert.ok(unselected);
  if (unselected.type !== "text") throw new Error("expected an unselected text node");
  unselected.text = "UNSELECTED_PRIVATE_CONTEXT_7f9b";
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const responses = [
    patchResponse(textPatch("undeclared-node", "Wrong target")),
    patchResponse(textPatch(fixture.node.id, "Operational overview", fixture.node.x + 12)),
  ];
  const provider = new AerialPrototypeSemanticEditProvider({
    baseUrl: "http://aerial.test/v1/",
    apiKeyFile: "C:/secrets/aerial-key",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret-key\n",
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), ...(init === undefined ? {} : { init }) });
      return responses.shift()!;
    },
  });

  const result = await provider.edit({
    document: fixture.document,
    scope: "selection",
    pageId: fixture.pageId,
    semanticObjectIds: [fixture.node.id],
    intent: "Make the selected heading clearer",
    promptContext,
    now: UPDATED_AT,
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.url, "http://aerial.test/v1/responses");
  assert.equal((requests[0]?.init?.headers as Record<string, string>).authorization, "Bearer secret-key");
  const firstBody = JSON.parse(String(requests[0]?.init?.body)) as Record<string, unknown>;
  assert.equal((firstBody["text"] as { format: { name: string } }).format.name, "canvas_semantic_patch");
  assert.match(String(firstBody["input"]), new RegExp(fixture.node.id));
  assert.match(String(firstBody["input"]), /artifact-revision-9/u);
  assert.match(String(firstBody["input"]), /Brand voice/u);
  assert.doesNotMatch(String(firstBody["input"]), /UNSELECTED_PRIVATE_CONTEXT_7f9b/u);
  assert.doesNotMatch(String(firstBody["input"]), /secret-key/u);
  const secondBody = JSON.parse(String(requests[1]?.init?.body)) as Record<string, unknown>;
  assert.match(String(secondBody["input"]), new RegExp(fixture.node.id));
  assert.match(String(secondBody["input"]), /Make the selected heading clearer/u);
  assert.match(String(secondBody["input"]), /targets undeclared object undeclared-node/u);
  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") return;
  const changed = result.document.pages[fixture.pageId]!.nodes[fixture.node.id];
  assert.equal(changed?.type === "text" ? changed.text : undefined, "Operational overview");
  assert.equal(changed?.x, fixture.node.x + 12);
  assert.equal(result.document.updatedAt, UPDATED_AT);
  assert.deepEqual(result.previewRefs, [fixture.node.id]);
});
