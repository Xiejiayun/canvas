import assert from "node:assert/strict";
import { test } from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import {
  ArtifactValidationError,
  inspectTrustedArtifactDocument,
  readArtifactDocument,
  type PosterArtifactDocument,
  type SceneArtifactDocument,
} from "../src/index.js";
import {
  ARTIFACT_CLIENT_CAPABILITIES,
  ARTIFACT_KINDS,
  ARTIFACT_RESOURCE_MAX_BYTES,
  ARTIFACT_RESOURCE_MEDIA_TYPES,
  NATIVE_EXPORT_MAX_OUTPUT_BYTES,
  canonicalNativeExportJson,
  isArtifactKind,
  isNativeGenerationKind,
  nativeGenerationSize,
  nativeKindForIntent,
  parseAppUserReviewRequest,
  parseArtifactResourceBindings,
  parseNativeExportSelection,
  parseNativeUserReviewRequest,
} from "../src/browser.js";

const now = "2026-10-30T00:00:00.000Z";
const envelope = { schemaVersion: 1 as const, prototypeId: "artifact", name: "测试画布", createdAt: now, updatedAt: now };

test("readArtifactDocument trustedSource matches strict read shape and skips cloning", () => {
  const poster: PosterArtifactDocument = { ...envelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const scene: SceneArtifactDocument = { ...envelope, kind: "scene", content: createEmptyDocument() };
  const unsupported = { ...envelope, kind: "audio", content: { tracks: [1, 2] } };

  for (const doc of [poster, scene]) {
    const strict = readArtifactDocument(doc);
    const trusted = readArtifactDocument(doc, { trustedSource: true });
    const helper = inspectTrustedArtifactDocument(doc);
    assert.deepEqual(trusted, strict);
    assert.deepEqual(helper, strict);
    assert.equal(trusted.status, "supported");
    if (trusted.status === "supported") {
      assert.equal(trusted.document, doc);
    }
    assert.equal(strict.status, "supported");
    if (strict.status === "supported") {
      assert.notEqual(strict.document, doc);
    }
  }

  const strictUnsupported = readArtifactDocument(unsupported);
  const trustedUnsupported = inspectTrustedArtifactDocument(unsupported);
  assert.deepEqual(trustedUnsupported, strictUnsupported);
  assert.equal(trustedUnsupported.status, "unsupported");
  if (trustedUnsupported.status === "unsupported") {
    assert.equal(trustedUnsupported.raw, unsupported);
  }

  assert.throws(() => inspectTrustedArtifactDocument(null), ArtifactValidationError);
  assert.throws(() => inspectTrustedArtifactDocument([]), ArtifactValidationError);
  assert.throws(() => inspectTrustedArtifactDocument({ ...scene, content: {} }));
  assert.throws(() => inspectTrustedArtifactDocument({ ...envelope, kind: "poster", content: {} }));
});

test("browser subpath exposes lightweight metadata, resources, exports, and review parsers", () => {
  assert.equal(isArtifactKind("poster"), true);
  assert.equal(isNativeGenerationKind("scene"), true);
  assert.equal(nativeKindForIntent("3D model"), "scene");
  assert.deepEqual(nativeGenerationSize("poster"), { width: 540, height: 720 });
  assert.equal(ARTIFACT_KINDS.length, 6);
  assert.equal(ARTIFACT_CLIENT_CAPABILITIES.protocolVersion, 1);
  assert.equal(ARTIFACT_RESOURCE_MAX_BYTES, 8 * 1024 * 1024);
  assert.ok(ARTIFACT_RESOURCE_MEDIA_TYPES.includes("image/png"));
  assert.equal(NATIVE_EXPORT_MAX_OUTPUT_BYTES, 16 * 1024 * 1024);
  assert.equal(canonicalNativeExportJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.deepEqual(parseArtifactResourceBindings([]), []);
  assert.equal(parseNativeExportSelection({ kind: "scene", format: "glb", options: {} }).format, "glb");
  const reviewReq = {
    schemaVersion: 1,
    mutationId: "m1",
    artifactId: "a1",
    revisionId: "r1",
    sourceContentHash: "a".repeat(64),
    expectedReviewId: null,
    decision: "ready",
    note: "",
  };
  assert.equal(parseAppUserReviewRequest(reviewReq).decision, "ready");
  assert.equal(parseNativeUserReviewRequest(reviewReq).decision, "ready");
});
