import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDocument } from "@societas/scene-core";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { inspectedHtmlGenerationProvider } from "../src/html-generation-boundary.js";
import { nativeArtifactReviewPrompt, parseNativeArtifactReviewResult, NATIVE_REVIEW_IMAGE_BUDGET_BYTES, readNativeReviewResponse, type NativeArtifactReviewInput } from "../src/native-artifact-review-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII=";
const input = (): NativeArtifactReviewInput => ({ document: { schemaVersion: 1, kind: "scene", prototypeId: "review-fixture", name: "Scene",
  createdAt: "2026-11-02T00:00:00.000Z", updatedAt: "2026-11-02T00:00:00.000Z", content: createEmptyDocument() }, intent: "Show the entire room", context: "Use the saved material palette",
  selection: { kind: "scene", viewId: "default" }, image: { mediaType: "image/png", base64: png, width: 1, height: 1 }, modelId: "selected-model" });
const reviewed = { approved: false, feedback: "The default view clips the requested room. Frame the complete geometry." };

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} sends actual image bytes and the pinned brief through the account provider wrapper`, async () => {
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fallback", timeoutMs: 2000, protocol, apiKey: "fixture-key", fetchImpl: (async (url, init) => {
    calls++;
    assert.equal(String(url), `https://model.example/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
    assert.equal((init!.headers as Record<string, string>)["authorization"], "Bearer fixture-key");
    const body = JSON.parse(String(init!.body)); assert.equal(body.model, "selected-model");
    const content = protocol === "openai-responses" ? body.input[0].content : body.messages[1].content;
    assert.equal(content[1].type, protocol === "openai-responses" ? "input_image" : "image_url");
    assert.equal(protocol === "openai-responses" ? content[1].image_url : content[1].image_url.url, `data:image/png;base64,${png}`);
    assert.match(content[0].text, /Show the entire room/); assert.match(content[0].text, /saved material palette/); assert.match(content[0].text, /review-fixture/);
    assert.match(content[0].text, /Original saved facts/);
    assert.match(content[0].text, /Candidate native document \(under review, not factual evidence\)/);
    const instructions = protocol === "openai-responses" ? body.instructions : body.messages[0].content;
    assert.match(instructions, /Inspect every visible factual assertion/);
    assert.match(instructions, /fictional, sample or demo/);
    return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: JSON.stringify(reviewed) }] }] } : { choices: [{ message: { content: JSON.stringify(reviewed) } }] });
  }) as typeof fetch });
  const request = input();
  request.originalDocument = { ...request.document, name: "Original saved facts" };
  assert.deepEqual(await inspectedHtmlGenerationProvider(provider, undefined).reviewNative!(request), reviewed);
  assert.equal(calls, 1);
});

test("review rejects wrong selections, dimensions, image budgets and excessive text without truncating evidence", () => {
  const value = input();
  const prompt = nativeArtifactReviewPrompt(value);
  assert.ok(prompt.includes(value.intent)); assert.ok(prompt.includes(value.context!)); assert.ok(prompt.includes(JSON.stringify(value.document)));
  assert.ok(!prompt.includes(png));
  assert.match(prompt, /No original saved document was supplied/);
  assert.throws(() => nativeArtifactReviewPrompt({ ...value, originalDocument: { ...value.document, name: "x".repeat(700_000) } }), /input budget/);
  for (const patch of [{ selection: { kind: "poster" as const, pageId: "not-a-scene" } }, { intent: "x".repeat(20_001) }, { context: "x".repeat(700_000) },
    { image: { ...value.image, width: 2 } }, { image: { ...value.image, base64: "YWJjZA==" } }, { image: { ...value.image, base64: "A".repeat(NATIVE_REVIEW_IMAGE_BUDGET_BYTES) } }]) {
    assert.throws(() => nativeArtifactReviewPrompt({ ...value, ...patch }), TypeError);
  }
});

test("malformed review output and oversized HTTP envelopes cannot become approval", async () => {
  for (const value of [null, [], {}, { approved: true }, { approved: "true", feedback: "Clear" }, { approved: true, feedback: " " },
    { approved: true, feedback: "x".repeat(8001) }, { approved: true, feedback: "Clear", tool: "execute" }]) assert.throws(() => parseNativeArtifactReviewResult(value), TypeError);
  assert.deepEqual(parseNativeArtifactReviewResult(reviewed), reviewed);
  await assert.rejects(readNativeReviewResponse(new Response("x", { headers: { "content-length": "1048577" } })), /byte budget/);
  await assert.rejects(readNativeReviewResponse(new Response("x".repeat(1048577))), /byte budget/);
});

test("cancellation and rejected image-capability requests never fabricate a review or disclose provider text", async () => {
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "model", timeoutMs: 2000, protocol: "openai-responses", fetchImpl: (async () => {
    calls++; return new Response("private-upstream-payload", { status: 400 });
  }) as typeof fetch });
  await assert.rejects(provider.reviewNative({ ...input(), signal: AbortSignal.abort(new Error("cancelled review")) }), /cancelled review/);
  assert.equal(calls, 0);
  await assert.rejects(provider.reviewNative(input()), (error: unknown) => error instanceof GenerationFailure && error.code === "generation_upstream_rejected" && !error.message.includes("private"));
  assert.equal(calls, 1);
});
