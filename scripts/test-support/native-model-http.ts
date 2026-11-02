/** Authorized deterministic model fixture. The production provider still sends
 * and parses real HTTP, so browser acceptance can verify the whole candidate path. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseNativeArtifactEditScope, validateEditableArtifactDocument, type NativeArtifactDocument, type NativeArtifactEditScope } from "../../packages/editable-artifact-contracts/src/index.js";
import { OpenAiPrototypeGenerationProvider } from "../../packages/product-runtime/src/prototype-generation-provider.js";
import { nativeGenerationOperations } from "./native-generation.js";

export interface NativeModelHttpCall { document: NativeArtifactDocument; scope: NativeArtifactEditScope; intent: string; sequence: number }
export async function startNativeModelHttpFixture(respond?: (call: NativeModelHttpCall) => { summary: string; operations: unknown[] }) {
  const calls: NativeModelHttpCall[] = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST"); assert.equal(request.url, "/v1/responses");
      assert.equal(request.headers.authorization, "Bearer native-browser-fixture");
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) { const bytes = Buffer.from(chunk); size += bytes.length; assert.ok(size <= 2 * 1024 * 1024); chunks.push(bytes); }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(body.model, "native-browser-model"); assert.equal(typeof body.input, "string");
      const prompt = body.input as string;
      const scopeMarker = "\nAllowed scope: ", intentMarker = "\nUser intent: ", documentMarker = "\nPinned document: ";
      const scopeStart = prompt.indexOf(scopeMarker), intentStart = prompt.indexOf(intentMarker), documentStart = prompt.lastIndexOf(documentMarker);
      assert.ok(scopeStart >= 0 && intentStart > scopeStart && documentStart > intentStart);
      const document = JSON.parse(prompt.slice(documentStart + documentMarker.length)); validateEditableArtifactDocument(document);
      assert.ok(document.kind === "scene" || document.kind === "poster");
      const scope = parseNativeArtifactEditScope(JSON.parse(prompt.slice(scopeStart + scopeMarker.length, intentStart)));
      const call: NativeModelHttpCall = { document, scope, intent: prompt.slice(intentStart + intentMarker.length, documentStart), sequence: calls.length + 1 };
      calls.push(call);
      let output: { summary: string; operations: unknown[] };
      if (respond !== undefined) output = respond(call);
      else if (scope.scope === "document" && (document.kind === "scene" ? Object.keys(document.content.scene.nodes).length === 0 : Object.keys(document.content.scene.elements).length === 0 && Object.hasOwn(document.content.scene.fonts, "noto-bold"))) {
        output = { summary: "Created a native artifact from the controlled generation fixture", operations: nativeGenerationOperations(document.kind) };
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
    calls,
    accountModels(actorId: string) { return {
      async resolveRoute(requesterId: string) { return requesterId === actorId ? { providerId: provider.id, modelOrAgentId: "native-browser-model" } : undefined; },
      providerFor(requesterId: string) { assert.equal(requesterId, actorId); return provider; },
    }; },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
  };
}
