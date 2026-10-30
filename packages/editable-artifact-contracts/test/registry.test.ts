import assert from "node:assert/strict";
import { test } from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument, createDeskDocument } from "@societas/scene-core";
import { generateDemoPrototype, generateDemoHtmlPrototype, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import {
  ARTIFACT_CLIENT_CAPABILITIES, ARTIFACT_KINDS, ArtifactUpgradeRequiredError,
  ArtifactValidationError, assertArtifactClientCanWrite, assertArtifactPlacementType,
  collectArtifactResourceRefs, getArtifactDefinition, readArtifactDocument,
  validateEditableArtifactDocument, validateEditableArtifactRecord, validateEditableArtifactRevisionRecord,
  type PosterArtifactDocument, type SceneArtifactDocument,
} from "../src/index.js";

const now = "2026-10-30T00:00:00.000Z";
const envelope = { schemaVersion: 1 as const, prototypeId: "artifact", name: "测试画布", createdAt: now, updatedAt: now };
const poster = (): PosterArtifactDocument => ({ ...envelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } });
const scene = (): SceneArtifactDocument => ({ ...envelope, kind: "scene", content: createEmptyDocument() });
const legacy = () => [
  generateDemoPrototype({ kind: "web", prototypeId: "ui", intent: "Tasks", now }),
  generateDemoHtmlPrototype({ kind: "web", prototypeId: "html", intent: "Tasks", now }),
  generateDemoPrototype({ kind: "diagram", prototypeId: "diagram", intent: "Architecture", now }),
  { ...envelope, kind: "blank" as const },
];

test("the fixed registry preserves all four legacy document shapes", () => {
  for (const document of legacy()) {
    const bytes = JSON.stringify(document);
    const result = readArtifactDocument(JSON.parse(bytes));
    assert.equal(result.status, "supported");
    if (result.status !== "supported") throw new Error("Expected supported document");
    assert.equal(JSON.stringify(result.document), bytes);
    assert.notEqual(result.document, document);
    validatePrototypeArtifactDocument(result.document);
    assert.equal(getArtifactDefinition(document.kind).validate(document), document);
  }
  assert.deepEqual(ARTIFACT_KINDS, ["ui", "html", "diagram", "blank", "poster", "scene"]);
});

test("native documents validate against their original cores and exact envelopes", () => {
  for (const document of [poster(), scene(), { ...scene(), content: createDeskDocument() }]) {
    validateEditableArtifactDocument(document);
    assert.deepEqual(collectArtifactResourceRefs(document), []);
    assert.throws(() => validateEditableArtifactDocument({ ...document, privateUrl: "secret" }));
    assert.throws(() => validateEditableArtifactDocument({ ...document, schemaVersion: 2 }));
    assert.throws(() => validateEditableArtifactDocument({ ...document, createdAt: "2026-02-30T00:00:00Z" }));
    assert.throws(() => validatePrototypeArtifactDocument(document));
  }
  assert.throws(() => getArtifactDefinition("scene").validate(poster()), ArtifactValidationError);
  assert.throws(() => validateEditableArtifactDocument({ ...poster(), content: scene().content }));
  const invalidScene = scene();
  invalidScene.content.scene.environment.exposure = NaN;
  assert.throws(() => validateEditableArtifactDocument(invalidScene));
});

test("placement mappings are explicit and cannot send a domain to a different executor", () => {
  assertArtifactPlacementType(poster(), "poster");
  assertArtifactPlacementType(scene(), "model3d");
  assert.throws(() => assertArtifactPlacementType(scene(), "poster"), ArtifactValidationError);
  assert.throws(() => assertArtifactPlacementType(poster(), "image"), ArtifactValidationError);
});

