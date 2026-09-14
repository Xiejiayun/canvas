import assert from "node:assert/strict";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { CopilotClientOptions, SessionConfig, SessionEvent, SessionEventHandler, ToolInvocation } from "@github/copilot-sdk";

import {
  CopilotPrototypeGenerationProvider,
  listCopilotModels,
  testCopilotConnection,
  type CopilotSdkClient,
  type CopilotSdkSession,
} from "../src/copilot-prototype-generation-provider.js";
import { buildDocument, type PrototypeGenerationInput, type PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";
import { generatedExperienceFixture } from "./fixtures/ui-experience.js";
import { createCopilotShellTools, resolveCopilotShellTools, type CopilotShellToolsOptions } from "../src/copilot-shell-tools.js";
import { GenerationFailure, generationFailureDetails } from "../src/generation-failure.js";

const input: PrototypeGenerationInput = {
  kind: "architecture",
  prototypeId: "copilot-artifact",
  intent: "Show the browser, server, and database",
  now: "2026-09-13T00:00:00.000Z",
};

test("Copilot research plans retain the responsive recipe and bounded form quality repairs", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Research accessible booking patterns", kind: "web-search" }, { label: "Build the responsive booking flow", kind: "artifact" }];
  sdk.onTask = async () => { sdk.search(); };
  const snapshots: PrototypeGenerationProgress[] = [];
  let submissions = 0;
  const fixture = generatedExperienceFixture();
  const invalid = structuredClone(fixture);
  (invalid.pages[1]!.nodes[2]! as Record<string, unknown>)["label"] = null;
  sdk.onSend = async () => { await sdk.submit(++submissions === 1 ? invalid : fixture); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web", intent: "Book a community session", onProgress: (progress) => snapshots.push(progress) });
  assert.match(JSON.stringify(sdk.configuration?.systemMessage), /browser simulations/);
  assert.match(JSON.stringify(sdk.configuration?.tools?.[0]?.parameters), /successPageKey/);
  assert.equal(submissions, 2);
  assert.match(sdk.prompts.at(-1)!, /accessible-label/);
  assert.equal(result.document.kind === "ui" ? result.document.experience?.brief.originalPrompt : undefined, "Book a community session");
  assert.equal(result.document.kind === "ui" ? result.document.experience?.flows[0]?.completionPageId : undefined, "copilot-artifact:page:3");
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" }]);
  assert.deepEqual(snapshots.at(-1), result.progress);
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
  const handlers = new Set<SessionEventHandler>();
  const emit = (event: SessionEvent) => { for (const handler of handlers) handler(event); };
  const respond: CopilotSdkSession["sendAndWait"] = async (message) => {
      calls.push("send");
      const prompt = typeof message === "string" ? message : message.prompt;
      prompts.push(prompt);
      if (state.automatePlan && prompt.includes("Plan the request now.")) {
        await state.invoke("plan_canvas_tasks", { tasks: state.tasks });
        return undefined;
      }
      if (state.automatePlan && /Task kind: (analyze|web-search)/u.test(prompt)) {
        const taskId = /TODO (task-\d+)/u.exec(prompt)?.[1];
        await state.onTask(taskId!);
        await state.invoke("complete_canvas_task", { taskId, summary: "Established the components and their relationships." });
        return undefined;
      }
      return await state.onSend(prompt);
  };
  const session: CopilotSdkSession = {
    sessionId: "isolated-session",
    sendAndWait: respond,
    send: async (message) => {
      assert.equal(handlers.size, 1, "Subscribe before sending each generation turn");
      const response = await respond(typeof message === "string" ? { prompt: message } : message);
      if (response !== undefined) emit(response);
      emit({ id: "idle", timestamp: input.now, parentId: null, type: "session.idle", ephemeral: true, data: {} });
      return "message-id";
    },
    on: (handler) => { handlers.add(handler); return () => { handlers.delete(handler); }; },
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
    ping: async () => ({ message: "", timestamp: input.now }),
  };
  const state = {
    calls,
    prompts,
    client,
    session,
    emit,
    clearSessionListeners: () => handlers.clear(),
    get listenerCount() { return handlers.size; },
    automatePlan: true,
    tasks: [{ label: "Identify the browser, API, and database", kind: "analyze" }, { label: "Draw their request and data paths", kind: "artifact" }],
    onTask: async (_taskId: string) => { void _taskId; },
    get clientOptions() { return clientOptions; },
    get configuration() { return configuration; },
    onSend: async (_prompt: string): Promise<Awaited<ReturnType<CopilotSdkSession["sendAndWait"]>>> => { void _prompt; return undefined; },
    createClient: (options: CopilotClientOptions) => { clientOptions = options; return client; },
    invoke: async (name: string, value: unknown) => {
      const tool = configuration?.tools?.find((candidate) => candidate.name === name);
      assert.ok(tool?.handler);
      return await tool.handler(value, { sessionId: session.sessionId, toolName: tool.name, toolCallId: "submit-1", arguments: value } as ToolInvocation);
    },
    submit: async (value: unknown) => state.invoke("submit_canvas_artifact", value),
    search: (success = true, content = JSON.stringify({ text: { annotations: [{ url_citation: { title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" } }] } })) => {
      configuration?.onEvent?.({ id: "search-start", timestamp: input.now, parentId: null, type: "tool.execution_start", data: { toolCallId: "search-1", toolName: "web_search", mcpServerName: "github-mcp-server", mcpToolName: "web_search", arguments: { query: "GitHub Copilot" } } });
      configuration?.onEvent?.({ id: "search-complete", timestamp: input.now, parentId: "search-start", type: "tool.execution_complete", data: { toolCallId: "search-1", success, result: { content } } });
    },
  };
  return state;
}

function options(sdk: ReturnType<typeof mockSdk>) {
  return { tokenProvider: async () => "test-private-token", model: "test-model", timeoutMs: 2_000, createClient: sdk.createClient, createShellTools: (input: CopilotShellToolsOptions) => resolveCopilotShellTools({ ...input, environment: {} }, async () => false) };
}

async function assertCleaned(sdk: ReturnType<typeof mockSdk>, expectedSession = true): Promise<void> {
  assert.equal(sdk.listenerCount, 0);
  assert.ok(sdk.calls.includes("stop"));
  if (expectedSession) {
    assert.ok(sdk.calls.includes("disconnect"));
    assert.ok(sdk.calls.includes("delete"));
  }
  assert.ok(sdk.clientOptions?.baseDirectory);
  await assert.rejects(access(sdk.clientOptions.baseDirectory), { code: "ENOENT" });
}

for (const editing of [false, true]) test(`Copilot completes ${editing ? "a scoped file edit" : "file creation"} when production has no Docker or session pool`, async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Prepare the requested editable graph", kind: "workspace" }, { label: "Submit the validated graph", kind: "artifact" }];
  const original = buildDocument(artifact, input);
  if (original.kind !== "diagram") throw new Error("Diagram required");
  original.sourceFiles = [{ path: "architecture.txt", content: "Retain this source exactly." }];
  const selectedId = original.nodeOrder[0]!;
  const edited = structuredClone(original);
  edited.nodes[selectedId]!.label = "Updated browser";
  sdk.onSend = async (prompt) => {
    const configuration = sdk.configuration!;
    const available = configuration.availableTools as string[];
    const excluded = configuration.excludedTools as string[];
    assert.ok(available.includes("builtin:create"));
    assert.ok(available.includes("mcp:web_search"));
    assert.ok(excluded.includes("builtin:bash"));
    assert.ok(excluded.includes("builtin:powershell"));
    assert.ok(!configuration.tools?.some((tool) => tool.name.includes("bash")));
    assert.ok(!available.some((name) => name.includes("bash")));
    assert.match(JSON.stringify(configuration.systemMessage), /Terminal execution is unavailable/);
    assert.doesNotMatch(JSON.stringify(configuration.systemMessage), /shell uses isolated Linux Bash/iu);
    const skill = await readFile(join(configuration.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8");
    assert.doesNotMatch(skill, /canvas_\w*bash/);
    assert.match(skill, /Do not plan or claim terminal commands/);
    if (prompt.includes("Task kind: workspace")) {
      await writeFile(join(configuration.workingDirectory!, "artifact.json"), JSON.stringify(editing ? edited : artifact));
      if (!editing) await writeFile(join(configuration.workingDirectory!, "deliverables", "architecture.txt"), "Prepared without terminal execution.");
      configuration.onEvent?.({ id: "file-start", timestamp: input.now, parentId: null, type: "tool.execution_start", data: { toolCallId: "file-write", toolName: "create", arguments: { path: "artifact.json" } } });
      configuration.onEvent?.({ id: "file-end", timestamp: input.now, parentId: "file-start", type: "tool.execution_complete", data: { toolCallId: "file-write", success: true, result: { content: "File written." } } });
      assert.deepEqual(await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Prepared the editable graph and its source file." }), { resultType: "success", textResultForLlm: "Task result accepted. Wait for the application to start the next TODO." });
    } else {
      await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" });
      assert.deepEqual(await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }), { resultType: "success", textResultForLlm: "Canvas artifact accepted." });
    }
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: (options) => resolveCopilotShellTools({ ...options, environment: { PATH: "", NODE_ENV: "production" } }) }).generate({ ...input, ...(editing ? { artifactEdit: { document: original, scope: "selection" as const, semanticObjectIds: [selectedId] } } : {}) });
  assert.equal(result.document.prototypeId, input.prototypeId);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.deepEqual(result.document.sourceFiles, editing ? original.sourceFiles : [{ path: "architecture.txt", content: "Prepared without terminal execution." }]);
  if (editing) {
    assert.equal(result.document.kind === "diagram" ? result.document.nodes[selectedId]?.label : undefined, "Updated browser");
    assert.deepEqual(result.document.kind === "diagram" ? result.document.edges : undefined, original.edges);
  }
  await assertCleaned(sdk);
});

for (const backend of ["docker", "session-pool"] as const) test(`Copilot advertises terminal workflow when ${backend} is enabled`, async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    assert.ok((sdk.configuration?.availableTools as string[]).includes("canvas_bash"));
    assert.match(JSON.stringify(sdk.configuration?.systemMessage), /Shell uses isolated Linux Bash/);
    assert.match(await readFile(join(sdk.configuration!.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8"), /Use canvas_bash/);
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: (options) => resolveCopilotShellTools({ ...options, environment: backend === "docker" ? {} : { CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://pool.env.japaneast.azurecontainerapps.io" } }, async () => true) }).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
  await assertCleaned(sdk);
});

test("a failed Docker process launch does not discard an otherwise valid artifact", async () => {
  const sdk = mockSdk();
  sdk.onTask = async () => {
    const result = await sdk.invoke("canvas_bash", { command: "node --version" });
    assert.equal(typeof result === "object" && result !== null && "resultType" in result ? result.resultType : undefined, "failure");
  };
  sdk.onSend = async () => { assert.deepEqual(await sdk.submit(artifact), { resultType: "success", textResultForLlm: "Canvas artifact accepted." }); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider({ ...options(sdk), createShellTools: async (options) => createCopilotShellTools({ ...options, environment: { PATH: "" } }) }).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  await assertCleaned(sdk);
});

test("Copilot plans prompt-specific TODOs and executes them before submitting a validated graph", async () => {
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
  assert.equal(sdk.clientOptions?.env?.["HOME"], join(sdk.clientOptions!.baseDirectory!, "runtime"));
  assert.equal(sdk.configuration?.model, "test-model");
  assert.equal(sdk.configuration?.workingDirectory, join(sdk.clientOptions!.baseDirectory!, "workspace"));
  assert.equal(sdk.configuration?.configDirectory, join(sdk.clientOptions!.baseDirectory!, "runtime"));
  assert.equal(sdk.configuration?.enableConfigDiscovery, false);
  const available = sdk.configuration?.availableTools as string[];
  for (const name of ["submit_canvas_artifact", "plan_canvas_tasks", "complete_canvas_task", "mcp:web_search", "builtin:web_fetch", "builtin:view", "builtin:task", "builtin:ask_user", "submit_canvas_artifact_file"]) assert.ok(available.includes(name), name);
  assert.ok(sdk.configuration?.githubMcpToolConfig?.additionalTools?.includes("get_file_contents"));
  assert.ok(sdk.configuration?.tools?.some((tool) => tool.name === "validate_canvas_artifact"));
  assert.equal(sdk.configuration?.tools?.[0]?.skipPermission, true);
  assert.equal(sdk.configuration?.tools?.[0]?.isTerminal, true);
  assert.deepEqual(sdk.configuration?.mcpServers, {});
  assert.deepEqual(sdk.configuration?.skillDirectories, [join(sdk.clientOptions!.baseDirectory!, "skills")]);
  assert.equal(sdk.configuration?.enableSkills, true);
  assert.deepEqual(sdk.configuration?.pluginDirectories, []);
  assert.deepEqual(sdk.configuration?.memory, { enabled: false });
  assert.match(sdk.prompts[0]!, /Show the browser, server, and database/);
  assert.deepEqual(sdk.calls, ["start", "create", "send", "send", "send", "disconnect", "delete", "stop"]);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  await assertCleaned(sdk);
});

test("Copilot workspace guidance resolves seeded files while parent-session and root paths remain denied", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    const configuration = sdk.configuration!;
    const workspace = configuration.workingDirectory!;
    assert.equal(sdk.clientOptions?.workingDirectory, workspace);
    assert.equal(workspace, join(sdk.clientOptions!.baseDirectory!, "workspace"));
    const system = JSON.stringify(configuration.systemMessage);
    const skill = await readFile(join(configuration.skillDirectories![0]!, "canvas-artifact", "SKILL.md"), "utf8");
    const view = (path: string) => configuration.hooks!.onPreToolUse!({ toolName: "view", toolArgs: { path }, sessionId: sdk.session.sessionId, timestamp: new Date(), workingDirectory: workspace }, { sessionId: sdk.session.sessionId });
    for (const name of ["request.json", "context.md", "artifact.schema.json"]) {
      const alias = `/workspace/${name}`;
      assert.ok(system.includes(alias));
      assert.ok(skill.includes(alias));
      const decision = await view(alias);
      assert.notEqual(decision?.permissionDecision, "deny");
      const actualPath = (decision?.modifiedArgs as { path: string }).path;
      assert.equal(actualPath, join(workspace, name));
      await access(actualPath);
    }
    assert.match(system, /Relative file-tool paths resolve to this same artifact workspace/);
    for (const outside of [join(sdk.clientOptions!.baseDirectory!, "artifact.schema.json"), "/artifact.schema.json"]) {
      assert.equal((await view(outside))?.permissionDecision, "deny", outside);
    }
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.prototypeId, input.prototypeId);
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

test("Copilot streams ordered TODO snapshots and native search sources before the artifact", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official Copilot documentation", kind: "web-search" }, { label: "Diagram the documented Copilot request flow", kind: "artifact" }];
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onTask = async () => {
    assert.equal(snapshots.at(-1)?.steps[0]?.status, "active");
    assert.equal(snapshots.at(-1)?.steps[1]?.status, "pending");
    sdk.search();
  };
  sdk.onSend = async () => {
    assert.equal(snapshots.at(-1)?.steps[0]?.status, "complete");
    assert.equal(snapshots.at(-1)?.steps[1]?.status, "active");
    await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.deepEqual(snapshots[0]?.steps, []);
  assert.deepEqual(snapshots[1]?.steps, sdk.tasks.map((task, index) => ({ id: `task-${index + 1}`, label: task.label, status: "pending" })));
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot/overview" }]);
  assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
  assert.ok(snapshots.some((progress) => progress.sources.length === 1 && progress.steps[0]?.status === "active"));
  await assertCleaned(sdk);
});

test("Copilot preserves different model-authored TODO labels for two intents (mock SDK)", async () => {
  const cases = [
    {
      kind: "architecture" as const,
      intent: "Show how a browser request reaches the API and database",
      tasks: [{ label: "Identify the browser, API, and database boundaries", kind: "analyze" }, { label: "Draw the request and query paths", kind: "artifact" }],
      output: artifact,
    },
    {
      kind: "web" as const,
      intent: "设计一个社区活动报名网站，包含活动详情和报名表单",
      tasks: [{ label: "梳理社区活动详情与报名所需信息", kind: "analyze" }, { label: "制作活动详情与报名表单页面", kind: "artifact" }],
      output: generatedExperienceFixture(),
    },
  ];
  for (const example of cases) {
    const sdk = mockSdk();
    sdk.tasks = example.tasks;
    const snapshots: PrototypeGenerationProgress[] = [];
    sdk.onSend = async () => { await sdk.submit(example.output); return undefined; };
    const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: example.kind, intent: example.intent, onProgress: (progress) => snapshots.push(progress) });
    assert.ok(sdk.prompts[0]!.includes(example.intent));
    assert.deepEqual(snapshots[0]?.steps, []);
    assert.deepEqual(result.progress?.steps.map((step) => step.label), example.tasks.map((task) => task.label));
    assert.deepEqual(result.progress?.steps.map((step) => step.status), ["complete", "complete"]);
    await assertCleaned(sdk);
  }
});

test("Copilot cannot claim search completion from failed or empty native results", async () => {
  for (const empty of [false, true]) {
    const sdk = mockSdk();
    sdk.tasks = [{ label: "Search current Copilot documentation", kind: "web-search" }, { label: "Draw the verified architecture", kind: "artifact" }];
    sdk.onTask = async () => { sdk.search(empty, empty ? "Search unavailable" : "https://docs.github.com/en/copilot"); };
    const snapshots: PrototypeGenerationProgress[] = [];
    sdk.onSend = async () => { await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Remembered facts" }); return undefined; };
    await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) }), /web search did not complete/);
    assert.deepEqual(snapshots.at(-1)?.steps.map((step) => step.status), ["failed", "pending"]);
    assert.deepEqual(snapshots.at(-1)?.sources, []);
    await assertCleaned(sdk);
  }
});

test("Copilot permits selected GitHub research while rejecting writes and unrelated MCP servers", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official architecture references", kind: "web-search" }, { label: "Draw the sourced diagram", kind: "artifact" }];
  const permission = { kind: "mcp" as const, serverName: "github-mcp-server", toolName: "web_search", toolTitle: "Search the web", readOnly: true };
  const check = async (toolName: string) => sdk.configuration!.onPermissionRequest!({ ...permission, toolName }, { sessionId: sdk.session.sessionId });
  sdk.onTask = async () => {
    assert.deepEqual(await check("web_search"), { kind: "approve-once" });
    assert.equal((await check("create_issue")).kind, "reject");
    assert.equal((await sdk.configuration!.onPermissionRequest!({ ...permission, serverName: "another-server" }, { sessionId: sdk.session.sessionId })).kind, "reject");
    sdk.search();
  };
  sdk.onSend = async () => {
    assert.equal((await check("web_search")).kind, "approve-once");
    await sdk.submit(artifact);
    return undefined;
  };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  await assertCleaned(sdk);
});

test("Copilot validates a file submission and retains source deliverables after workspace cleanup", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => {
    const directory = sdk.configuration!.workingDirectory!;
    await writeFile(join(directory, "artifact.json"), JSON.stringify(artifact));
    await writeFile(join(directory, "deliverables", "README.md"), "# Architecture\nBrowser → API → database\n");
    const validation = await sdk.invoke("validate_canvas_artifact", { path: "artifact.json" }) as { resultType: string };
    assert.equal(validation.resultType, "success");
    const submission = await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string };
    assert.equal(submission.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.document.sourceFiles, [{ path: "README.md", content: "# Architecture\nBrowser → API → database\n" }]);
  await assertCleaned(sdk);
});

test("invalid retained files reject submission before progress claims the artifact completed", async () => {
  const sdk = mockSdk();
  const snapshots: PrototypeGenerationProgress[] = [];
  sdk.onSend = async () => {
    const path = join(sdk.configuration!.workingDirectory!, "deliverables", "broken.bin");
    await writeFile(path, Buffer.from([255]));
    assert.equal((await sdk.submit(artifact) as { resultType: string }).resultType, "failure");
    assert.equal(snapshots.at(-1)?.steps.at(-1)?.status, "active");
    await rm(path);
    assert.equal((await sdk.submit(artifact) as { resultType: string }).resultType, "success");
    return undefined;
  };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) });
  assert.equal(snapshots.at(-1)?.steps.at(-1)?.status, "complete");
  await assertCleaned(sdk);
});

test("Copilot asks the client a question and uses its answer in the final artifact", async () => {
  const sdk = mockSdk();
  let label = "";
  sdk.onTask = async () => {
    const reply = await sdk.configuration!.onUserInputRequest!({ question: "Which database?", choices: ["PostgreSQL", "SQLite"], allowFreeform: true }, { sessionId: sdk.session.sessionId });
    label = reply.answer;
  };
  sdk.onSend = async () => {
    const graph = structuredClone(artifact);
    graph.nodes[2]!.label = label;
    await sdk.submit(graph);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onInteraction: async (request) => {
    assert.equal(request.kind, "question");
    return { kind: "answer", answer: "SQLite", wasFreeform: false };
  } });
  assert.equal(result.document.kind, "diagram");
  if (result.document.kind === "diagram") assert.equal(result.document.nodes[result.document.nodeOrder[2]!]!.label, "SQLite");
  await assertCleaned(sdk);
});

test("overlapping Copilot questions do not leave a stale user-input stage after both answers", async () => {
  const sdk = mockSdk();
  const answers: Array<() => void> = [];
  sdk.onTask = async () => {
    const ask = sdk.configuration!.onUserInputRequest!;
    const first = ask({ question: "First private question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
    const second = ask({ question: "Second private question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(answers.length, 2);
    answers[0]!();
    await first;
    answers[1]!();
    await second;
    throw new Error("private SDK failure after both answers");
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({
    ...input,
    onInteraction: async () => new Promise((resolve) => { answers.push(() => resolve({ kind: "answer", answer: "Private answer", wasFreeform: true })); }),
  }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "task");
    assert.equal(details.diagnostic?.stepIndex, 1);
    assert.equal(details.diagnostic?.taskKind, "analyze");
    assert.doesNotMatch(JSON.stringify(details), /private/iu);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot waits beyond five minutes for user input and remains cancellable", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  const controller = new AbortController();
  let questionStarted!: () => void;
  const waitingForQuestion = new Promise<void>((resolve) => { questionStarted = resolve; });
  sdk.onTask = async () => {
    await sdk.configuration!.onUserInputRequest!({ question: "Private pending question?", allowFreeform: true }, { sessionId: sdk.session.sessionId });
  };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate({
    ...input,
    signal: controller.signal,
    onInteraction: async () => { questionStarted(); return new Promise(() => {}); },
  });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(generation, (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_cancelled");
    assert.equal(details.diagnostic?.stage, "user_input");
    assert.equal(details.diagnostic?.stepIndex, 1);
    assert.equal(details.diagnostic?.taskKind, "analyze");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.equal(details.diagnostic?.elapsedMs, 360_000);
    assert.doesNotMatch(JSON.stringify(details), /private/iu);
    return true;
  });
  await waitingForQuestion;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  controller.abort();
  await rejected;
  await assertCleaned(sdk);
});

test("Copilot edits the seeded canonical file without rekeying IDs or changing unselected content", async () => {
  const sdk = mockSdk();
  const original = buildDocument(artifact, input);
  if (original.kind !== "diagram") throw new Error("Expected diagram");
  original.sourceFiles = [{ path: "z.txt", content: "z" }, { path: "a.txt", content: "a" }];
  const selectedId = original.nodeOrder[1]!;
  sdk.onSend = async () => {
    const directory = sdk.configuration!.workingDirectory!;
    const candidate = JSON.parse(await readFile(join(directory, "artifact.json"), "utf8")) as typeof original;
    assert.deepEqual(candidate, original);
    candidate.nodes[selectedId]!.label = "Verified API";
    await writeFile(join(directory, "artifact.json"), JSON.stringify(candidate));
    const submitted = await sdk.invoke("submit_canvas_artifact_file", { path: "/workspace/artifact.json" }) as { resultType: string };
    assert.equal(submitted.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, now: "2026-09-13T00:01:00.000Z", artifactEdit: { document: original, scope: "selection", semanticObjectIds: [selectedId] } });
  assert.deepEqual(result.document, { ...original, updatedAt: "2026-09-13T00:01:00.000Z", nodes: { ...original.nodes, [selectedId]: { ...original.nodes[selectedId], label: "Verified API" } } });
  await assertCleaned(sdk);
});

test("a full-artifact file edit can update a retained source without changing the graph", async () => {
  const sdk = mockSdk();
  const original = buildDocument(artifact, input);
  original.sourceFiles = [{ path: "README.md", content: "Before" }];
  sdk.onSend = async () => {
    await writeFile(join(sdk.configuration!.workingDirectory!, "deliverables", "README.md"), "After");
    const result = await sdk.invoke("submit_canvas_artifact_file", { path: "artifact.json" }) as { resultType: string };
    assert.equal(result.resultType, "success");
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
  assert.deepEqual(result.document, { ...original, sourceFiles: [{ path: "README.md", content: "After" }] });
  await assertCleaned(sdk);
});

test("Copilot does not invent a failed TODO when session creation fails before planning", async () => {
  const sdk = mockSdk();
  sdk.client.createSession = async () => { throw new Error("private upstream startup output"); };
  const snapshots: PrototypeGenerationProgress[] = [];
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) }), { code: "generation_session_failed" });
  assert.ok(snapshots.length > 0);
  assert.ok(snapshots.every((progress) => progress.steps.length === 0));
  await assertCleaned(sdk, false);
});

test("Copilot rejects premature artifacts, changed plans, and out-of-order task completion", async () => {
  const sdk = mockSdk();
  sdk.automatePlan = false;
  sdk.onSend = async () => {
    if (sdk.prompts.length === 1) {
      assert.match(JSON.stringify(await sdk.submit(artifact)), /Complete the planned TODOs/);
      await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks });
    } else if (sdk.prompts.length === 2) {
      assert.match(JSON.stringify(await sdk.invoke("plan_canvas_tasks", { tasks: sdk.tasks })), /already fixed/);
      assert.match(JSON.stringify(await sdk.invoke("complete_canvas_task", { taskId: "task-2", summary: "Skip analysis" })), /only the current/);
      assert.match(JSON.stringify(await sdk.submit(artifact)), /Complete the planned TODOs/);
      await sdk.invoke("complete_canvas_task", { taskId: "task-1", summary: "Browser calls API; API queries database." });
    } else await sdk.submit(artifact);
    return undefined;
  };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, artifact.name);
  await assertCleaned(sdk);
});

test("Copilot rejects malformed plans without generating an artifact", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Create output too early", kind: "artifact" }, { label: "Analyze later", kind: "analyze" }];
  const snapshots: PrototypeGenerationProgress[] = [];
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) }), /valid TODO plan/);
  assert.equal(sdk.prompts.length, 2);
  assert.ok(snapshots.length > 0);
  assert.ok(snapshots.every((progress) => progress.steps.length === 0));
  await assertCleaned(sdk);
});

