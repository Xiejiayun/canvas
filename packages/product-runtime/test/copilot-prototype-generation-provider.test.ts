import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";

import type { CopilotClientOptions, SessionConfig, ToolInvocation } from "@github/copilot-sdk";

import {
  CopilotPrototypeGenerationProvider,
  listCopilotModels,
  testCopilotConnection,
  type CopilotSdkClient,
  type CopilotSdkSession,
} from "../src/copilot-prototype-generation-provider.js";
import type { PrototypeGenerationInput } from "../src/prototype-generation-provider.js";
import { generatedExperienceFixture } from "./fixtures/ui-experience.js";

const input: PrototypeGenerationInput = {
  kind: "architecture",
  prototypeId: "copilot-artifact",
  intent: "Show the browser, server, and database",
  now: "2026-09-13T00:00:00.000Z",
};

test("Copilot shares the responsive recipe, strict schema and actionable form quality repairs", async () => {
  const sdk = mockSdk();
  const fixture = generatedExperienceFixture();
  const invalid = structuredClone(fixture);
  (invalid.pages[1]!.nodes[2]! as Record<string, unknown>)["label"] = null;
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 1 ? invalid : fixture); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", intent: "Book a community session" });
  assert.match(JSON.stringify(sdk.configuration?.systemMessage), /browser simulations/);
  assert.match(JSON.stringify(sdk.configuration?.tools?.[0]?.parameters), /successPageKey/);
  assert.match(sdk.prompts[1]!, /accessible-label/);
  assert.equal(result.document.kind === "ui" ? result.document.experience?.brief.originalPrompt : undefined, "Book a community session");
  assert.equal(result.document.kind === "ui" ? result.document.experience?.flows[0]?.completionPageId : undefined, "copilot-artifact:page:3");
  await assertCleaned(sdk);
});
const artifact = {
  name: "Service architecture",
  diagramType: "architecture",
  nodes: ["browser", "server", "database"].map((key, index) => ({ key, type: "box", label: key, x: index * 240, y: 40, width: 180, height: 80 })),
  nodeOrderKeys: ["browser", "server", "database"],
  edges: [
    { key: "request", sourceNodeKey: "browser", targetNodeKey: "server", kind: "flow", label: "HTTPS" },
    { key: "query", sourceNodeKey: "server", targetNodeKey: "database", kind: "flow", label: "SQL" },
  ],
  edgeOrderKeys: ["request", "query"],
};

function assistant(content: string): Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>> {
  return { type: "assistant.message", data: { content } } as Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>>;
}

function mockSdk() {
  const calls: string[] = [];
  const prompts: string[] = [];
  let clientOptions: CopilotClientOptions | undefined;
  let configuration: SessionConfig | undefined;
  const session: CopilotSdkSession = {
    sessionId: "isolated-session",
    sendAndWait: async (message) => {
      calls.push("send");
      const prompt = typeof message === "string" ? message : message.prompt;
      prompts.push(prompt);
      return await state.onSend(prompt);
    },
    abort: async () => { calls.push("abort"); },
    disconnect: async () => { calls.push("disconnect"); },
  };
  const client: CopilotSdkClient = {
    start: async () => { calls.push("start"); },
    createSession: async (value) => { calls.push("create"); configuration = value; return session; },
    stop: async () => { calls.push("stop"); return []; },
    forceStop: async () => { calls.push("forceStop"); },
    deleteSession: async (sessionId) => { assert.equal(sessionId, session.sessionId); calls.push("delete"); },
    listModels: async () => { calls.push("models"); return []; },
  };
  const state = {
    calls,
    prompts,
    client,
    session,
    get clientOptions() { return clientOptions; },
    get configuration() { return configuration; },
    onSend: async (_prompt: string): Promise<Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>>> => undefined,
    createClient: (options: CopilotClientOptions) => { clientOptions = options; return client; },
    submit: async (value: unknown) => {
      const tool = configuration?.tools?.[0];
      assert.ok(tool?.handler);
      return await tool.handler(value, { sessionId: session.sessionId, toolName: tool.name, toolCallId: "submit-1", arguments: value } as ToolInvocation);
    },
  };
  return state;
}

function options(sdk: ReturnType<typeof mockSdk>) {
  return { tokenProvider: async () => "test-private-token", model: "test-model", timeoutMs: 2_000, createClient: sdk.createClient };
}

async function assertCleaned(sdk: ReturnType<typeof mockSdk>, expectedSession = true): Promise<void> {
  assert.ok(sdk.calls.includes("stop"));
  if (expectedSession) {
    assert.ok(sdk.calls.includes("disconnect"));
    assert.ok(sdk.calls.includes("delete"));
  }
  assert.ok(sdk.clientOptions?.baseDirectory);
  await assert.rejects(access(sdk.clientOptions.baseDirectory), { code: "ENOENT" });
}

