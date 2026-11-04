import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDocument } from "@societas/scene-core";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { NativeArtifactEditValidationError, nativeArtifactEditPrompt, parseNativeArtifactEditResult, prepareNativeArtifactEditResult, type NativeArtifactEditInput } from "../src/native-artifact-edit-provider.js";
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