test("Copilot source display ignores unsafe links from web results", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search official architecture references", kind: "web-search" }, { label: "Produce the verified diagram", kind: "artifact" }];
  sdk.onTask = async () => { sdk.search(true, JSON.stringify({ text: { annotations: ["https://user:secret@example.com/private", "https://127.0.0.1/private", "javascript:alert(1)", "https://docs.github.com/en/copilot"].map((url) => ({ url_citation: { url } })) } })); };
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.progress?.sources, [{ title: "docs.github.com", url: "https://docs.github.com/en/copilot" }]);
  await assertCleaned(sdk);
});

test("Copilot attributes structured web results only to native URL citations", async () => {
  const sdk = mockSdk();
  sdk.tasks = [{ label: "Search the SDK documentation", kind: "web-search" }, { label: "Draw the documented architecture", kind: "artifact" }];
  sdk.onTask = async () => {
    sdk.search(true, JSON.stringify({
      type: "output_text",
      text: {
        value: JSON.stringify({ url_citation: { title: "Synthesized citation", url: "https://example.com/synthesized" }, markdown: "[Invented path](https://docs.github.com/incorrect-path)\u30103:5\u2020source\u3011" }),
        annotations: [{ url_citation: { title: "Set up the Copilot SDK", url: "https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup" } }],
      },
      bing_searches: [{ url: "https://www.bing.com/search?q=private-query" }],
    }));
  };
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.deepEqual(result.progress?.sources, [{ title: "Set up the Copilot SDK", url: "https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup" }]);
  await assertCleaned(sdk);
});

