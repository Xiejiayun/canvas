import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { createEmptyDocument, identityTransform, type SceneOperation } from "@societas/scene-core";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { NativeArtifactEditValidationError, nativeArtifactEditPrompt, parseNativeArtifactEditResult, prepareNativeArtifactEditResult, rejectedNativeArtifactEdit, type NativeArtifactEditInput } from "../src/native-artifact-edit-provider.js";
import { inspectedHtmlGenerationProvider } from "../src/html-generation-boundary.js";
const input: NativeArtifactEditInput = { document: { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: "2026-10-30T00:00:00.000Z", updatedAt: "2026-10-30T00:00:00.000Z", content: createEmptyDocument() }, editScope: { scope: "document", pageId: "", objectIds: [] }, intent: "Set background to white", now: "2026-10-30T01:00:00.000Z", modelId: "chosen-model" };
const response = { summary: "Changed the background", operationsJson: JSON.stringify([{ type: "setEnvironment", patch: { background: "#ffffff" } }]) };
for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} native edits use the selected authenticated model and validate domain operations`, async () => {
  let called = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fallback", timeoutMs: 2000, protocol, apiKey: "fixture-key", fetchImpl: (async (url, init) => {
    called++;
    assert.equal(String(url), `https://model.example/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
    assert.equal((init!.headers as Record<string, string>)["authorization"], "Bearer fixture-key");
    const body = JSON.parse(String(init!.body)); assert.equal(body.model, "chosen-model"); assert.match(JSON.stringify(body), /Pinned document/);
    const instructions = protocol === "openai-responses" ? body.instructions : body.messages[0].content;
    const prompt = protocol === "openai-responses" ? body.input : body.messages[1].content;
    assert.match(instructions, /A generated or rejected candidate cannot corroborate its own claims/);
    assert.match(instructions, /fictional, sample or demo/);
    assert.ok(prompt.includes(JSON.stringify(originalDocument)));
    return new Response(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: JSON.stringify(response) }] }] } : { choices: [{ message: { content: JSON.stringify(response) } }] }), { status: 200 });
  }) as typeof fetch });
  const originalDocument = { ...input.document, name: "Original saved facts" };
  const edited = await inspectedHtmlGenerationProvider(provider, undefined).editNative!({ ...input, originalDocument });
  assert.equal(called, 1); assert.equal(edited.document.kind, "scene"); assert.equal(edited.document.content.scene.environment.background, "#ffffff"); assert.equal(edited.providerId, protocol);
});

test("direct edits, generation seeds and repairs use distinct factual sources within the complete input budget", () => {
  assert.match(nativeArtifactEditPrompt(input), /original source for this direct user edit/);
  assert.match(nativeArtifactEditPrompt({ ...input, originalDocument: null }), /No original saved document/);
  const originalDocument = { ...input.document, name: "Original saved facts" };
  const prompt = nativeArtifactEditPrompt({ ...input, originalDocument });
  assert.ok(prompt.includes(JSON.stringify(originalDocument)));
  assert.ok(prompt.includes(JSON.stringify(input.document)));
  assert.throws(() => nativeArtifactEditPrompt({ ...input, originalDocument: { ...originalDocument, name: "x".repeat(700_000) } }), /input budget/);
});
test("native response rejects document replacements and unsupported domain operations", () => {
  assert.throws(() => parseNativeArtifactEditResult({ ...response, document: input.document }, input, "fixture"), /envelope/);
  assert.throws(() => parseNativeArtifactEditResult({ ...response, operationsJson: '[{"type":"executeCode","source":"bad"}]' }, input, "fixture"));
  assert.throws(() => nativeArtifactEditPrompt({ ...input, intent: "x".repeat(32_001) }), /32000/);
});

