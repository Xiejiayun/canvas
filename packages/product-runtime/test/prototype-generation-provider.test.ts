import assert from "node:assert/strict";
import test from "node:test";
import { createUiReferencePrototype } from "@societas/prototype-artifacts";
import { AerialPrototypeGenerationProvider, OpenAiPrototypeGenerationProvider, HTML_APP_SCHEMA, buildDocument, prototypeGenerationRequest, prototypeGenerationSchema, deterministicPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { AccountPrototypeSemanticEditProvider } from "../src/account-prototype-semantic-edit-provider.js";
import { HTML_ARTIFACT_EDIT_SCHEMA } from "../src/scoped-artifact-edit.js";
import { generationFailureDetails } from "../src/generation-failure.js";
import { htmlAppResponse, htmlAppDocument } from "./fixtures/html-app.js";

const input = { kind: "web" as const, prototypeId: "native-app", intent: "Build a distinctive community booking App", now: "2026-09-14T00:00:00.000Z" };
function response(protocol: string, value: unknown) {
  const content = JSON.stringify(value);
  return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: content }] }] } : { choices: [{ message: { content } }] });
}

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} creates native source for both presets and includes full source references`, async () => {
    for (const preset of ["web", "mobile"] as const) {
      const source = htmlAppResponse(preset);
      const requests: Record<string, unknown>[] = [];
      const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), `http://model.test/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
          assert.equal(new Headers(init?.headers).has("authorization"), false);
          requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return response(protocol, source);
        },
      });
      const reference = htmlAppDocument("design-reference");
      const result = await provider.generate({ ...input, kind: preset, referenceDocuments: [{ name: "Existing brand", document: reference }] });
      assert.equal(requests.length, 1);
      const request = requests[0]!;
      const format = protocol === "openai-responses" ? (request["text"] as { format: Record<string, unknown> }).format : (request["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
      assert.deepEqual(format["schema"], HTML_APP_SCHEMA);
      assert.equal(format["strict"], true);
      assert.equal(format["name"], "canvas_html_app");
      const prompt = protocol === "openai-responses" ? String(request["input"]) : (request["messages"] as { content: string }[])[1]!.content;
      assert.match(prompt, /native HTML\/CSS\/JavaScript/);
      assert.ok(prompt.includes(JSON.stringify(reference.files[2]!.content)));
      assert.match(prompt, /design-reference/);
      assert.equal(result.document.kind, "html");
      if (result.document.kind !== "html") throw new Error("Expected native App");
      assert.deepEqual(result.document.files, source.files);
      assert.equal(result.document.entrypoint, source.entrypoint);
      assert.deepEqual(result.document.defaultViewport, source.defaultViewport);
      assert.equal(result.document.prototypeId, input.prototypeId);
    }
  });

  test(`${protocol} repairs unresolved local dependencies within the bounded loop`, async () => {
    const source = htmlAppResponse();
    const invalid = { ...source, files: source.files.filter((file) => file.path !== "styles.css") };
    const requests: string[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => { requests.push(String(init?.body)); return response(protocol, requests.length === 1 ? invalid : source); },
    });
    const result = await provider.generate(input);
    assert.equal(result.document.kind, "html");
    assert.equal(requests.length, 2);
    assert.match(requests[1]!, /styles.css/);
    assert.match(requests[1]!, /Validation error/);
  });

  test(`${protocol} edits canonical HTML files with exact input, identity and sidecar preservation`, async () => {
    const original = { ...htmlAppDocument(input.prototypeId, input.now), sourceFiles: [{ path: "notes.md", content: "Keep this note exactly.\n" }] };
    const candidate = structuredClone(original);
    candidate.files[1]!.content += "\nbutton { border-radius: 12px; }\n";
    const invalid = { ...candidate, prototypeId: "renamed" };
    const requests: Record<string, unknown>[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => { requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>); return response(protocol, requests.length === 1 ? invalid : candidate); },
    });
    const result = await new AccountPrototypeSemanticEditProvider(provider).edit({ document: original, scope: "prototype", semanticObjectIds: [], intent: "Round the booking button", now: input.now });
    assert.equal(requests.length, 2);
    const request = requests[0]!;
    const format = protocol === "openai-responses" ? (request["text"] as { format: Record<string, unknown> }).format : (request["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
    assert.equal(format["strict"], false);
    assert.deepEqual(format["schema"], HTML_ARTIFACT_EDIT_SCHEMA);
    assert.doesNotMatch(JSON.stringify(format["schema"]), /"nodes"|"pageOrder"/);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("Expected native App");
    assert.deepEqual(result.document.files, candidate.files);
    assert.deepEqual(result.document.sourceFiles, original.sourceFiles);
    assert.equal(result.document.createdAt, original.createdAt);
    const prompt = prototypeGenerationRequest({ ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
    assert.ok(prompt.includes(JSON.stringify(original.files[2]!.content)));
  });

  test(`${protocol} preserves existing node UI representation when editing`, async () => {
    const original = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "existing-ui", now: input.now });
    const candidate = structuredClone(original); candidate.name += " revised";
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000, fetchImpl: async () => response(protocol, candidate) });
    const result = await new AccountPrototypeSemanticEditProvider(provider).edit({ document: original, scope: "prototype", semanticObjectIds: [], intent: "Rename the App", now: input.now });
    assert.equal(result.document.kind, "ui");
    if (result.document.kind !== "ui") throw new Error("Expected legacy UI");
    assert.deepEqual(result.document.pages, original.pages);
    assert.deepEqual(result.document.experience, original.experience);
  });
}