test("Copilot repairs an invalid reference exactly once using the same graph validator", async () => {
  const sdk = mockSdk();
  const invalid = structuredClone(artifact);
  invalid.edges[0]!.sourceNodeKey = "missing";
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 3 ? invalid : artifact); return undefined; };
  await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);

  assert.equal(sdk.prompts.length, 4);
  assert.match(sdk.prompts[3]!, /Repair the complete editable graph/);
  assert.match(sdk.prompts[3]!, /references unknown key missing/);
  assert.match(sdk.prompts[3]!, /Previous graph:/);
  await assertCleaned(sdk);
});

test("Copilot applies UI layout quality validation before accepting a submission", async () => {
  const sdk = mockSdk();
  const ui = generatedExperienceFixture();
  const invalid = structuredClone(ui);
  invalid.pages[0]!.nodes[1]!.x = -10;
  sdk.onSend = async () => { await sdk.submit(sdk.prompts.length === 3 ? invalid : ui); return undefined; };
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, kind: "web" });
  assert.equal(result.document.kind, "ui");
  assert.match(sdk.prompts[3]!, /must stay inside its page/);
  assert.ok((sdk.configuration?.tools?.[0]?.parameters as Record<string, unknown>)["properties"]);
  await assertCleaned(sdk);
});

test("Copilot validates terminal JSON fallback rather than accepting arbitrary assistant text", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => assistant(`\`\`\`json\n${JSON.stringify(artifact)}\n\`\`\``);
  const result = await new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  assert.equal(result.document.name, "Service architecture");
  assert.equal(sdk.prompts.length, 3);
  await assertCleaned(sdk);
});