test("Copilot submits a locally validated editable graph using only its terminal submission tool", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    await access(sdk.clientOptions!.baseDirectory!);
    assert.deepEqual(await sdk.submit(artifact), { resultType: "success", textResultForLlm: "Canvas artifact accepted." });
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, modelId: "test-model" });

  assert.equal(result.providerId, "github-copilot");
  assert.equal(result.document.kind, "diagram");
  if (result.document.kind !== "diagram") throw new Error("Expected diagram");
  assert.equal(result.document.nodeOrder.length, 3);
  assert.equal(result.document.edges[result.document.edgeOrder[0]!]!.sourceNodeId, "copilot-artifact:node:1");
  assert.equal(sdk.clientOptions?.mode, "empty");
  assert.equal(sdk.clientOptions?.gitHubToken, "test-private-token");
  assert.equal(sdk.clientOptions?.useLoggedInUser, false);
  assert.equal(sdk.clientOptions?.logLevel, "none");
  assert.equal(sdk.clientOptions?.env?.["GITHUB_TOKEN"], undefined);
  assert.equal(sdk.clientOptions?.env?.["GH_TOKEN"], undefined);
  assert.equal(sdk.clientOptions?.env?.["HOME"], sdk.clientOptions?.baseDirectory);
  assert.equal(sdk.configuration?.model, "test-model");
  assert.equal(sdk.configuration?.workingDirectory, sdk.clientOptions?.baseDirectory);
  assert.equal(sdk.configuration?.configDirectory, sdk.clientOptions?.baseDirectory);
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  assert.deepEqual(sdk.configuration?.availableTools, ["submit_canvas_artifact"]);
  assert.equal(sdk.configuration?.tools?.length, 1);
  assert.equal(sdk.configuration?.tools?.[0]?.skipPermission, true);
  assert.equal(sdk.configuration?.tools?.[0]?.isTerminal, true);
  assert.deepEqual(sdk.configuration?.mcpServers, {});
  assert.deepEqual(sdk.configuration?.skillDirectories, []);
  assert.deepEqual(sdk.configuration?.pluginDirectories, []);
  assert.deepEqual(sdk.configuration?.memory, { enabled: false });
  assert.match(sdk.prompts[0]!, /Show the browser, server, and database/);
  assert.deepEqual(sdk.calls, ["start", "create", "send", "disconnect", "delete", "stop"]);
  await assertCleaned(sdk);
});

test("Copilot rejects a conflicting explicit model before reading credentials or starting a client", async () => {
  const sdk = mockSdk();
  let readToken = false;
  const provider = new CopilotPrototypeGenerationProvider({
    ...options(sdk),
    tokenProvider: async () => { readToken = true; return "test-private-token"; },
  });
  await assert.rejects(provider.generate({ ...input, modelId: "another-model" }), /model selected in the connection settings/);
  assert.equal(readToken, false);
  assert.deepEqual(sdk.calls, []);
  assert.equal(sdk.clientOptions, undefined);
});

test("Copilot repairs an invalid reference exactly once using the same graph validator", async () => {
  const sdk = mockSdk();
  const invalid = structuredClone(artifact);
  invalid.edges[0]!.sourceNodeKey = "missing";
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 1 ? invalid : artifact); return undefined; };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);

  assert.equal(sdk.prompts.length, 2);
  assert.match(sdk.prompts[1]!, /Repair the complete editable graph/);
  assert.match(sdk.prompts[1]!, /references unknown key missing/);
  assert.match(sdk.prompts[1]!, /Previous graph:/);
  await assertCleaned(sdk);
});

test("Copilot applies UI layout quality validation before accepting a submission", async () => {
  const sdk = mockSdk();
  const ui = generatedExperienceFixture();
  const invalid = structuredClone(ui);
  invalid.pages[0]!.nodes[1]!.x = -10;
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 1 ? invalid : ui); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "ui");
  assert.match(sdk.prompts[1]!, /must stay inside its page/);
  assert.ok((sdk.configuration?.tools?.[0]?.parameters as Record<string, unknown>)["properties"]);
  await assertCleaned(sdk);
});

test("Copilot validates terminal JSON fallback rather than accepting arbitrary assistant text", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => assistant(`\`\`\`json\n${JSON.stringify(artifact)}\n\`\`\``);
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, "Service architecture");
  assert.equal(sdk.prompts.length, 1);
  await assertCleaned(sdk);
});

