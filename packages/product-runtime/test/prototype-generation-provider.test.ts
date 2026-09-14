import assert from "node:assert/strict";
import test from "node:test";
import type { PromptContextProjection } from "@societas/project-context";
import { renderUiPrototypeHtml, type UiPrototypeDocument } from "@societas/prototype-artifacts";

import { AerialPrototypeGenerationProvider, OpenAiPrototypeGenerationProvider, UI_SCHEMA, buildDocument } from "../src/prototype-generation-provider.js";
import { AccountPrototypeSemanticEditProvider } from "../src/account-prototype-semantic-edit-provider.js";
import { PERSISTED_ARTIFACT_EDIT_SCHEMA } from "../src/scoped-artifact-edit.js";
import { generatedExperienceFixture } from "./fixtures/ui-experience.js";
import { generationFailureDetails } from "../src/generation-failure.js";

function promptContext(): PromptContextProjection {
  return {
    contextRevisionId: "context-4",
    projectMemory: { revisionId: "context-4", revisionNumber: 4, excerpt: "Project goals\n- Keep evidence visible", characterCount: 37, sourceCharacterCount: 37, estimatedTokens: 10, truncated: false },
    artifactReferences: [],
    text: "PROJECT MEMORY @ revision context-4\nProject goals\n- Keep evidence visible",
    characterCount: 72,
    estimatedTokens: 18,
    truncated: false,
  };
}

function uiNode(overrides: Record<string, unknown>) {
  return {
    key: "node",
    type: "text",
    parentKey: null,
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    ...overrides,
  };
}

const artifact = {
  name: "Field Operations",
  preset: "web",
  experience: { ...generatedExperienceFixture().experience, flows: [{ name: "Inspect dispatch", entryPageKey: "control", completionPageKey: "detail" }] },
  pages: [
    {
      key: "control",
      name: "Control Room",
      width: 1280,
      height: 800,
      nodes: [
        uiNode({ key: "root", type: "container", width: 1280, height: 800, layout: "vertical", fill: "#F7F3EA", gap: 20, padding: 48 }),
        uiNode({ key: "hero", parentKey: "root", x: 48, y: 64, width: 760, height: 80, text: "Coordinate every field team", fontSize: 52, color: "#1F252B" }),
        uiNode({ key: "copy", parentKey: "root", x: 48, y: 172, width: 640, height: 70, text: "Prioritize dispatches and protect response time.", fontSize: 20, color: "#65707A" }),
        uiNode({ key: "action", type: "button", parentKey: "root", x: 48, y: 280, width: 220, height: 52, label: "Open dispatch", navigateToPageKey: "detail" }),
      ],
    },
    {
      key: "detail",
      name: "Dispatch Detail",
      width: 1280,
      height: 800,
      nodes: [
        uiNode({ key: "root", type: "container", width: 1280, height: 800, layout: "vertical", fill: "#FFFFFF", gap: 0, padding: 40 }),
        uiNode({ key: "heading", parentKey: "root", x: 40, y: 40, width: 600, height: 64, text: "Dispatch detail", fontSize: 40, color: "#1F252B" }),
        uiNode({ key: "copy", parentKey: "root", x: 40, y: 104, width: 600, height: 32, text: "Review the incident timeline and assigned responders.", fontSize: 18, color: "#65707A" }),
        uiNode({ key: "search", type: "input", parentKey: "root", x: 40, y: 140, width: 420, height: 48, placeholder: "Incident name", label: "Search incidents", inputType: "search", fieldName: "incidentSearch" }),
      ],
    },
  ],
};

