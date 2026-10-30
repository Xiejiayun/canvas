import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDocument, identityTransform } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import { applyNativeArtifactEditOperations, parseNativeArtifactCandidatePayload, validateScopedNativeArtifactEdit } from "../src/native-artifact-edits.js";
import type { SceneArtifactDocument, PosterArtifactDocument } from "../src/contracts.js";
const now = "2026-10-30T00:00:00.000Z";
function scene(): SceneArtifactDocument {
  const content = createEmptyDocument();
  content.scene.materials["44444444-4444-4444-8444-444444444444"] = { type: "standard", name: "Shared", baseColor: "#ff0000", roughness: 0.5, metalness: 0 };
  for (const id of ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]) content.scene.nodes[id] = { kind: "primitive", name: id, parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), geometry: { type: "box", width: 1, height: 1, depth: 1 }, materialId: "44444444-4444-4444-8444-444444444444" };
  return { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: now, updatedAt: now, content };
}
test("Scene selection edits copy a material locally and reject indirect shared-material writes", () => {
  const base = scene(), scope = { scope: "selection" as const, pageId: "", objectIds: ["11111111-1111-4111-8111-111111111111"] };
  const edited = applyNativeArtifactEditOperations(base, [{ type: "setMaterial", ids: ["11111111-1111-4111-8111-111111111111"], patch: { baseColor: "#00ff00" } }], scope, now);
  assert.equal(edited.kind, "scene");
  assert.deepEqual(edited.content.scene.nodes["22222222-2222-4222-8222-222222222222"], base.content.scene.nodes["22222222-2222-4222-8222-222222222222"]);
  assert.deepEqual(edited.content.scene.materials["44444444-4444-4444-8444-444444444444"], base.content.scene.materials["44444444-4444-4444-8444-444444444444"]);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "updateSharedMaterial", materialId: "44444444-4444-4444-8444-444444444444", patch: { baseColor: "#00ff00" } }], scope, now), /unselected/);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "setEnvironment", patch: { exposure: 2 } }], scope, now), /shared Scene/);
});
test("native selections reject unselected writes and selected descendants cannot move an ancestor", () => {
  const base = scene(), scope = { scope: "selection" as const, pageId: "", objectIds: ["11111111-1111-4111-8111-111111111111"] };
  base.content.scene.nodes["33333333-3333-4333-8333-333333333333"] = { kind: "group", name: "Parent", parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
  base.content.scene.nodes["11111111-1111-4111-8111-111111111111"]!.parentId = "33333333-3333-4333-8333-333333333333";
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "translate", id: "33333333-3333-4333-8333-333333333333", delta: [1, 0, 0], space: "world" }], scope, now), /unselected/);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "updateNode", id: "22222222-2222-4222-8222-222222222222", patch: { name: "Changed" } }], scope, now), /unselected/);
  const edited = structuredClone(base); edited.prototypeId = "22222222-2222-4222-8222-222222222222";
  assert.throws(() => validateScopedNativeArtifactEdit(base, edited, scope), /identity/);
});
test("Poster page edits preserve other pages and native envelopes are closed", () => {
  const base: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const first = Object.keys(base.content.scene.pages)[0]!;
  const withSecond = applyNativeArtifactEditOperations(base, [{ type: "addPage", pageId: "22222222-2222-4222-8222-222222222222" }], { scope: "document", pageId: "", objectIds: [] }, now);
  assert.equal(withSecond.kind, "poster");
  assert.throws(() => applyNativeArtifactEditOperations(withSecond, [{ type: "renamePage", pageId: "22222222-2222-4222-8222-222222222222", name: "Changed" }], { scope: "page", pageId: first, objectIds: [] }, now), /unselected page/);
  const edited = applyNativeArtifactEditOperations(withSecond, [{ type: "renamePage", pageId: first, name: "Changed" }], { scope: "page", pageId: first, objectIds: [] }, now);
  assert.equal(edited.kind, "poster"); assert.equal(edited.content.scene.pages[first]!.name, "Changed");
  const payload = { schemaVersion: 1, target: { placementId: "p", artifactId: "poster", revisionId: "r", elementRevision: 1 }, editScope: { scope: "page", pageId: first, objectIds: [] }, document: edited, resources: [] };
  assert.deepEqual(parseNativeArtifactCandidatePayload(payload), payload);
  assert.throws(() => parseNativeArtifactCandidatePayload({ ...payload, operations: [] }), /unexpected/);
});
test("native edits retain exact Scene origins and can only drop them with removed media", () => {
  const sceneContent = createEmptyDocument(), posterScene = initialPosterScene();
  const resource = { kind: "canvas-resource" as const, hash: `sha256:${"a".repeat(64)}`, mediaType: "image/png", sizeBytes: 200 };
  posterScene.assets["render"] = { byteLength: 200, mediaType: "image/png", width: 64, height: 64 };
  const base: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: now, updatedAt: now,
    content: { format: "canvas-poster/1", scene: posterScene, resources: { render: resource } }, resourceOrigins: { render: {
      kind: "scene-render", source: { artifactId: "scene", revisionId: "scene-r1", contentHash: "scene-hash" }, imageHash: resource.hash, viewId: "default",
      camera: structuredClone(sceneContent.scene.views["default"]!), environment: structuredClone(sceneContent.scene.environment),
      recipe: { renderer: "canvas-scene/1", width: 64, height: 64, pixelRatio: 1, format: "image/png", helpers: false, transparent: false },
    } } };
  const scope = { scope: "document" as const, pageId: "", objectIds: [] };
  const changed = applyNativeArtifactEditOperations(base, [{ type: "renamePage", pageId: Object.keys(posterScene.pages)[0], name: "Changed" }], scope, now);
  assert.equal(changed.kind, "poster"); assert.deepEqual(changed.resourceOrigins, base.resourceOrigins);
  const substituted = structuredClone(base); substituted.resourceOrigins!["render"]!.source.revisionId = "scene-r2";
  assert.throws(() => validateScopedNativeArtifactEdit(base, substituted, scope), /origins of retained media/);
  const removedOrigin = structuredClone(base); delete removedOrigin.resourceOrigins;
  assert.throws(() => validateScopedNativeArtifactEdit(base, removedOrigin, scope), /origins of retained media/);
  assert.throws(() => validateScopedNativeArtifactEdit(removedOrigin, base, scope), /origins of retained media/);
  const removedMedia = structuredClone(base); delete removedMedia.resourceOrigins; delete removedMedia.content.resources["render"]; delete removedMedia.content.scene.assets["render"];
  assert.deepEqual(validateScopedNativeArtifactEdit(base, removedMedia, scope), removedMedia);
});
