import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createEmptyDocument } from "@societas/scene-core";
import { parseArtifactDraftCheckpoint, parseArtifactResourceBindings, parseArtifactResourceContext, parseArtifactResourceUpload } from "../src/index.js";
const bytes = Buffer.from([1, 2, 3]);
const resource = { kind: "canvas-resource", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "image/png", sizeBytes: bytes.length };
const upload = { schemaVersion: 1, uploadId: "upload", resource, dataBase64: bytes.toString("base64") };
test("resource protocols accept only explicit scoped proofs and bounded canonical uploads", () => {
  assert.deepEqual(parseArtifactResourceUpload(upload), upload);
  for (const context of [{ kind: "upload", uploadId: "upload" }, { kind: "revision", artifactId: "a", revisionId: "r" }, { kind: "draft", draftId: "d" }]) assert.deepEqual(parseArtifactResourceContext(context), context);
  for (const context of [{ hash: resource.hash }, { kind: "upload", uploadId: "u", actorId: "other" }, { kind: "revision", artifactId: "a" }, { kind: "draft", draftId: "" }]) assert.throws(() => parseArtifactResourceContext(context));
  for (const invalid of [{ ...upload, actorId: "owner" }, { ...upload, dataBase64: "AAAA\n" }, { ...upload, resource: { ...resource, sizeBytes: 9 * 1024 * 1024 } }, { ...upload, resource: { ...resource, mediaType: "text/html" } }]) assert.throws(() => parseArtifactResourceUpload(invalid));
  const binding = { hash: resource.hash, source: { kind: "upload", uploadId: "u" } };
  assert.throws(() => parseArtifactResourceBindings([binding, binding]));
});
test("private checkpoints separate checkpoint CAS from editor sequence and clone native content", () => {
  const now = "2026-10-30T00:00:00.000Z";
  const input = { schemaVersion: 1, draftId: "draft", mutationId: "checkpoint-2", expectedDraftVersion: 1, editorEditSequence: 4, baseRevisionId: "new-saved-base",
    document: { schemaVersion: 1, kind: "scene", prototypeId: "artifact", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() }, resources: [] };
  const parsed = parseArtifactDraftCheckpoint(input); assert.deepEqual(parsed, input); assert.notEqual(parsed.document, input.document);
  assert.throws(() => parseArtifactDraftCheckpoint({ ...input, expectedDraftVersion: -1 }));
  assert.throws(() => parseArtifactDraftCheckpoint({ ...input, editorEditSequence: 1.5 }));
  assert.throws(() => parseArtifactDraftCheckpoint({ ...input, document: { ...input.document, content: {} } }));
});
