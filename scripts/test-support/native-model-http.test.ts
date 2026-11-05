import assert from "node:assert/strict";
import test from "node:test";
import { createDeskDocument } from "../../packages/scene-core/src/index.js";
import { initialPosterScene } from "../../packages/poster-core/src/index.js";
import { sceneAppearanceFixture } from "../../packages/product-runtime/test/fixtures/native-scene-appearance.js";
import { startNativeModelHttpFixture } from "./native-model-http.js";

test("native browser model fixture exercises production provider HTTP and domain operations", async () => {
  const fixture = await startNativeModelHttpFixture();
  const now = new Date().toISOString(), actorId = "fixture-owner", accounts = fixture.accountModels(actorId);
  try {
    assert.equal(await accounts.resolveRoute("outsider"), undefined);
    const scene = createDeskDocument(), id = Object.keys(scene.scene.nodes)[0]!;
    const result = await accounts.providerFor(actorId).editNative({ document: { schemaVersion: 1, kind: "scene", prototypeId: "fixture-scene", name: "Scene", createdAt: now, updatedAt: now, content: scene },
      editScope: { scope: "selection", pageId: "", objectIds: [id] }, intent: "Rename this object", now });
    assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.scene.nodes[id]!.name, "Native AI Scene 1");
    const poster = initialPosterScene(), pageId = Object.keys(poster.pages)[0]!;
    const edited = await accounts.providerFor(actorId).editNative({ document: { schemaVersion: 1, kind: "poster", prototypeId: "fixture-poster", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: poster, resources: {} } },
      editScope: { scope: "page", pageId, objectIds: [] }, intent: "Rename this page", now });
    assert.equal(edited.document.kind, "poster"); assert.equal(edited.document.content.scene.pages[pageId]!.name, "Native AI Poster 2");
    assert.deepEqual(fixture.calls.map(call => call.scope.scope), ["selection", "page"]);
    const image = { mediaType: "image/png" as const, base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII=", width: 1, height: 1 };
    const review = await accounts.providerFor(actorId).reviewNative({ document: edited.document, intent: "Review this page", context: "Saved context", selection: { kind: "poster", pageId }, image });
    assert.equal(review.approved, true); assert.match(review.feedback, /Controlled fixture/);
    assert.equal(fixture.reviewCalls.length, 1); assert.deepEqual(fixture.reviewCalls[0]!.image, image);
    assert.deepEqual(fixture.reviewCalls[0]!.document, edited.document); assert.equal(fixture.reviewCalls[0]!.intent, "Review this page");
  } finally { await fixture.close(); }
});

test("native browser model fixture reads a complete pinned Scene followed by verified appearance context", async () => {
  const appearance = await sceneAppearanceFixture(), fixture = await startNativeModelHttpFixture();
  let reads = 0;
  try {
    const result = await fixture.accountModels("fixture-owner").providerFor("fixture-owner").editNative({
      ...appearance.input, originalDocument: structuredClone(appearance.document),
      editScope: { scope: "selection", pageId: "", objectIds: [appearance.nodeId] },
      readResource: async resource => { reads++; assert.deepEqual(resource, appearance.resource); return appearance.bytes; },
    });
    assert.equal(reads, 1, "The production provider verified the shared pinned/original GLB before HTTP");
    assert.equal(fixture.calls.length, 1);
    assert.deepEqual(fixture.calls[0]!.document, appearance.document);
    assert.deepEqual(fixture.calls[0]!.originalDocument, appearance.document);
    const expected = structuredClone(appearance.document);
    expected.content.scene.nodes[appearance.nodeId]!.name = "Native AI Scene 1";
    assert.deepEqual(result.document, expected, "The real HTTP response changes only the selected name");
  } finally { await fixture.close(); }
});
