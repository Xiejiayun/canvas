import assert from "node:assert/strict";
import test from "node:test";
import { validateDocument } from "@societas/scene-core";
import { GenerationFailure } from "../src/generation-failure.js";
import { nativeArtifactEditModelPrompt, nativeArtifactEditPrompt } from "../src/native-artifact-edit-provider.js";
import { MAX_SCENE_APPEARANCE_CONTEXT, nativeSceneAppearanceContext } from "../src/native-scene-appearance-context.js";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { sceneAppearanceFixture } from "./fixtures/native-scene-appearance.js";

test("appearance facts bind exact source bytes, mesh primitives and distinct original/pinned roles", async () => {
  const fixture = await sceneAppearanceFixture(), before = structuredClone(fixture.document);
  let reads = 0;
  const result = JSON.parse(await nativeSceneAppearanceContext({ ...fixture.input, originalDocument: structuredClone(fixture.document), readResource: async resource => {
    reads++; assert.deepEqual(resource, fixture.resource); return fixture.bytes;
  } }));
  assert.equal(reads, 1); assert.equal(result.omittedAssets, 0);
  assert.deepEqual(result.assets.map((asset: { role: string }) => asset.role), ["pinned", "original"]);
  const first = result.assets[0];
  assert.equal(first.sha256, fixture.resource.hash.slice(7)); assert.equal(first.status, "verified");
  assert.deepEqual(first.nodes.find((node: { sourceNodeIndex: number }) => node.sourceNodeIndex === 1).primitiveMaterials, [0, 1]);
  assert.equal(first.materials[0].baseColorSrgb, "#303332"); assert.equal(first.materials[0].roughness, .96);
  assert.equal(first.materials[0].textures.baseColor, true);
  assert.equal(first.materials[1].baseColorSrgb, "#ab8640"); assert.equal(first.materials[1].metalness, .8);
  assert.deepEqual(fixture.document, before);
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} receives appearance before editing and retains selected scope/material overrides`, async () => {
  const fixture = await sceneAppearanceFixture();
  const node = fixture.document.content.scene.nodes[fixture.nodeId]!; assert.equal(node.kind, "asset-node");
  node.materialOverride = { baseColor: "#112233", roughness: .4 };
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fixture", protocol, timeoutMs: 2000, fetchImpl: (async (_url, init) => {
    calls++; const body = JSON.parse(String(init!.body)), prompt = protocol === "openai-responses" ? body.input : body.messages[1].content;
    assert.match(prompt, /"baseColorSrgb":"#303332"/);
    assert.match(prompt, /"materialOverride":\{"baseColor":"#112233","roughness":0.4\}/);
    assert.match(prompt, /Explicit recoloring remains allowed within the authorized edit scope/);
    assert.match(prompt, /"scope":"selection"/);
    const text = JSON.stringify({ summary: "Recolored selected grille", operationsJson: JSON.stringify([{ type: "setMaterial", ids: [fixture.nodeId], patch: { baseColor: "#445566" } }]) });
    return new Response(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }), { status: 200 });
  }) as typeof fetch });
  const result = await provider.editNative({ ...fixture.input, intent: "Recolor only the selected grille", editScope: { scope: "selection", pageId: "", objectIds: [fixture.nodeId] } });
  assert.equal(calls, 1); assert.equal(result.document.kind, "scene");
  const changed = result.document.content.scene.nodes[fixture.nodeId]!; assert.equal(changed.kind, "asset-node");
  assert.deepEqual(changed.materialOverride, { baseColor: "#445566", roughness: .4 });
  assert.equal(node.materialOverride.baseColor, "#112233");
  assert.deepEqual(result.document.content.scene.assets, fixture.document.content.scene.assets);
});

for (const defect of ["bytes", "metadata", "binding", "permission"] as const) test(`appearance ${defect} failure stops before model submission without private diagnostic leakage`, async () => {
  const fixture = await sceneAppearanceFixture(), asset = fixture.document.content.scene.assets[fixture.assetId]!;
  if (defect === "bytes") fixture.bytes[fixture.bytes.length - 1]! ^= 1;
  if (defect === "metadata") asset.metadata.nodes[0]!.name = "Forged private material name";
  if (defect === "binding") asset.blob = { ...fixture.resource, hash: "sha256:" + "0".repeat(64) };
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fixture", protocol: "openai-responses", timeoutMs: 2000,
    fetchImpl: (async () => { calls++; throw new Error("must not reach inference"); }) as typeof fetch });
  await assert.rejects(provider.editNative({ ...fixture.input, readResource: async () => {
    if (defect === "permission") throw new Error("Private storage access denied"); return fixture.bytes;
  } }), error => {
    assert.ok(error instanceof GenerationFailure); assert.equal(error.code, "generation_native_resource_unavailable");
    assert.doesNotMatch(error.message, /Private|Forged/); return true;
  });
  assert.equal(calls, 0);
});

test("cancellation settles even while an appearance reader is pending and cannot submit a late model request", { timeout: 5000 }, async () => {
  const fixture = await sceneAppearanceFixture(), controller = new AbortController(); let calls = 0;
  let markStarted!: () => void, finishRead!: (bytes: Uint8Array) => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fixture", protocol: "openai-responses", timeoutMs: 2000,
    fetchImpl: (async () => { calls++; throw new Error("must not reach inference"); }) as typeof fetch });
  const operation = provider.editNative({ ...fixture.input, signal: controller.signal, readResource: async () => {
    markStarted(); return new Promise(resolve => { finishRead = resolve; });
  } });
  await started; controller.abort();
  await assert.rejects(operation, { name: "AbortError" });
  finishRead(fixture.bytes); await Promise.resolve();
  assert.equal(calls, 0);
});

test("unavailable appearance is explicit and does not invent a material from authored names", async () => {
  const fixture = await sceneAppearanceFixture(); delete fixture.input.readResource;
  const missing = await nativeSceneAppearanceContext(fixture.input);
  assert.match(missing, /authorized-reader-unavailable/); assert.doesNotMatch(missing, /baseColor|roughness|linen/);
  fixture.document.content.scene.assets[fixture.assetId]!.blob = null;
  assert.match(await nativeSceneAppearanceContext(fixture.input), /not-stored/);
});

test("a shared source hash does not let original-document metadata bypass verification", async () => {
  const fixture = await sceneAppearanceFixture(), originalDocument = structuredClone(fixture.document);
  originalDocument.content.scene.assets[fixture.assetId]!.metadata.nodes[0]!.name = "Forged original source";
  let reads = 0;
  await assert.rejects(nativeSceneAppearanceContext({ ...fixture.input, originalDocument, readResource: async () => {
    reads++; return fixture.bytes;
  } }), { code: "generation_native_resource_unavailable" });
  assert.equal(reads, 1);
});

test("appearance facts stay bounded with explicit omitted assets and do not increase the complete prompt budget", async () => {
  const fixture = await sceneAppearanceFixture(false), asset = fixture.document.content.scene.assets[fixture.assetId]!;
  for (let index = 0; index < 70; index++) fixture.document.content.scene.assets[`00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`] = structuredClone(asset);
  validateDocument(fixture.document.content);
  let reads = 0;
  const facts = await nativeSceneAppearanceContext({ ...fixture.input, readResource: async () => { reads++; return fixture.bytes; } });
  assert.equal(reads, 1); assert.ok(facts.length <= MAX_SCENE_APPEARANCE_CONTEXT); assert.ok(JSON.parse(facts).omittedAssets > 0);
  const small = await sceneAppearanceFixture();
  const baseSize = nativeArtifactEditPrompt(small.input).length;
  small.document.name = "x".repeat(699_900 - baseSize + small.document.name.length);
  assert.ok(nativeArtifactEditPrompt(small.input).length <= 700_000);
  await assert.rejects(nativeArtifactEditModelPrompt(small.input), /appearance facts exceed.*input budget/);
});