function manyPageArtifact(pageCount: number) {
  const value = structuredClone(artifact);
  const pageKeys = Array.from({ length: pageCount }, (_, index) => `page-${index + 1}`);
  value.experience.flows = [{ name: "Read website", entryPageKey: pageKeys[0]!, completionPageKey: pageKeys.at(-1)! }];
  value.pages = pageKeys.map((key, index) => {
    const page = structuredClone(artifact.pages[0]!);
    page.key = key;
    page.name = `Page ${index + 1}`;
    const action = page.nodes.find((node) => node.key === "action") as Record<string, unknown> | undefined;
    if (action !== undefined) action["navigateToPageKey"] = pageKeys[(index + 1) % pageKeys.length];
    return page;
  });
  return value;
}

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

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} keeps strict creation and non-strict canonical account edits with bounded repair`, async () => {
    const requests: Record<string, unknown>[] = [];
    let phase: "create" | "repair" | "reject" = "create";
    let editAttempts = 0;
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: "https://openai.example.test/v1", model: "gpt-5.4-mini", timeoutMs: 5_000, protocol,
      fetchImpl: async (url, init) => {
        assert.equal(String(url), `https://openai.example.test/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        const format = protocol === "openai-responses"
          ? (body["text"] as { format: Record<string, unknown> }).format
          : (body["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
        assert.equal(format["strict"], phase === "create");
        assert.deepEqual(format["schema"], phase === "create" ? UI_SCHEMA : PERSISTED_ARTIFACT_EDIT_SCHEMA);
        let value: unknown = generatedExperienceFixture();
        if (phase !== "create") {
          const edited = structuredClone(candidate);
          if (phase === "repair" && editAttempts++ === 0) edited.pages[edited.pageOrder[1]!]!.name = "Out-of-scope page rename";
          if (phase === "reject") edited.prototypeId = "foreign-artifact";
          value = edited;
        }
        return Response.json(protocol === "openai-responses"
          ? { output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }] }
          : { choices: [{ message: { content: JSON.stringify(value) } }] });
      },
    });
    const input = { kind: "web" as const, prototypeId: "structured-edit", intent: "Book a community session", now: "2026-09-13T00:00:00.000Z" };
    const created = await provider.generate(input);
    assert.equal(created.document.kind, "ui");
    const original = created.document;
    original.sourceFiles = [{ path: "README.md", content: "Preserve the user source.\n" }];
    const pageId = original.pageOrder[0]!;
    const title = Object.values(original.pages[pageId]!.nodes).find((node) => node.type === "text")!;
    const candidate: UiPrototypeDocument = structuredClone(original);
    const changed = candidate.pages[pageId]!.nodes[title.id]!;
    assert.equal(changed.type, "text");
    changed.text = "Community starts here";
    delete candidate.sourceFiles;
    const account = new AccountPrototypeSemanticEditProvider(provider);
    const edit = { document: original, scope: "selection" as const, pageId, semanticObjectIds: [title.id], intent: "Rename the selected heading", now: input.now };
    phase = "repair";
    const result = await account.edit(edit);
    assert.equal(requests.length, 3);
    const repairPrompt = protocol === "openai-responses" ? requests[2]!["input"] : (requests[2]!["messages"] as { content: string }[]).at(-1)!.content;
    assert.match(String(repairPrompt), /outside the edit scope/u);
    assert.equal(result.document.kind, "ui");
    assert.deepEqual(result.document.experience, original.experience);
    assert.deepEqual(result.document.pageOrder, original.pageOrder);
    assert.deepEqual(result.document.pages[original.pageOrder[1]!], original.pages[original.pageOrder[1]!]);
    assert.deepEqual(result.document.sourceFiles, original.sourceFiles);
    assert.deepEqual(result.previewRefs, [title.id]);
    phase = "reject";
    await assert.rejects(account.edit(edit), (error: unknown) => {
      const details = generationFailureDetails(error);
      assert.equal(details.code, "generation_artifact_invalid");
      assert.equal(details.diagnostic?.stage, "artifact_validation");
      assert.equal(details.diagnostic?.attempt, 2);
      return true;
    });
    assert.equal(requests.length, 5, "Repeated invalid canonical output stops after the existing single repair.");
    const identityRepairPrompt = protocol === "openai-responses" ? requests[4]!["input"] : (requests[4]!["messages"] as { content: string }[]).at(-1)!.content;
    assert.match(String(identityRepairPrompt), /artifact identity/u);
  });
}

test("generated UI uses page-absolute child positions and rejects parent-relative overlap", () => {
  const value = structuredClone(artifact);
  const root = value.pages[0]!.nodes[0]!;
  Object.assign(root, { x: 40, y: 40, width: 1200, height: 720 });
  const child = value.pages[0]!.nodes[1]!;
  child.x = 0;
  const input = { kind: "web" as const, prototypeId: "absolute-ui", intent: "A clear dashboard", now: "2026-09-13T00:00:00.000Z" };
  assert.throws(() => buildDocument(value, input), /page-absolute coordinates/);
  child.x = 48;
  assert.equal(buildDocument(value, input).kind, "ui");
});

