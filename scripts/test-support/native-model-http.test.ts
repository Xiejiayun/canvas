import assert from "node:assert/strict";
import test from "node:test";
import { createDeskDocument } from "../../packages/scene-core/src/index.js";
import { initialPosterScene } from "../../packages/poster-core/src/index.js";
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
  } finally { await fixture.close(); }
});
