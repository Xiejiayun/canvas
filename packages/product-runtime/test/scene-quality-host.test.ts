import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { admitNativeArtifactResources, collectArtifactResourceRefs, type ArtifactResourceBinding } from "@societas/editable-artifact-contracts";
import { inspectGlb } from "@societas/scene-core";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationCheckpoint } from "../src/prototype-generation-provider.js";
import { emptyNativeGenerationDocument, generateNativeArtifact, nativeGenerationResources } from "../src/native-artifact-generation.js";
import { prepareNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";
import { tableProvider } from "../../../scripts/test-support/scene-modeling.js";

const now = "2026-11-04T08:00:00.000Z";
const input = { kind: "scene" as const, prototypeId: "quality-product", intent: "Create a walnut speaker", now };
const response = { summary: "Created a textured walnut speaker", operationsJson: JSON.stringify([
  { type: "createQualityObject", alias: "speaker", name: "Speaker", parts: [{ key: "body", geometry: { type: "rounded-box", size: [.12, .2, .08], radius: .006 }, material: { preset: "walnut" } }] },
  { type: "createProductStage", objectIds: ["$speaker"] },
]) };
function host() {
  const uploaded = new Map<string, { resource: ArtifactResourceRef; bytes: Uint8Array }>();
  return { uploaded, async stageResource(resource: ArtifactResourceRef, bytes: Uint8Array): Promise<ArtifactResourceBinding> {
    assert.equal(`sha256:${createHash("sha256").update(bytes).digest("hex")}`, resource.hash);
    uploaded.set(resource.hash, { resource: structuredClone(resource), bytes: new Uint8Array(bytes) });
    return { hash: resource.hash, source: { kind: "upload", uploadId: `generated-${uploaded.size}` } };
  }, async readResourceBinding(binding: ArtifactResourceBinding) {
    assert.equal(binding.source.kind, "upload"); const item = uploaded.get(binding.hash); assert.ok(item); return item;
  } };
}

test("planned static quality objects measure actual verified GLB vertices and exclude the presentation stage", async () => {
  const resources = host(), support = "120 × 200 × 80 mm";
  const provider = tableProvider({ async planScene() { return { action: "build", plan: {
    purpose: "concept", appearance: "walnut", assumptions: [], relations: [],
    parts: [{ name: "Speaker", count: 1, method: "quality-object", phase: "structure", placement: "centre", material: "walnut", basis: "user", support: "speaker" }],
    dimensions: (["x", "y", "z"] as const).map((axis, index) => ({ axis, value: [120, 200, 80][index]!, unit: "mm", frame: "local", part: "Speaker", basis: "user", support })),
  } }; }, async editNative(request) { return prepareNativeArtifactEditResult(response, request, "controlled-speaker"); } });
  const result = await generateNativeArtifact(provider, { ...input, ...resources, intent: `Original design: precision speaker, exact dimensions ${support}` });
  assert.equal(resources.uploaded.size, 1);
  assert.match(result.progress.steps.find(step => step.id === "scene-geometry")!.label, /X 120 mm，Y 200 mm，Z 80 mm/);
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} compiles quality operations and resumes from real resource receipts`, async () => {
  let calls = 0, checkpoint: PrototypeGenerationCheckpoint | undefined;
  const resources = host();
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://controlled.invalid/v1", model: "controlled-model", protocol, timeoutMs: 2000, apiKey: "fixture", fetchImpl: (async (_url, init) => {
    calls++; const body = JSON.parse(String(init?.body)); assert.match(JSON.stringify(body), /createQualityObject/);
    return new Response(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: JSON.stringify(response) }] }] } : { choices: [{ message: { content: JSON.stringify(response) } }] }));
  }) as typeof fetch });
  await assert.rejects(generateNativeArtifact(provider, { ...input, stageResource: resources.stageResource, readResourceBinding: resources.readResourceBinding, onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review(document, _signal, _quality, readResource) {
    const refs = collectArtifactResourceRefs(document); assert.equal(refs.length, 1);
    const actual = await readResource!(refs[0]!); assert.ok(inspectGlb(actual.bytes).textureBytes > 0);
    await admitNativeArtifactResources(document, async ref => (await readResource!(ref)).bytes);
    throw new Error("Controlled renderer outage");
  } } }), { code: "generation_native_render_unavailable" });
  assert.equal(calls, 1); assert.equal(resources.uploaded.size, 1);
  assert.equal(checkpoint!.nativeInput!.generatedResources!.length, 1);
  for (const key of ["stageResource", "readResourceBinding", "readResource"]) assert.equal(Object.hasOwn(checkpoint!.nativeInput!, key), false);
  assert.equal(JSON.stringify(checkpoint).includes('"bytes"'), false);
  const restored = JSON.parse(JSON.stringify(checkpoint)) as PrototypeGenerationCheckpoint;
  const result = await generateNativeArtifact(provider, { ...restored.nativeInput!, resumeCheckpoint: restored, readResourceBinding: resources.readResourceBinding, reviewer: { async review(document, _signal, _quality, readResource) {
    await admitNativeArtifactResources(document, async ref => (await readResource!(ref)).bytes);
    return { approved: true, feedback: "Controlled resource admission", renderApproved: true, qualityApproved: true };
  } } });
  assert.equal(calls, 1, "resume reuses the saved candidate and its resource authority");
  assert.deepEqual(nativeGenerationResources(result.document, undefined, result.generatedResources), restored.nativeInput!.generatedResources!.map(item => item.binding));
  assert.throws(() => nativeGenerationResources(result.document), /invent resource/);
});

test("provider-returned resource claims cannot substitute for host-observed upload receipts", async () => {
  const resources = host(), seed = emptyNativeGenerationDocument(input);
  const forged = await prepareNativeArtifactEditResult(response, { document: seed, editScope: { scope: "document", pageId: "", objectIds: [] }, intent: input.intent, now, stageResource: resources.stageResource }, "controlled");
  await assert.rejects(generateNativeArtifact({ id: "controlled", async generate() { throw new Error("unused"); }, async editNative() { return forged; } }, input), /invent resource/);
});

test("repair replaces an older same-hash upload receipt with the newly admitted receipt", async () => {
  let uploads = 0, reviews = 0;
  const resources = host(), singleObject = { ...response, operationsJson: JSON.stringify(JSON.parse(response.operationsJson).slice(0, 1)) };
  const result = await generateNativeArtifact({ id: "controlled", async generate() { throw new Error("unused"); }, async editNative(request) { return prepareNativeArtifactEditResult(singleObject, request, "controlled"); } }, {
    ...input,
    async stageResource(resource, bytes) { await resources.stageResource(resource, bytes); uploads++; return { hash: resource.hash, source: { kind: "upload", uploadId: `receipt-${uploads}` } }; },
    async readResourceBinding(binding) {
      assert.deepEqual(binding.source, { kind: "upload", uploadId: `receipt-${uploads}` }); return resources.readResourceBinding(binding);
    },
    reviewer: { async review(document, _signal, _quality, readResource) {
      await admitNativeArtifactResources(document, async ref => (await readResource!(ref)).bytes);
      reviews++; return { approved: reviews > 1, feedback: reviews > 1 ? "Controlled approval" : "Add another matching object" };
    } },
  });
  assert.equal(uploads, 2); assert.equal(result.generatedResources.length, 1);
  assert.deepEqual(result.generatedResources[0]!.binding.source, { kind: "upload", uploadId: "receipt-2" });
});

test("resource storage failure stops generation without another model edit or checkpoint", async () => {
  let edits = 0, uploads = 0, saves = 0;
  await assert.rejects(generateNativeArtifact({ id: "controlled", async generate() { throw new Error("unused"); }, async editNative(request) {
    edits++; return prepareNativeArtifactEditResult(response, request, "controlled");
  } }, { ...input, async stageResource() { uploads++; throw new Error("private storage diagnostic"); }, async onCheckpoint() { saves++; } }), { code: "generation_native_resource_unavailable" });
  assert.equal(edits, 1); assert.equal(uploads, 1); assert.equal(saves, 0);
});