test("generated UI rejects the clipped multiword status observed in real preview", () => {
  const value = structuredClone(artifact);
  value.experience.layout = "fixed";
  Object.assign(value.pages[0]!.nodes[2]!, { text: "On track for the next review", fontSize: 24, width: 240, height: 34 });
  const input = { kind: "web" as const, prototypeId: "text-fit-ui", intent: "A clear dashboard on a fixed artboard", now: "2026-09-13T00:00:00.000Z" };
  assert.throws(() => buildDocument(value, input), /too small for its content/);
  value.pages[0]!.nodes[2]!.height = 72;
  assert.equal(buildDocument(value, input).kind, "ui");
});

test("responsive generated text can grow beyond its unused authored height", () => {
  const value = structuredClone(artifact);
  Object.assign(value.pages[0]!.nodes[2]!, { text: "On track for the next review", fontSize: 24, width: 240, height: 34 });
  const document = buildDocument(value, { kind: "web", prototypeId: "responsive-text-fit", intent: "A clear dashboard", now: "2026-09-13T00:00:00.000Z" });
  assert.equal(document.kind, "ui");
  const html = renderUiPrototypeHtml(document, { mode: "print" });
  assert.match(html, /deliverable-responsive/u);
  const styles = /class="deliverable-node text" style="([^"]*)" data-node-id="responsive-text-fit:page:1:node:3"/u.exec(html)?.[1];
  assert.ok(styles, "The shared renderer must include the generated status text.");
  assert.doesNotMatch(styles, /(?:^|;)height:/u, "Responsive text uses its content height, not the authored fixed box.");
});

test("fixed generated text uses its authored line height before accepting a box", () => {
  const value = structuredClone(artifact);
  value.experience.layout = "fixed";
  Object.assign(value.pages[0]!.nodes[2]!, { text: "First line\nSecond line", fontSize: 20, height: 60, presentation: { lineHeight: 3 } });
  value.pages[0]!.nodes[3]!.y = 320;
  const input = { kind: "web" as const, prototypeId: "fixed-line-height", intent: "A dashboard on a fixed artboard", now: "2026-09-13T00:00:00.000Z" };
  assert.throws(() => buildDocument(value, input), /too small for its content/u);
  value.pages[0]!.nodes[2]!.height = 120;
  const document = buildDocument(value, input);
  assert.equal(document.kind, "ui");
  assert.match(renderUiPrototypeHtml(document, { mode: "print" }), /line-height:3/u);
});

test("Aerial provider calls the local Responses API and closes output into a UI artifact", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedInit = init;
    return new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify(artifact) }] }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1/",
    apiKeyFile: "C:\\secrets\\aerial-key",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl,
    readApiKey: async () => "test-api-key\n",
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-1",
    intent: "Coordinate field operations",
    modelId: "gpt-5.4-variant",
    promptContext: promptContext(),
    now: "2026-07-19T00:00:00.000Z",
  });

  assert.equal(requestedUrl, "http://127.0.0.1:18181/v1/responses");
  assert.equal(new Headers(requestedInit?.headers).get("authorization"), "Bearer test-api-key");
  const body = JSON.parse(String(requestedInit?.body)) as Record<string, unknown>;
  assert.equal(body["model"], "gpt-5.4-variant");
  assert.match(String(body["instructions"]), /complete editable Prototype graphs/);
  assert.deepEqual(body["reasoning"], { effort: "low" });
  assert.equal(body["max_output_tokens"], undefined);
  const uiSchema = (body["text"] as { format: { schema: Record<string, unknown> } }).format.schema;
  const uiSchemaProperties = uiSchema["properties"] as Record<string, Record<string, unknown>>;
  assert.equal(uiSchemaProperties["pages"]?.["maxItems"], undefined);
  assert.equal(uiSchemaProperties["pageOrderKeys"], undefined);
  const pageSchema = uiSchemaProperties["pages"]?.["items"] as { properties: Record<string, unknown> };
  assert.equal(pageSchema.properties["rootNodeKeys"], undefined);
  const nodeSchema = (pageSchema.properties["nodes"] as { items: { anyOf: Array<{ properties: Record<string, unknown> }> } }).items;
  assert.equal(nodeSchema.anyOf[0]?.properties["childKeys"], undefined);
  assert.match(String(body["input"]), /PROJECT MEMORY @ revision context-4/u);
  assert.match(String(body["input"]), /Keep evidence visible/u);
  assert.equal(result.providerId, "aerial-local");
  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") throw new Error("expected UI document");
  assert.equal(result.document.name, "Field Operations");
  assert.equal(result.document.pageOrder.length, 2);
  const firstPage = result.document.pages[result.document.pageOrder[0]!];
  assert.equal(firstPage?.name, "Control Room");
  assert.equal(Object.keys(firstPage?.nodes ?? {}).length, 4);
  const root = firstPage?.nodes["prototype-1:page:1:node:1"];
  const action = firstPage?.nodes["prototype-1:page:1:node:4"];
  assert.equal(root?.type === "container" ? root.childIds.length : undefined, 3);
  assert.equal(action?.type === "button" ? action.label : undefined, "Open dispatch");
  assert.equal(action?.type === "button" ? action.navigateToPageId : undefined, "prototype-1:page:2");
});

