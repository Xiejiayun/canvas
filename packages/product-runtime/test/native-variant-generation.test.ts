import assert from "node:assert/strict";
import test from "node:test";
import { collectArtifactResourceRefs } from "@societas/editable-artifact-contracts";
import { nativeExportHash, placementContentHash } from "@societas/persistence-postgres";
import { nativeVariantSource } from "../../../scripts/test-support/native-variant-source.js";
import { generateNativeArtifact, nativeGenerationResources, nativeGenerationVariant, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { RenderedNativeGenerationReviewer } from "../src/native-generation-review.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

for (const kind of ["poster", "scene"] as const) test(`${kind} variants pin an independent source and resources across an interrupted review`, async () => {
  const source = await nativeVariantSource(kind), original = structuredClone(source.document);
  const variantBase = { document: source.document, revisionId: "saved-r1", contentHash: placementContentHash(source.document) };
  const input = { kind, prototypeId: "independent-variant", intent: "Keep the content and assets; change only the name", now: "2026-11-04T01:00:00.000Z", modelId: "selected-model", variantBase };
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0;
  const provider: PrototypeGenerationProvider = { id: "variant-provider", async generate() { throw new Error("unused"); }, async editNative(request) {
    edits++; assert.equal(request.modelId, input.modelId); assert.equal(request.document.prototypeId, input.prototypeId);
    assert.deepEqual(request.document.content, original.content); assert.match(request.intent, /do not rebuild/i);
    return { document: { ...request.document, name: "Alternative" }, providerId: "variant-provider", summary: "Controlled rename" };
  } };
  const capture = async (value: PrototypeGenerationCheckpoint) => { checkpoint = value; };
  const readResource = async (ref: { hash: string }) => source.resources.find(item => item.resource.hash === ref.hash)!;
  await assert.rejects(generateNativeArtifact(provider, { ...input, readResource, onCheckpoint: capture, reviewer: { async review() { throw new Error("controlled outage"); } } }), { code: "generation_native_render_unavailable" });
  assert.deepEqual(checkpoint!.nativeInput!.variantBase, variantBase);
  assert.equal(Object.hasOwn(checkpoint!.nativeInput!, "readResource"), false, "runtime callbacks and bytes cannot enter the durable checkpoint");
  assert.equal(JSON.stringify(checkpoint).includes('"bytes"'), false);
  let rendered = 0;
  const reviewer = new RenderedNativeGenerationReviewer({ async render({ source: renderedSource, job }) {
    rendered++; assert.deepEqual(renderedSource.document, checkpoint!.nativeDocument);
    assert.deepEqual(renderedSource.resources.map(item => item.resource.hash).sort(), source.resources.map(item => item.resource.hash).sort());
    for (const resource of renderedSource.resources) assert.deepEqual(resource.bytes, await readResource(resource.resource).then(item => item.bytes));
    assert.equal(job.resourceManifestHash, nativeExportHash(collectArtifactResourceRefs(renderedSource.document).sort((a, b) => a.hash.localeCompare(b.hash))));
    return { bytes: new Uint8Array(), result: { filename: "fixture.png", mediaType: "image/png", sizeBytes: 0, contentHash: "fixture", rendererVersion: "controlled-unit", widthPx: 100, heightPx: 100 }, contentInspection: { visiblePixels: 1000, totalPixels: 10000 } };
  } });
  const result = await generateNativeArtifact(provider, { ...checkpoint!.nativeInput!, resumeCheckpoint: checkpoint!, reviewer, readResource });
  assert.equal(edits, 1); assert.equal(rendered, kind === "poster" ? 2 : 1);
  assert.deepEqual(source.document, original); assert.equal(result.document.prototypeId, input.prototypeId);
  assert.deepEqual(nativeGenerationResources(result.document, variantBase), collectArtifactResourceRefs(result.document).map(ref => ({ hash: ref.hash, source: { kind: "revision", artifactId: original.prototypeId, revisionId: "saved-r1" } })));
  assert.equal(nativeGenerationVariant(input, result.providerId)!.baseContentHash, variantBase.contentHash);
  assert.equal(nativeGenerationVariant(input, result.providerId)!.modelRoute.modelId, input.modelId);
  assert.throws(() => validateNativeGeneration(result.document, { kind, prototypeId: input.prototypeId }), /invent resource/);
  const forged = structuredClone(result.document);
  if (forged.kind === "poster") forged.content.resources.photo = { ...forged.content.resources.photo!, hash: `sha256:${"a".repeat(64)}` };
  else Object.values(forged.content.scene.assets)[0]!.blob!.mediaType = "image/png";
  assert.throws(() => validateNativeGeneration(forged, input));
  await assert.rejects(reviewer.review(result.document), { code: "generation_native_render_unavailable" });
  await assert.rejects(reviewer.review(result.document, undefined, undefined, async ref => ({ resource: ref, bytes: new Uint8Array(ref.sizeBytes) })), { code: "generation_native_render_unavailable" });
  assert.equal(rendered, kind === "poster" ? 2 : 1, "missing or corrupt source bytes never reach the renderer");
});

test("imported-only Scene accepts real visible mesh nodes and rejects hidden ancestors", async () => {
  const { document } = await nativeVariantSource("scene");
  assert.equal(document.kind, "scene"); if (document.kind !== "scene") return;
  const variantBase = { document: structuredClone(document), revisionId: "mesh-r1", contentHash: placementContentHash(document) };
  assert.ok(Object.values(document.content.scene.nodes).every(node => node.kind !== "primitive"));
  validateNativeGeneration(document, { kind: "scene", prototypeId: document.prototypeId, variantBase });
  for (const node of Object.values(document.content.scene.nodes)) if (node.kind === "asset-instance") node.visible = false;
  assert.throws(() => validateNativeGeneration(document, { kind: "scene", prototypeId: document.prototypeId, variantBase }), /needs visible geometry/);
});