test("Copilot rejects repeatedly invalid documents and never returns a fixture", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit({ ...artifact, diagramType: "flowchart" }); return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), /valid editable artifact after one repair/);
  assert.equal(sdk.prompts.length, 2);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot rejects empty completion without an artifact", async () => {
  const sdk = mockSdk();
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), /valid editable artifact/);
  assert.equal(sdk.prompts.length, 2);
  await assertCleaned(sdk);
});

test("Copilot SDK failures never expose upstream credentials and still clean up", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { throw new Error("Authorization failed for test-private-token"); };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /GitHub Copilot request failed/);
    assert.doesNotMatch(error.message, /test-private-token/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot timeout aborts the active session and stops the owned client", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => new Promise(() => {});
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), timeoutMs: 100 }).generate(input), /timed out/);
  assert.ok(sdk.calls.includes("send"));
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot caller cancellation aborts work without exposing the caller's abort reason", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  sdk.onSend = async () => { controller.abort(new Error("test-private-token")); return new Promise(() => {}); };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal }), /request was cancelled/);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot does not read a token or start a client for an already cancelled request", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  controller.abort();
  let readToken = false;
  await assert.rejects(new CopilotPrototypeGenerationProvider({
    ...options(sdk), tokenProvider: async () => { readToken = true; return "token"; },
  }).generate({ ...input, signal: controller.signal }), /cancelled/);
  assert.equal(readToken, false);
  assert.deepEqual(sdk.calls, []);
});

test("Copilot cleans up startup failure and force stops after graceful shutdown failure", async () => {
  const sdk = mockSdk();
  sdk.client.start = async () => { throw new Error("test-private-token startup failed"); };
  sdk.client.stop = async () => { sdk.calls.push("stop"); return [new Error("stop failed")]; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), /request failed/);
  assert.ok(sdk.calls.includes("forceStop"));
  await assertCleaned(sdk, false);
});

test("Copilot disconnects a session that arrives after request timeout", async () => {
  const sdk = mockSdk();
  let finishCreate: ((session: CopilotSdkSession) => void) | undefined;
  sdk.client.createSession = async () => new Promise((resolveSession) => { finishCreate = resolveSession; });
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), timeoutMs: 100 }).generate(input), /timed out/);
  assert.ok(finishCreate);
  finishCreate(sdk.session);
  await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
  assert.ok(sdk.calls.includes("disconnect"));
  assert.ok(sdk.calls.includes("forceStop"));
  await assertCleaned(sdk, false);
});

test("Copilot model listing filters disabled models and releases the client", async () => {
  const sdk = mockSdk();
  sdk.client.listModels = async () => [
    { id: "allowed", name: "Allowed model", policy: { state: "enabled", terms: "" } },
    { id: "disabled", name: "Disabled model", policy: { state: "disabled", terms: "" } },
    { id: "unconfigured", name: "Unconfigured model", policy: { state: "unconfigured", terms: "" } },
    { id: "default", name: "Default model" },
  ] as Awaited<ReturnType<CopilotSdkClient["listModels"]>>;
  assert.deepEqual(await listCopilotModels(options(sdk)), [{ id: "allowed", name: "Allowed model" }, { id: "default", name: "Default model" }]);
  assert.equal(sdk.calls.includes("create"), false);
  await assertCleaned(sdk, false);
});

test("Copilot connection test performs no-tool inference and checks the exact response", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => assistant("CANVAS_COPILOT_OK");
  await testCopilotConnection(options(sdk));
  assert.deepEqual(sdk.configuration?.availableTools, []);
  assert.deepEqual(sdk.configuration?.tools, []);
  assert.equal(sdk.prompts.length, 1);
  await assertCleaned(sdk);

  const failed = mockSdk();
  failed.onSend = async () => assistant("The model is unavailable");
  await assert.rejects(testCopilotConnection(options(failed)), /expected response/);
  await assertCleaned(failed);
});

test("Copilot generation does not reuse a client, token, or temporary profile across calls", async () => {
  const first = mockSdk();
  const second = mockSdk();
  for (const sdk of [first, second]) sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  let count = 0;
  const provider = new CopilotPrototypeGenerationProvider({
    model: "model", timeoutMs: 2_000,
    tokenProvider: async () => `token-${++count}`,
    createClient: (configuration) => (configuration.gitHubToken === "token-1" ? first : second).createClient(configuration),
  });
  await Promise.all([provider.generate(input), provider.generate({ ...input, prototypeId: "second-artifact" })]);
  assert.equal(count, 2);
  assert.notEqual(first.clientOptions?.baseDirectory, second.clientOptions?.baseDirectory);
  await assertCleaned(first);
  await assertCleaned(second);
});
