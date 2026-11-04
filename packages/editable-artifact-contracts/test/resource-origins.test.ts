import assert from "node:assert/strict";
import test from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { validateEditableArtifactDocument, validatePosterResourceOriginSources, type EditableArtifactRevisionRecord, type PosterArtifactDocument } from "../src/index.js";

const now = "2026-10-30T00:00:00.000Z";
function fixture() {
  const scene = createEmptyDocument(), poster = initialPosterScene();
  const resource = { kind: "canvas-resource" as const, hash: `sha256:${"a".repeat(64)}`, mediaType: "image/png", sizeBytes: 200 };
  poster.assets["render"] = { byteLength: 200, mediaType: "image/png", width: 64, height: 64 };
  const source: EditableArtifactRevisionRecord = { artifactId: "scene", revisionId: "r1", projectId: "project", revisionNumber: 1, status: "kept", contentHash: "scene-content-hash", createdBy: "actor", createdAt: now,
    document: { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: now, updatedAt: now, content: scene } };
  const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Derived", createdAt: now, updatedAt: now,
    content: { format: "canvas-poster/1", scene: poster, resources: { render: resource } }, resourceOrigins: { render: { kind: "scene-render", source: { artifactId: "scene", revisionId: "r1", contentHash: source.contentHash }, imageHash: resource.hash, viewId: "default",
      camera: structuredClone(scene.scene.views["default"]!), environment: structuredClone(scene.scene.environment), recipe: { renderer: "canvas-scene/1", width: 64, height: 64, pixelRatio: 1, format: "image/png", helpers: false, transparent: false } } } };
  return { document, source };
}
test("Scene origins survive JSON and bind exact PNG bytes to an immutable saved view", async () => {
  const { document, source } = fixture(), roundtrip: unknown = JSON.parse(JSON.stringify(document));
  validateEditableArtifactDocument(roundtrip);
  await validatePosterResourceOriginSources(document, async identity => { assert.deepEqual(identity, { artifactId: "scene", revisionId: "r1" }); return source; });
  const noOrigin = { ...document }; delete noOrigin.resourceOrigins;
  await validatePosterResourceOriginSources(noOrigin, async () => { throw new Error("must not resolve"); });
});
test("origin admission rejects wrong PNG bindings, unknown recipe fields and render budget violations", () => {
  for (const edit of [
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.imageHash = `sha256:${"b".repeat(64)}`; },
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.recipe.width = 2049; },
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.recipe.width = 64.5; },
    (document: PosterArtifactDocument) => { Object.assign(document.resourceOrigins!["render"]!.recipe, { execute: "remote-renderer" }); },
    (document: PosterArtifactDocument) => { delete document.content.resources["render"]; },
  ]) { const { document } = fixture(); edit(document); assert.throws(() => validateEditableArtifactDocument(document)); }
});
test("source validation rejects substituted revision hashes, cameras, environments and inaccessible sources", async () => {
  for (const edit of [
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.source.contentHash = "other"; },
    (document: PosterArtifactDocument) => { const camera = document.resourceOrigins!["render"]!.camera; assert.equal(camera.projection, "perspective"); camera.fovDegrees = 60; },
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.environment.exposure = 0.5; },
    (document: PosterArtifactDocument) => { document.resourceOrigins!["render"]!.viewId = "missing"; },
  ]) { const { document, source } = fixture(); edit(document); await assert.rejects(validatePosterResourceOriginSources(document, async () => source)); }
  const { document } = fixture(); await assert.rejects(validatePosterResourceOriginSources(document, async () => { throw new Error("source not found in authorized project"); }), /authorized project/);
});