test("Aerial provider repairs meaningless self-navigation instead of accepting a dead generated button", async () => {
  let calls = 0;
  const selfNavigatingArtifact = structuredClone(artifact);
  (selfNavigatingArtifact.pages[0]!.nodes[3]! as Record<string, unknown>)["navigateToPageKey"] = "control";
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async () => new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify(++calls === 1 ? selfNavigatingArtifact : artifact) }] }],
    }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-self-navigation",
    intent: "Coordinate field operations",
    now: "2026-09-04T00:00:00.000Z",
  });

  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") throw new Error("expected UI document");
  const firstPage = result.document.pages[result.document.pageOrder[0]!];
  const action = firstPage?.nodes["prototype-self-navigation:page:1:node:4"];
  assert.equal(calls, 2);
  assert.equal(action?.type === "button" ? action.navigateToPageId : undefined, "prototype-self-navigation:page:2");
});

test("OpenAI-compatible provider supports keyless local Chat Completions", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  const provider = new OpenAiPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:11434/v1/",
    model: "local-canvas-model",
    timeoutMs: 5_000,
    protocol: "openai-chat-completions",
    fetchImpl: (async (input, init) => {
      requestedUrl = String(input);
      requestedInit = init;
      return new Response(JSON.stringify({
        choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(artifact)}\n\`\`\`` } }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-local-chat",
    intent: "Coordinate field operations",
    now: "2026-08-13T00:00:00.000Z",
  });

  assert.equal(requestedUrl, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(new Headers(requestedInit?.headers).has("authorization"), false);
  const body = JSON.parse(String(requestedInit?.body)) as Record<string, unknown>;
  assert.equal(body["model"], "local-canvas-model");
  assert.equal(body["max_completion_tokens"], undefined);
  assert.equal(body["max_tokens"], undefined);
  const responseFormat = body["response_format"] as { type: string; json_schema: Record<string, unknown> };
  assert.equal(responseFormat.type, "json_schema");
  assert.deepEqual(Object.keys(responseFormat.json_schema).sort(), ["name", "schema", "strict"]);
  assert.equal(responseFormat.json_schema["name"], "canvas_ui_artifact");
  assert.equal(result.document.kind, "ui");
  assert.equal(result.providerId, "openai-chat-completions");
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

test("Aerial provider asks the model to repair an invalid graph before closing it", async () => {
  let calls = 0;
  let repairInput = "";
  const invalidArtifact = structuredClone(artifact);
  (invalidArtifact.pages[0]!.nodes[1]! as Record<string, unknown>)["parentKey"] = "missing-node";
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (calls === 2) repairInput = String(body["input"]);
      const value = calls === 1 ? invalidArtifact : artifact;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-repair",
    intent: "Coordinate field operations",
    now: "2026-07-19T00:00:00.000Z",
  });

  assert.equal(calls, 2);
  assert.match(repairInput, /Return the entire corrected graph, not a patch/);
  assert.match(repairInput, /references unknown key missing-node/);
  assert.equal(result.document.kind, "ui");
});