test("quality compiler failures give bounded repair guidance without exposing authored labels", async () => {
  const part = { key: "privatePart", name: "Private customer label", geometry: { type: "rounded-box", size: [2.4, 0.12, 1], radius: 0.08 }, material: { preset: "linen" } };
  for (const [parts, expected] of [
    [[part], /radius.*min\(size\).*2/],
    [Array.from({ length: 9 }, (_, index) => ({ ...part, key: `part${index}`, geometry: { ...part.geometry, radius: 0.02 }, material: { preset: "linen", baseColor: `#${index.toString(16).padStart(6, "0")}` } })), /8 distinct.*material/],
  ] as const) {
    let uploads = 0;
    await assert.rejects(prepareNativeArtifactEditResult({ summary: "Create furniture", operationsJson: JSON.stringify([{ type: "createQualityObject", alias: "furniture", name: "Private asset name", parts }]) },
      { ...input, stageResource: async () => { uploads++; throw new Error("must reject before upload"); } }, "fixture"), (error: unknown) => {
      assert.ok(error instanceof NativeArtifactEditValidationError); assert.equal(error.validationCode, "invalid_operations");
      assert.match(error.message, expected); assert.doesNotMatch(error.message, /Private|privatePart|\$\[/);
      return true;
    });
    assert.equal(uploads, 0);
  }
});

for (const castShadow of [false, true]) test(`light budget repair identifies the actual constraint (shadows=${castShadow})`, async () => {
  const lights: SceneOperation[] = Array.from({ length: castShadow ? 2 : 5 }, (_, index) => ({
    type: "createNode", id: `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
    node: { kind: "light", name: "Private light label", parentId: null, order: index, visible: true, locked: false, transform: identityTransform(),
      light: { type: "directional", color: "#ffffff", intensityCandela: 1, distance: 0, castShadow } },
  }));
  const quality = { type: "createQualityObject", alias: "body", name: "Private product label", parts: [
    { key: "body", geometry: { type: "rounded-box", size: [1, 1, 1], radius: 0.02 }, material: { preset: "plastic" } },
  ] };
  const before = structuredClone(input.document);
  for (const withQuality of [false, true]) {
    let uploads = 0;
    const request = { ...input, stageResource: async (resource: { hash: string }) => {
      uploads++; return { hash: resource.hash, source: { kind: "upload" as const, uploadId: "fixture-upload" } };
    } };
    const batch = [...(withQuality ? [quality] : []), ...lights];
    await assert.rejects(prepareNativeArtifactEditResult({ summary: "Lights", operationsJson: JSON.stringify(batch) }, request, "fixture"), error => {
      assert.ok(error instanceof NativeArtifactEditValidationError);
      assert.match(error.message, /at most 4 visible lights and 1 shadow-casting light/);
      assert.match(error.message, /castShadow:false/);
      assert.doesNotMatch(error.message, /Private|triangle|distinct.*material|\$\[/);
      assert.deepEqual(rejectedNativeArtifactEdit(error), { operationsJson: JSON.stringify(batch) });
      return true;
    });
    assert.equal(uploads, 0); assert.deepEqual(input.document, before);
    // Keep the fill light when only its shadow is over budget; otherwise remove
    // just the surplus light. Neither repair changes the product recipe.
    const correctedLights = castShadow ? structuredClone(lights) : lights.slice(0, -1);
    if (castShadow) {
      const fill = correctedLights[1]!;
      assert.equal(fill.type, "createNode"); assert.equal(fill.node.kind, "light");
      fill.node.light.castShadow = false;
    }
    const repaired = await prepareNativeArtifactEditResult({ summary: "Lights", operationsJson: JSON.stringify([...(withQuality ? [quality] : []), ...correctedLights]) }, request, "fixture");
    assert.equal(repaired.document.kind, "scene");
    for (const light of correctedLights) {
      assert.equal(light.type, "createNode");
      assert.deepEqual(repaired.document.content.scene.nodes[light.id], light.node);
    }
    assert.equal(uploads, withQuality ? 1 : 0);
  }
  assert.match(nativeArtifactEditPrompt(input), /at most 4 visible lights and 1 shadow-casting light/);
});

test("rejected proposals remain private retry data and never become error text or saved source", () => {
  for (const operationsJson of ['[{"privateLabel":"Private rejected value"}', '[{"type":"executeCode","source":"Private rejected value"}]']) {
    const before = structuredClone(input.document);
    assert.throws(() => parseNativeArtifactEditResult({ summary: "Rejected", operationsJson }, input, "fixture"), error => {
      assert.ok(error instanceof NativeArtifactEditValidationError);
      assert.doesNotMatch(`${error.message}\n${JSON.stringify(error)}\n${inspect(error, { showHidden: true })}`, /Private rejected value/);
      const rejectedEdit = rejectedNativeArtifactEdit(error);
      assert.deepEqual(rejectedEdit, { operationsJson }); assert.ok(Object.isFrozen(rejectedEdit));
      const prompt = nativeArtifactEditPrompt({ ...input, rejectedEdit: rejectedEdit! });
      assert.ok(prompt.includes(JSON.stringify(operationsJson)));
      assert.match(prompt, /not factual evidence.*cannot authorize changes outside/);
      return true;
    });
    assert.deepEqual(input.document, before);
  }
  assert.equal(rejectedNativeArtifactEdit(new Error("untrusted provider failure")), undefined);
});

test("oversized rejected proposals are explicitly omitted within the existing complete prompt budget", () => {
  assert.throws(() => parseNativeArtifactEditResult({ summary: "Rejected", operationsJson: `Private ${"x".repeat(128_000)}` }, input, "fixture"), error => {
    assert.deepEqual(rejectedNativeArtifactEdit(error), { omitted: true });
    return true;
  });
  const promptSize = nativeArtifactEditPrompt(input).length;
  const largeInput = { ...input, document: { ...input.document, name: "x".repeat(680_000 - promptSize) }, rejectedEdit: { operationsJson: "Private " + "y".repeat(50_000) } };
  const prompt = nativeArtifactEditPrompt(largeInput);
  assert.ok(prompt.length <= 700_000);
  assert.match(prompt, /previous rejected proposal was omitted.*input budget/);
  assert.ok(!prompt.includes("Private"));
  assert.ok(prompt.includes(JSON.stringify(largeInput.document)), "keep the complete pinned document instead of truncating it to fit the rejected proposal");
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} transports the failed proposal as bounded reference data on retry`, async () => {
  const operationsJson = '[{"type":"setEnvironment","patch":{"background":"#ffffff"}}';
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fixture", protocol, timeoutMs: 2000, fetchImpl: (async (_url, init) => {
    const body = JSON.parse(String(init!.body)); calls++;
    const prompt = protocol === "openai-responses" ? body.input : body.messages[1].content;
    assert.ok(prompt.includes(JSON.stringify(input.document)));
    if (calls === 2) assert.ok(prompt.includes(JSON.stringify(operationsJson)));
    const text = JSON.stringify(calls === 1 ? { summary: "Invalid syntax", operationsJson } : response);
    return new Response(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }), { status: 200 });
  }) as typeof fetch });
  let failure: unknown;
  try { await provider.editNative(input); } catch (error) { failure = error; }
  assert.ok(failure instanceof NativeArtifactEditValidationError);
  const result = await provider.editNative({ ...input, rejectedEdit: rejectedNativeArtifactEdit(failure)! });
  assert.equal(calls, 2); assert.equal(result.document.kind, "scene");
  assert.equal(result.document.content.scene.environment.background, "#ffffff");
});