test("Copilot rejects repeatedly invalid documents and never returns a fixture", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit({ ...artifact, diagramType: "flowchart" }); return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_artifact_invalid");
    assert.equal(details.diagnostic?.stage, "artifact_validation");
    assert.equal(details.diagnostic?.attempt, 2);
    return true;
  });
  assert.equal(sdk.prompts.length, 4);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
});

test("Copilot rejects empty completion without an artifact", async () => {
  const sdk = mockSdk();
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), /valid editable artifact/);
  assert.equal(sdk.prompts.length, 4);
  await assertCleaned(sdk);
});

test("Copilot SDK failures never expose upstream credentials and still clean up", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { throw new Error("Authorization failed for test-private-token"); };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    assert.ok(error instanceof GenerationFailure);
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "task");
    assert.equal(details.diagnostic?.stepIndex, 2);
    assert.equal(details.diagnostic?.taskKind, "artifact");
    assert.equal(details.diagnostic?.attempt, 1);
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.doesNotMatch(JSON.stringify(details), /test-private-token|Authorization|cause|stack/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot reports the incomplete workspace TODO without exposing generated labels or prompts", async () => {
  const sdk = mockSdk();
  sdk.tasks = [
    { label: "Analyze the requested application", kind: "analyze" },
    { label: "private-user-prompt Build the app", kind: "workspace" },
    { label: "Submit the editable app", kind: "artifact" },
  ];
  const snapshots: PrototypeGenerationProgress[] = [];
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, onProgress: (progress) => snapshots.push(progress) }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_task_incomplete");
    assert.equal(details.diagnostic?.stage, "task");
    assert.equal(details.diagnostic?.stepIndex, 2);
    assert.equal(details.diagnostic?.taskKind, "workspace");
    assert.equal(details.diagnostic?.attempt, 2);
    assert.doesNotMatch(JSON.stringify(details), /private-user-prompt|Show the browser/);
    return true;
  });
  assert.deepEqual(snapshots.at(-1)?.steps.map((step) => step.status), ["complete", "failed", "pending"]);
  assert.equal(sdk.prompts.length, 4);
  await assertCleaned(sdk);
});