test("Aerial provider derives redundant UI order and hierarchy instead of rejecting drift", async () => {
  let calls = 0;
  const redundantDrift = structuredClone(artifact);
  (redundantDrift as unknown as Record<string, unknown>)["pageOrderKeys"] = ["detail"];
  (redundantDrift.pages[0]! as unknown as Record<string, unknown>)["rootNodeKeys"] = ["missing-root"];
  (redundantDrift.pages[0]!.nodes[0]! as Record<string, unknown>)["childKeys"] = ["missing-child"];
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async () => {
      calls += 1;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(redundantDrift) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-derived-structure",
    intent: "Coordinate field operations",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(calls, 1);
  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") throw new Error("expected UI document");
  assert.equal(result.document.pageOrder.length, 2);
  const firstPage = result.document.pages[result.document.pageOrder[0]!];
  assert.equal(firstPage?.rootNodeIds.length, 1);
  const root = firstPage?.nodes[firstPage.rootNodeIds[0]!];
  assert.equal(root?.type === "container" ? root.childIds.length : undefined, 3);
});

test("Aerial provider accepts UI artifacts without a product page-count cap", async () => {
  let requestedSchema: Record<string, unknown> | undefined;
  const unboundedArtifact = manyPageArtifact(12);
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { text?: { format?: { schema?: Record<string, unknown> } } };
      requestedSchema = body.text?.format?.schema;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(unboundedArtifact) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({
    kind: "web",
    prototypeId: "prototype-many-pages",
    intent: "Create a twelve-page website",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(result.document.kind, "ui");
  if (result.document.kind !== "ui") throw new Error("expected UI document");
  assert.equal(result.document.pageOrder.length, 12);
  const properties = requestedSchema?.["properties"] as Record<string, Record<string, unknown>>;
  assert.equal(properties["pages"]?.["maxItems"], undefined);
});

test("Aerial provider repairs UI nodes that extend beyond the page", async () => {
  let calls = 0;
  let repairInput = "";
  const invalidArtifact = structuredClone(artifact);
  (invalidArtifact.pages[0]!.nodes[1]! as Record<string, unknown>)["x"] = 1_250;
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (calls === 2) repairInput = String(body["input"]);
      const value = calls === 1 ? invalidArtifact : artifact;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await provider.generate({
    kind: "web",
    prototypeId: "prototype-bounds-repair",
    intent: "Coordinate field operations",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(calls, 2);
  assert.match(repairInput, /must stay inside its page/u);
});

test("Aerial provider repairs UI pages with unusable dimensions", async () => {
  let calls = 0;
  let repairInput = "";
  const invalidArtifact = structuredClone(artifact);
  invalidArtifact.pages[0]!.width = 2_400;
  (invalidArtifact.pages[0]!.nodes[0]! as Record<string, unknown>)["width"] = 2_400;
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (calls === 2) repairInput = String(body["input"]);
      const value = calls === 1 ? invalidArtifact : artifact;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await provider.generate({
    kind: "web",
    prototypeId: "prototype-page-size-repair",
    intent: "Coordinate field operations",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(calls, 2);
  assert.match(repairInput, /dimensions must be between/u);
});

test("Aerial provider repairs UI pages without enough foreground content", async () => {
  let calls = 0;
  let repairInput = "";
  const invalidArtifact = structuredClone(artifact);
  const firstPage = invalidArtifact.pages[0]!;
  firstPage.nodes = firstPage.nodes.slice(0, 3);
  firstPage.nodes.push(uiNode({
    key: "background",
    type: "container",
    parentKey: null,
    width: 1_280,
    height: 800,
    layout: "free",
    fill: "#FFFFFF",
    gap: 0,
    padding: 0,
  }));
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (calls === 2) repairInput = String(body["input"]);
      const value = calls === 1 ? invalidArtifact : artifact;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await provider.generate({
    kind: "web",
    prototypeId: "prototype-density-repair",
    intent: "Coordinate field operations",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(calls, 2);
  assert.match(repairInput, /at least 3 foreground nodes/u);
});

test("Aerial provider repairs image placeholders that dominate a UI page", async () => {
  let calls = 0;
  let repairInput = "";
  const invalidArtifact = structuredClone(artifact);
  const firstPage = invalidArtifact.pages[0]!;
  firstPage.nodes.push(uiNode({
    key: "oversized-image",
    type: "image",
    parentKey: "root",
    x: 40,
    y: 40,
    width: 1_150,
    height: 650,
    alt: "Auction catalogue photography",
  }));
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (calls === 2) repairInput = String(body["input"]);
      const value = calls === 1 ? invalidArtifact : artifact;
      return new Response(JSON.stringify({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await provider.generate({
    kind: "web",
    prototypeId: "prototype-image-repair",
    intent: "Create an auction marketplace",
    now: "2026-09-05T00:00:00.000Z",
  });

  assert.equal(calls, 2);
  assert.match(repairInput, /image area is too large/u);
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