test("unrecognized kinds and future schemas retain their complete JSON payload read-only", () => {
  for (const document of [
    { ...envelope, kind: "audio", content: { tracks: ["中文", { opaque: true }] }, future: { version: 17 } },
    { ...scene(), schemaVersion: 2, future: [1, 2, 3] },
  ]) {
    const result = readArtifactDocument(document);
    assert.equal(result.status, "unsupported");
    if (result.status !== "unsupported") throw new Error("Expected unknown preservation");
    assert.deepEqual(result.raw, document);
    assert.notEqual(result.raw, document);
    assert.equal(result.artifactId, document.prototypeId);
    assert.throws(() => assertArtifactClientCanWrite(ARTIFACT_CLIENT_CAPABILITIES, [document]), ArtifactUpgradeRequiredError);
    assert.throws(() => validateEditableArtifactDocument(document));
  }
});

test("invalid known documents never become unknown placeholders that bypass validation", () => {
  assert.throws(() => readArtifactDocument({ ...scene(), content: {} }));
  assert.throws(() => readArtifactDocument({ ...envelope, kind: "poster", content: {} }));
  // Prototype property names must be preserved as unsupported, never dispatched.
  assert.equal(readArtifactDocument({ ...envelope, kind: "constructor" }).status, "unsupported");
});

test("unknown preservation rejects non-JSON data and never calls payload accessors", () => {
  const base = { ...envelope, kind: "audio", content: {} as Record<string, unknown> };
  const cyclic = structuredClone(base); cyclic.content["cycle"] = cyclic;
  let calls = 0;
  const accessor = Object.defineProperty({}, "read", { get() { calls += 1; return "secret"; }, enumerable: true });
  class RewritingArray extends Array {
    toJSON() { calls += 1; return []; }
  }
  const subclass = new RewritingArray();
  subclass.push("original");
  const inheritedGetter = Object.create(Array.prototype, { toJSON: { get() { calls += 1; return () => []; } } });
  const rewritten = Object.setPrototypeOf(["original"], inheritedGetter);
  for (const document of [cyclic, { ...base, content: { missing: undefined } }, { ...base, content: { f: () => 1 } }, { ...base, content: accessor }, { ...base, content: subclass }, { ...base, content: rewritten }]) {
    assert.throws(() => readArtifactDocument(document));
  }
  assert.equal(calls, 0);
});

test("legacy clients can write legacy workspaces but cannot modify mixed workspaces", () => {
  assertArtifactClientCanWrite(undefined, legacy());
  assertArtifactClientCanWrite(ARTIFACT_CLIENT_CAPABILITIES, [...legacy(), poster(), scene()]);
  for (const document of [poster(), scene()]) {
    assert.throws(() => assertArtifactClientCanWrite(undefined, [...legacy(), document]), ArtifactUpgradeRequiredError);
    assert.throws(() => assertArtifactClientCanWrite({ protocolVersion: 1, documentVersions: { [document.kind]: [2] } }, [document]), ArtifactUpgradeRequiredError);
  }
  assert.throws(() => assertArtifactClientCanWrite({ protocolVersion: 2, documentVersions: {} }, []));
  assert.throws(() => assertArtifactClientCanWrite({ protocolVersion: 1, documentVersions: { scene: [1, 1] } }, []));
});

test("native revisions reuse artifact identity and restore lineage invariants", () => {
  const revision = {
    revisionId: "r3", artifactId: "artifact", projectId: "p1", revisionNumber: 3,
    parentRevisionId: "r2", restoredFromRevisionId: "r1", status: "kept",
    document: poster(), contentHash: "sha256:test", createdBy: "human", createdAt: now,
  };
  validateEditableArtifactRevisionRecord(revision);
  assert.throws(() => validateEditableArtifactRevisionRecord({ ...revision, artifactId: "other" }));
  assert.throws(() => validateEditableArtifactRevisionRecord({ ...revision, restoredFromRevisionId: "r2" }));
  assert.throws(() => validateEditableArtifactRevisionRecord({ ...revision, status: "draft" }));
  validateEditableArtifactRecord({ artifactId: "artifact", projectId: "p1", kind: "scene", currentRevisionId: "r1", createdBy: "human", createdAt: now });
  assert.throws(() => validateEditableArtifactRecord({ artifactId: "artifact", projectId: "p1", kind: "audio", currentRevisionId: "r1", createdBy: "human", createdAt: now }));
});
