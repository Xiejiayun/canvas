/** Authorized deterministic model fixture. The production provider still sends
 * and parses real HTTP, so browser acceptance can verify the whole candidate path. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseNativeArtifactEditScope, validateEditableArtifactDocument, type NativeArtifactDocument, type NativeArtifactEditScope } from "../../packages/editable-artifact-contracts/src/index.js";
import { OpenAiPrototypeGenerationProvider } from "../../packages/product-runtime/src/prototype-generation-provider.js";
import { floorPlanFixture, nativeGenerationOperations } from "./native-generation.js";
import { reference, subject, tableInput, tableOperations, tablePlan, tableSearchReceipt } from "./scene-modeling.js";
import { nativeArtifactReviewPrompt, parseNativeArtifactReviewResult, type NativeArtifactReviewInput, type NativeArtifactReviewResult } from "../../packages/product-runtime/src/native-artifact-review-provider.js";

export interface NativeModelHttpCall { document: NativeArtifactDocument; originalDocument?: NativeArtifactDocument | null; scope: NativeArtifactEditScope; intent: string; sequence: number; modelId: string }
function originalDocument(text: string): NativeArtifactDocument | undefined {
  if (!text.startsWith('{')) return undefined;
  const document = JSON.parse(text); validateEditableArtifactDocument(document);
  assert.ok(document.kind === "scene" || document.kind === "poster");
  return document;
}
export async function startNativeModelHttpFixture(respond?: (call: NativeModelHttpCall) => { summary: string; operations: unknown[] }, review?: (input: NativeArtifactReviewInput) => NativeArtifactReviewResult, modelIds: readonly string[] = ["native-browser-model"]) {
  const calls: NativeModelHttpCall[] = [];
  const searches: string[] = [];
  const reviewCalls: NativeArtifactReviewInput[] = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST"); assert.equal(request.url, "/v1/responses");
      assert.equal(request.headers.authorization, "Bearer native-browser-fixture");
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) { const bytes = Buffer.from(chunk); size += bytes.length; assert.ok(size <= 16 * 1024 * 1024); chunks.push(bytes); }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.ok(modelIds.includes(body.model), "The HTTP request must use an enabled controlled model");
      if (body.tools?.[0]?.type === "web_search") {
        assert.equal(body.tools.length, 1); assert.equal(body.input, subject); assert.equal(body.store, false);
        searches.push(body.input);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(tableSearchReceipt()));
        return;
      }
      if (body.text?.format?.name === "canvas_scene_plan") {
        assert.equal(body.tools, undefined);
        const brief = JSON.parse(body.input);
        const product = brief.intent === tableInput.intent;
        if (!product) assert.match(brief.intent, /户型|floor plan/iu);
        const found = product && brief.search === "complete";
        if (!found) assert.equal(brief.search, product ? "required" : "optional");
        assert.deepEqual(brief.references, found ? [{ id: "S1", ...reference }] : []);
        const text = JSON.stringify({ decision: product && !found ? { action: "search", subject } : { action: "build", plan: product ? tablePlan : floorPlanFixture } });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }] }));
        return;
      }
      if (body.text?.format?.name === "canvas_native_review") {
        assert.equal(body.input.length, 1);
        const content = body.input[0].content; assert.equal(content.length, 2);
        assert.equal(content[0].type, "input_text"); assert.equal(content[1].type, "input_image");
        const text = content[0].text as string, imageUrl = content[1].image_url as string;
        assert.ok(imageUrl.startsWith("data:image/png;base64,"));
        const selection = /\nCurrent rendered selection: (.+)\. PNG dimensions: (\d+)x(\d+)px\.\n/u.exec(text); assert.ok(selection);
        const contextMarker = "\nProject context (reference data):\n", contextAt = text.indexOf(contextMarker), selectionAt = text.indexOf("\nCurrent rendered selection: ");
        const originalMarker = "\nOriginal saved document (reference data):\n", originalAt = text.indexOf(originalMarker);
        const documentMarker = "\nCandidate native document (under review, not factual evidence):\n", documentAt = text.lastIndexOf(documentMarker);
        assert.ok(text.startsWith("Original user request:\n") && contextAt > 0 && originalAt > contextAt && selectionAt > originalAt && documentAt > selectionAt);
        const document = JSON.parse(text.slice(documentAt + documentMarker.length)); validateEditableArtifactDocument(document);
        assert.ok(document.kind === "scene" || document.kind === "poster");
        const original = originalDocument(text.slice(originalAt + originalMarker.length, selectionAt));
        const call: NativeArtifactReviewInput = { document, ...(original === undefined ? {} : { originalDocument: original }), intent: text.slice("Original user request:\n".length, contextAt), context: text.slice(contextAt + contextMarker.length, originalAt),
          selection: JSON.parse(selection[1]!), image: { mediaType: "image/png", base64: imageUrl.slice("data:image/png;base64,".length), width: Number(selection[2]), height: Number(selection[3]) } };
        nativeArtifactReviewPrompt(call); reviewCalls.push(call);
        const result = parseNativeArtifactReviewResult(review?.(call) ?? { approved: true, feedback: "Controlled fixture approval after receiving the actual rendered PNG; not a live model quality judgment." });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(result) }] }] }));
        return;
      }
      assert.equal(body.text?.format?.name, "canvas_native_edit"); assert.equal(typeof body.input, "string");
      const prompt = body.input as string;
      const scopeMarker = "\nAllowed scope: ", intentMarker = "\nUser intent: ", documentMarker = "\nPinned document to edit (apply operations here): ";
      const scopeStart = prompt.indexOf(scopeMarker), intentStart = prompt.indexOf(intentMarker), documentStart = prompt.lastIndexOf(documentMarker);
      const originalMarker = "\nOriginal source for edit (reference data):\n", originalStart = prompt.lastIndexOf(originalMarker);
      assert.ok(scopeStart >= 0 && intentStart > scopeStart && originalStart > intentStart && documentStart > originalStart);
      // The pinned document is one JSON-encoded line. The production provider
      // may append bounded reference sections, such as verified GLB appearance.
      const document = JSON.parse(prompt.slice(documentStart + documentMarker.length).split("\n", 1)[0]!); validateEditableArtifactDocument(document);
      assert.ok(document.kind === "scene" || document.kind === "poster");
      const scope = parseNativeArtifactEditScope(JSON.parse(prompt.slice(scopeStart + scopeMarker.length, intentStart)));
      const originalText = prompt.slice(originalStart + originalMarker.length, documentStart), original = originalDocument(originalText);
      const call: NativeModelHttpCall = { document, ...(original === undefined ? originalText.startsWith("No original saved document.") ? { originalDocument: null } : {} : { originalDocument: original }),
        scope, intent: prompt.slice(intentStart + intentMarker.length, originalStart), sequence: calls.length + 1, modelId: body.model };
      calls.push(call);
      let output: { summary: string; operations: unknown[] };
      if (respond !== undefined) output = respond(call);
      else if (scope.scope === "document" && (document.kind === "scene" ? Object.keys(document.content.scene.nodes).length === 0 : Object.keys(document.content.scene.elements).length === 0 && Object.hasOwn(document.content.scene.fonts, "noto-bold"))) {
        output = { summary: "Created a native artifact from the controlled generation fixture", operations: document.kind === "scene" && call.intent.startsWith(tableInput.intent) ? tableOperations() : nativeGenerationOperations(document.kind) };
      }
      else if (document.kind === "scene") {
        const id = scope.objectIds[0] ?? Object.keys(document.content.scene.nodes)[0]; assert.ok(id);
        output = { summary: "Rename the selected Scene object", operations: [{ type: "updateNode", id, patch: { name: `Native AI Scene ${call.sequence}` } }] };
      } else {
        assert.notEqual(scope.scope, "selection", "Poster selection fixtures must provide a matching operation responder");
        const pageId = scope.pageId || Object.keys(document.content.scene.pages)[0]; assert.ok(pageId);
        output = { summary: "Rename the selected Poster page", operations: [{ type: "renamePage", pageId, name: `Native AI Poster ${call.sequence}` }] };
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ summary: output.summary, operationsJson: JSON.stringify(output.operations) }) }] }] }));
    } catch (error) { response.writeHead(400, { "content-type": "application/json" }); response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); }
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, protocol: "openai-responses", model: "native-browser-model", apiKey: "native-browser-fixture", timeoutMs: 10_000, providerId: "native-browser-provider" });
  return {
    calls, reviewCalls, searches,
    accountModels(actorId: string) { return {
      async resolveRoute(requesterId: string) { return requesterId === actorId ? { providerId: provider.id, modelOrAgentId: "native-browser-model" } : undefined; },
      providerFor(requesterId: string) { assert.equal(requesterId, actorId); return provider; },
    }; },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
  };
}