test("native generation fails closed on old node graphs instead of returning a legacy template", async () => {
  assert.deepEqual(prototypeGenerationSchema(input), HTML_APP_SCHEMA);
  assert.throws(() => buildDocument({ name: "Legacy", preset: "web", pages: [] }, input), /HTML|node graph/);
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000, fetchImpl: async () => { calls++; return response("openai-responses", { name: "Legacy", preset: "web", pages: [] }); } });
  await assert.rejects(provider.generate(input), { code: "generation_artifact_invalid" });
  assert.equal(calls, 2);
});

test("deterministic new Web and Mobile creation also uses native HTML", async () => {
  for (const kind of ["web", "mobile"] as const) assert.equal((await deterministicPrototypeGenerationProvider.generate({ ...input, kind })).document.kind, "html");
});

test("OpenAI generation outlives saved timeouts and honors cancellation without leaking its reason", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  context.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("Generation timed out")), milliseconds);
    return controller.signal;
  });
  const controller = new AbortController();
  let requested!: () => void;
  const waiting = new Promise<void>((resolve) => { requested = resolve; });
  let requestSignal: AbortSignal | null | undefined;
  const provider = new OpenAiPrototypeGenerationProvider({
    baseUrl: "https://openai.example.test/v1", model: "test-model", protocol: "openai-responses", timeoutMs: 180_000,
    fetchImpl: async (_url, init) => {
      requestSignal = init?.signal;
      requested();
      return new Promise<Response>((_resolve, reject) => { requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true }); });
    },
  });
  let settled = false;
  const generation = provider.generate({ kind: "web", prototypeId: "long-generation", intent: "Create a dispatch application", now: "2026-09-14T00:00:00.000Z", signal: controller.signal });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(generation, (error: unknown) => {
    const failure = generationFailureDetails(error);
    assert.equal(failure.code, "generation_cancelled");
    assert.equal(failure.diagnostic?.timeoutMs, undefined);
    assert.doesNotMatch(JSON.stringify(failure), /private-cancellation-reason/);
    return true;
  });
  await waiting;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(requestSignal, controller.signal);
  controller.abort(new Error("private-cancellation-reason"));
  await rejected;
});


test("Aerial provider fails closed on an upstream error", async () => {
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await assert.rejects(() => provider.generate({
    kind: "architecture",
    prototypeId: "prototype-2",
    intent: "Design a reliable API",
    now: "2026-07-19T00:00:00.000Z",
  }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_upstream_rejected");
    assert.equal(details.diagnostic?.httpStatus, 503);
    assert.equal(details.diagnostic?.stage, "request");
    assert.equal(details.diagnostic?.attempt, 1);
    return true;
  });
});


test("Aerial provider lets the LLM choose a supported Diagram type in generic Diagram mode", async () => {
  const diagram = {
    name: "Checkout Controller Internal Structure",
    diagramType: "composite-structure",
    nodeOrderKeys: ["controller", "order", "payment"],
    nodes: [
      { key: "controller", type: "service", label: "CheckoutController", x: 80, y: 80, width: 200, height: 90 },
      { key: "order", type: "box", label: "order: OrderPart", x: 360, y: 80, width: 180, height: 90 },
      { key: "payment", type: "box", label: "payment: PaymentPart", x: 360, y: 260, width: 180, height: 90 },
    ],
    edgeOrderKeys: ["order-port", "payment-port"],
    edges: [
      { key: "order-port", sourceNodeKey: "controller", targetNodeKey: "order", kind: "association", label: "delegates" },
      { key: "payment-port", sourceNodeKey: "controller", targetNodeKey: "payment", kind: "association", label: "pay port" },
    ],
  };
  let requestedSchema: Record<string, unknown> | undefined;
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { text?: { format?: { schema?: Record<string, unknown> } } };
      requestedSchema = body.text?.format?.schema;
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(diagram) }] }] }), { status: 200 });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({ kind: "diagram", prototypeId: "prototype-composite", intent: "Model checkout internals", now: "2026-07-22T00:00:00.000Z" });

  assert.equal(result.document.kind, "diagram");
  if (result.document.kind !== "diagram") throw new Error("expected Diagram document");
  assert.equal(result.document.diagramType, "composite-structure");
  const properties = requestedSchema?.["properties"] as Record<string, { enum?: string[] }>;
  assert.ok(properties["diagramType"]?.enum?.includes("communication"));
  assert.ok(properties["diagramType"]?.enum?.includes("composite-structure"));
});