for (const phase of ["authentication", "startup", "session"] as const) test(`Copilot preserves safe diagnostics for an early ${phase} failure`, async () => {
  const sdk = mockSdk();
  const fail = async (): Promise<never> => { throw new Error("Bearer private-upstream-token https://secret-endpoint.example.test?key=secret"); };
  if (phase === "startup") sdk.client.start = fail;
  if (phase === "session") sdk.client.createSession = fail;
  await assert.rejects(new CopilotPrototypeGenerationProvider({ ...options(sdk), ...(phase === "authentication" ? { tokenProvider: fail } : {}) }).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, phase === "authentication" ? "generation_provider_authentication_failed" : phase === "startup" ? "generation_provider_startup_failed" : "generation_session_failed");
    assert.equal(details.diagnostic?.stage, phase);
    assert.equal(details.diagnostic?.model, "test-model");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.ok((details.diagnostic?.elapsedMs ?? -1) >= 0);
    assert.doesNotMatch(JSON.stringify(details), /Bearer|private-upstream-token|secret-endpoint|stack|cause/);
    return true;
  });
  if (phase === "authentication") assert.deepEqual(sdk.calls, []);
  else await assertCleaned(sdk, false);
});

test("Copilot refuses delivery and reports cleanup when shell cleanup fails", async () => {
  const sdk = mockSdk();
  sdk.onSend = async () => { await sdk.submit(artifact); return undefined; };
  await assert.rejects(new CopilotPrototypeGenerationProvider({
    ...options(sdk),
    createShellTools: async (input) => ({
      ...await options(sdk).createShellTools(input),
      close: async () => { throw new Error("secret cleanup response"); },
    }),
  }).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_cleanup_failed");
    assert.equal(details.diagnostic?.stage, "cleanup");
    assert.doesNotMatch(JSON.stringify(details), /secret cleanup response/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot generation completes after its former provider and HTTP budgets", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let started!: () => void;
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  const completion = new Promise<void>((resolve) => { finish = resolve; });
  sdk.onSend = async () => { started(); await completion; await sdk.submit(artifact); return undefined; };
  sdk.session.sendAndWait = async () => { throw new Error("Generation must not call the SDK's timed helper"); };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider({ ...options(sdk), timeoutMs: 180_000 }).generate(input);
  void generation.then(() => { settled = true; }, () => { settled = true; });
  await waiting;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(sdk.listenerCount, 1);
  finish();
  const result = await generation;
  assert.equal(result.document.kind, "diagram");
  assert.equal(sdk.calls.includes("abort"), false);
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

test("Copilot captures session errors while send acknowledgement remains pending and removes its listener", { timeout: 5_000 }, async () => {
  const sdk = mockSdk();
  sdk.session.send = async () => {
    sdk.emit({ id: "session-error", timestamp: input.now, parentId: null, type: "session.error", data: { errorType: "test", message: "private-provider-response" } });
    return new Promise(() => {});
  };
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "planning");
    assert.doesNotMatch(JSON.stringify(details), /private-provider-response/);
    return true;
  });
  await assertCleaned(sdk);
});

test("Copilot detects a runtime disconnect after send acknowledgement without session events", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let acknowledged!: () => void;
  const sent = new Promise<void>((resolve) => { acknowledged = resolve; });
  sdk.session.send = async () => { acknowledged(); return "message-id"; };
  let probes = 0;
  sdk.client.ping = async () => { probes += 1; throw new Error("private SDK transport disconnected"); };
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate(input);
  const rejected = assert.rejects(generation, (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_session_failed");
    assert.equal(details.diagnostic?.stage, "planning");
    assert.equal(details.diagnostic?.timeoutMs, undefined);
    assert.doesNotMatch(JSON.stringify(details), /private SDK transport/);
    return true;
  });
  await sent;
  // The SDK clears all session handlers when its JSON-RPC transport closes.
  sdk.clearSessionListeners();
  context.mock.timers.tick(10_000);
  await rejected;
  assert.equal(probes, 1);
  assert.ok(sdk.calls.includes("abort"));
  await assertCleaned(sdk);
  context.mock.timers.tick(60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1, "Cleanup must stop liveness observation");
});

