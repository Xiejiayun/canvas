import assert from "node:assert/strict";
import { test } from "node:test";

import { generateDemoPrototype } from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";

import {
  AerialPrototypeSemanticEditProvider,
  deterministicPrototypeSemanticEditProvider,
} from "../src/prototype-semantic-edit-provider.js";

const CREATED_AT = "2026-07-31T09:00:00.000Z";
const UPDATED_AT = "2026-07-31T09:05:00.000Z";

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