test("Copilot never overlaps runtime probes or turns a pending probe into a generation deadline", { timeout: 5_000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  const sdk = mockSdk();
  const controller = new AbortController();
  let acknowledged!: () => void;
  const sent = new Promise<void>((resolve) => { acknowledged = resolve; });
  sdk.session.send = async () => { acknowledged(); return "message-id"; };
  let rejectProbe!: (error: Error) => void;
  let probes = 0;
  sdk.client.ping = async () => { probes += 1; return new Promise((_resolve, reject) => { rejectProbe = reject; }); };
  let settled = false;
  const generation = new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const cancelled = assert.rejects(generation, { code: "generation_cancelled" });
  await sent;
  context.mock.timers.tick(10_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1);
  assert.equal(settled, false);
  controller.abort();
  await cancelled;
  await assertCleaned(sdk);
  rejectProbe(new Error("private late RPC rejection"));
  context.mock.timers.tick(60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probes, 1);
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
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate(input), { code: "generation_provider_startup_failed" });
  assert.ok(sdk.calls.includes("forceStop"));
  await assertCleaned(sdk, false);
});

test("Copilot disconnects a session that arrives after request cancellation", async () => {
  const sdk = mockSdk();
  const controller = new AbortController();
  let finishCreate: ((session: CopilotSdkSession) => void) | undefined;
  sdk.client.createSession = async () => new Promise((resolveSession) => { finishCreate = resolveSession; controller.abort(); });
  await assert.rejects(new CopilotPrototypeGenerationProvider(options(sdk)).generate({ ...input, signal: controller.signal }), /cancelled/);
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

for (const operation of ["list", "test"] as const) test(`Copilot ${operation} connection operation retains its deadline`, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const sdk = mockSdk();
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  const pending = async (): Promise<never> => { started(); return new Promise(() => {}); };
  sdk.client.listModels = pending;
  sdk.onSend = pending;
  const result = operation === "list" ? listCopilotModels(options(sdk)) : testCopilotConnection(options(sdk));
  const rejected = assert.rejects(result, { code: "generation_timeout" });
  await waiting;
  context.mock.timers.tick(2_000);
  await rejected;
  await assertCleaned(sdk, operation === "test");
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
    createShellTools: options(first).createShellTools,
    tokenProvider: async () => `token-${++count}`,
    createClient: (configuration) => (configuration.gitHubToken === "token-1" ? first : second).createClient(configuration),
  });
  await Promise.all([provider.generate(input), provider.generate({ ...input, prototypeId: "second-artifact" })]);
  assert.equal(count, 2);
  assert.notEqual(first.clientOptions?.baseDirectory, second.clientOptions?.baseDirectory);
  await assertCleaned(first);
  await assertCleaned(second);
});
