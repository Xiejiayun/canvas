import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  WorkflowBlockExecutionError,
  type WorkflowBlock,
  type WorkflowBlockExecutionInput,
  type WorkflowGraphDocument,
  type WorkflowPortInput,
} from "@societas/workflow-graph";

import {
  AerialWorkflowResearchProvider,
  deterministicWorkflowBrowserProvider,
  deterministicWorkflowDeepResearchProvider,
  deterministicWorkflowImageProvider,
  deterministicWorkflowListProvider,
  deterministicWorkflowResearchProvider,
  deterministicWorkflowTableProvider,
  ProductWorkflowBlockExecutor,
  type WorkflowBrowserInput,
  type WorkflowDeepResearchInput,
} from "../src/index.js";
import type { StoredImageArtifactRevision, WriteImageArtifactRevisionInput } from "@societas/persistence-postgres";
import { createStructuredWorkflowProviders } from "../src/workflow-structured-provider.js";

const NOW = "2026-07-31T13:00:00.000Z";

test("Image workflow outputs reach App generation as image revision pins instead of metadata prose", async () => {
  let body: Record<string, unknown> | undefined;
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async raw => { body = (raw as { body: Record<string, unknown> }).body; return { statusCode: 201, body: { drafts: [{ artifact: { artifactId: "app" }, revision: { revisionId: "app-revision" } }] } }; },
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  await executor.executeBlock(executeInput({ blockId: "prototype", kind: "prototype", label: "Editorial App", position: { x: 0, y: 0 }, config: { intent: "Use the generated image as the hero" } },
    [{ portId: "instructions", values: [{ kind: "image-result", value: { artifactId: "photo", revisionId: "photo-revision", contentUrl: "/protected/photo", width: 512, height: 512 } }] }]));
  assert.deepEqual(body?.["imageReferences"], [{ revisionId: "photo-revision", name: "Editorial App", role: "asset" }]);
  assert.equal(body?.["intent"], "Use the generated image as the hero");
  assert.equal(body?.["referenceImages"], undefined);
});

test("personal workflows cannot invoke service model providers while manual data blocks remain usable", async () => {
  let calls = 0;
  const fail = async (): Promise<never> => { calls++; throw new Error("Shared model must not be invoked"); };
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1", allowServiceModels: false }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: { ...deterministicWorkflowResearchProvider, research: fail },
    listProvider: { ...deterministicWorkflowListProvider, generate: fail },
    tableProvider: { ...deterministicWorkflowTableProvider, generate: fail },
    deepResearchProvider: { ...deterministicWorkflowDeepResearchProvider, research: fail },
    browserProvider: { ...deterministicWorkflowBrowserProvider, browse: fail },
    imageProvider: { ...deterministicWorkflowImageProvider, generate: fail },
  });
  const base = { blockId: "private", label: "Private", position: { x: 0, y: 0 } };
  const manualList: WorkflowBlock = { ...base, kind: "list", config: { prompt: "", items: ["Own data"], maxItems: 5 } };
  const manualTable: WorkflowBlock = { ...base, kind: "table", config: { prompt: "", columns: ["Value"], rows: [["Own data"]], maxRows: 5, webSearch: false } };
  assert.equal((await executor.executeBlock(executeInput(manualList)))[0]?.context.kind, "item-list");
  assert.equal((await executor.executeBlock(executeInput(manualTable)))[0]?.context.kind, "table-data");
  const serviceBlocks: WorkflowBlock[] = [
    { ...manualList, config: { ...manualList.config, items: [] } },
    { ...manualTable, config: { ...manualTable.config, webSearch: true } },
    { ...base, kind: "research", config: { instructions: "Research privately" } },
  ];
  for (const block of serviceBlocks) {
    await assert.rejects(executor.executeBlock(executeInput(block)), (error: unknown) =>
      error instanceof WorkflowBlockExecutionError && error.code === "account_model_not_supported" && !error.retryable);
  }
  assert.equal(calls, 0);
});

test("personal lists and tables resolve the current account without calling service providers", async () => {
  let selected = "account-one", resolved = 0, generated = 0, serviceCalls = 0;
  const fail = async (): Promise<never> => { serviceCalls++; throw new Error("Service model must not run"); };
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1", allowServiceModels: false }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider, deepResearchProvider: deterministicWorkflowDeepResearchProvider, browserProvider: deterministicWorkflowBrowserProvider,
    listProvider: { ...deterministicWorkflowListProvider, generate: fail }, tableProvider: { ...deterministicWorkflowTableProvider, generate: fail },
    personalStructuredProviders: async () => {
      resolved++; if (selected === "disconnected") throw new Error("Connect your account");
      const actor = selected;
      return createStructuredWorkflowProviders({ id: actor, async generate(input) {
        generated++; assert.match(input.input, /Pinned requirement/);
        return input.parse(input.schemaName === "workflow_list_items" ? { items: [`Task for ${actor}`] } : { columns: ["Owner"], rows: [{ values: [actor], sourceUrls: [] }] });
      } });
    },
  });
  const base = { blockId: "private", label: "Private", position: { x: 0, y: 0 } };
  const list: WorkflowBlock = { ...base, kind: "list", config: { prompt: "Extract tasks", items: [], maxItems: 3 } };
  const table: WorkflowBlock = { ...base, kind: "table", config: { prompt: "Owners", columns: ["Owner"], rows: [], maxRows: 3, webSearch: false } };
  const context: WorkflowPortInput[] = [{ portId: "context", values: [{ kind: "text", value: "Pinned requirement" }] }];
  const listed = (await executor.executeBlock(executeInput(list, context)))[0]!;
  assert.equal(listed.context.kind, "item-list"); assert.match(JSON.stringify(listed.context.value), /Task for account-one/);
  selected = "account-two";
  const tabulated = (await executor.executeBlock(executeInput(table, context)))[0]!;
  assert.equal(tabulated.context.kind, "table-data"); assert.match(JSON.stringify(tabulated.context.value), /account-two/);
  await assert.rejects(executor.executeBlock(executeInput({ ...table, config: { ...table.config, webSearch: true } }, context)), error => error instanceof WorkflowBlockExecutionError && error.code === "table_web_search_unavailable");
  assert.equal(generated, 2, "An unsupported search never invokes the model");
  await assert.rejects(executor.executeBlock({ ...executeInput(list, context), modelRoute: { providerId: "service", modelId: "service-model", displayName: "Service" } }), /differs from your selected account provider/);
  selected = "disconnected";
  await assert.rejects(executor.executeBlock(executeInput(list, context)), /Connect your account/);
  const beforeManual = resolved;
  await executor.executeBlock(executeInput({ ...list, config: { ...list.config, items: ["Manual task"] } }));
  await executor.executeBlock(executeInput({ ...table, config: { ...table.config, rows: [["Manual owner"]] } }));
  assert.equal(resolved, beforeManual); assert.equal(serviceCalls, 0);
});

function executeInput(block: WorkflowBlock, inputs: WorkflowPortInput[] = []): WorkflowBlockExecutionInput {
  const graph: WorkflowGraphDocument = {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [block],
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
  return {
    runId: "run-1",
    maxParallelism: 4,
    graph,
    block,
    attemptNumber: 1,
    inputs,
    signal: new AbortController().signal,
  };
}

function imagePng(width = 100, height = 80): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set(new TextEncoder().encode("IHDR"), 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

function imageHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

test("executes Input, Source, Prompt, and simulated Research with typed context", async () => {
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  assert.deepEqual(await executor.executeBlock(executeInput({
    blockId: "input",
    kind: "input",
    label: "Input",
    position: { x: 0, y: 0 },
    config: { text: "Question" },
  })), [{ portId: "value", context: { kind: "text", value: "Question" } }]);
  assert.deepEqual(await executor.executeBlock(executeInput({
    blockId: "source",
    kind: "source",
    label: "Sources",
    position: { x: 0, y: 0 },
    config: { sourceRefs: ["source-1"] },
  })), [{ portId: "sources", context: { kind: "source-set", value: ["source-1"] } }]);
  assert.deepEqual(await executor.executeBlock(executeInput({
    blockId: "prompt",
    kind: "prompt",
    label: "Prompt",
    position: { x: 0, y: 0 },
    config: { template: "Analyze" },
  }, [{ portId: "context", values: [{ kind: "text", value: "Question" }] }])), [
    { portId: "prompt", context: { kind: "text", value: "Analyze\n\nQuestion" } },
  ]);
  const research = await executor.executeBlock(executeInput({
    blockId: "research",
    kind: "research",
    label: "Research",
    position: { x: 0, y: 0 },
    config: { instructions: "Be concise" },
  }, [
    { portId: "query", values: [{ kind: "text", value: "Question" }] },
    { portId: "sources", values: [{ kind: "source-set", value: ["source-1"] }] },
  ]));
  assert.deepEqual(research[0]?.context.value, {
    providerId: "deterministic-demo",
    mode: "simulated",
    summary: "Simulated research for: Question",
    findings: [],
    sourceRefs: ["source-1"],
  });
});

test("List preserves manual items and fans downstream Prompt work out by stable item id", async () => {
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: { id: "must-not-run", async generate() { throw new Error("manual List called provider"); } },
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  const list = await executor.executeBlock(executeInput({
    blockId: "list",
    kind: "list",
    label: "Priorities",
    position: { x: 0, y: 0 },
    config: { prompt: "", items: ["Alpha", "Beta"], maxItems: 2 },
  }));
  assert.deepEqual(list[0]?.context.value, {
    batchId: "run-1:list:1",
    providerId: "manual",
    mode: "manual",
    items: [
      { itemId: "item-1", context: { kind: "text", value: "Alpha" } },
      { itemId: "item-2", context: { kind: "text", value: "Beta" } },
    ],
  });
  const prompt = await executor.executeBlock(executeInput({
    blockId: "prompt",
    kind: "prompt",
    label: "Prompt",
    position: { x: 0, y: 0 },
    config: { template: "Analyze" },
  }, [{ portId: "context", values: [list[0]!.context] }]));
  assert.deepEqual(
    (prompt[0]?.context.value as { items: Array<{ itemId: string; context: { value: string } }> }).items,
    [
      { itemId: "item-1", context: { kind: "text", value: "Analyze\n\nAlpha" } },
      { itemId: "item-2", context: { kind: "text", value: "Analyze\n\nBeta" } },
    ],
  );
  const research = await executor.executeBlock(executeInput({
    blockId: "research",
    kind: "research",
    label: "Research",
    position: { x: 0, y: 0 },
    config: { instructions: "Verify" },
  }, [
    { portId: "query", values: [prompt[0]!.context] },
    { portId: "sources", values: [] },
  ]));
  assert.deepEqual(
    (research[0]?.context.value as { items: Array<{ itemId: string; context: { value: { summary: string } } }> }).items
      .map((item) => [item.itemId, item.context.value.summary]),
    [
      ["item-1", "Simulated research for: Analyze\n\nAlpha"],
      ["item-2", "Simulated research for: Analyze\n\nBeta"],
    ],
  );
});

test("List fan-out shares Run maxParallelism across concurrent downstream blocks", async () => {
  let active = 0;
  let maximumActive = 0;
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    researchProvider: {
      id: "bounded-research",
      async research(input) {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await delay(10);
        active -= 1;
        return { providerId: "bounded-research", summary: input.query };
      },
    },
  });
  const list = await executor.executeBlock(executeInput({
    blockId: "list",
    kind: "list",
    label: "Priorities",
    position: { x: 0, y: 0 },
    config: { prompt: "", items: ["Alpha", "Beta", "Gamma"], maxItems: 3 },
  }));
  const researchInput = executeInput({
    blockId: "research",
    kind: "research",
    label: "Research",
    position: { x: 0, y: 0 },
    config: { instructions: "Verify" },
  }, [
    { portId: "query", values: [list[0]!.context] },
    { portId: "sources", values: [] },
  ]);
  researchInput.maxParallelism = 2;
  const secondResearchInput = executeInput({
    blockId: "research-2",
    kind: "research",
    label: "Research 2",
    position: { x: 0, y: 0 },
    config: { instructions: "Compare" },
  }, [
    { portId: "query", values: [list[0]!.context] },
    { portId: "sources", values: [] },
  ]);
  secondResearchInput.maxParallelism = 2;
  const [research] = await Promise.all([
    executor.executeBlock(researchInput),
    executor.executeBlock(secondResearchInput),
  ]);
  assert.equal(maximumActive, 2);
  assert.deepEqual(
    (research[0]?.context.value as { items: Array<{ itemId: string; context: { value: { summary: string } } }> }).items
      .map((item) => [item.itemId, item.context.value.summary]),
    [["item-1", "Alpha"], ["item-2", "Beta"], ["item-3", "Gamma"]],
  );
});

test("List fan-out gives every generated artifact an item-scoped idempotency key", async () => {
  const keys: string[] = [];
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    workspaceHandler: async (raw) => {
      const key = (raw as { body: { idempotencyKey: string } }).body.idempotencyKey;
      keys.push(key);
      return {
        statusCode: 201,
        body: {
          drafts: [{
            generationId: `generation:${key}`,
            artifact: { artifactId: `artifact:${key}` },
            revision: { revisionId: `revision:${key}` },
          }],
        },
      };
    },
  });
  const list = await executor.executeBlock(executeInput({
    blockId: "list",
    kind: "list",
    label: "Pages",
    position: { x: 0, y: 0 },
    config: { prompt: "", items: ["Alpha", "Beta"], maxItems: 2 },
  }));
  const generated = await executor.executeBlock(executeInput({
    blockId: "prototype",
    kind: "prototype",
    label: "Prototype",
    position: { x: 0, y: 0 },
    config: { intent: "Build" },
  }, [
    { portId: "instructions", values: [list[0]!.context] },
    { portId: "sources", values: [] },
  ]));
  assert.deepEqual(keys, ["workflow:run-1:prototype:item-1", "workflow:run-1:prototype:item-2"]);
  assert.deepEqual(
    (generated[0]?.context.value as { items: Array<{ itemId: string; context: { value: { artifactId: string } } }> }).items
      .map((item) => [item.itemId, item.context.value.artifactId]),
    [
      ["item-1", "artifact:workflow:run-1:prototype:item-1"],
      ["item-2", "artifact:workflow:run-1:prototype:item-2"],
    ],
  );
});

test("Table aggregates a List batch into one structured durable table", async () => {
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  const list = await executor.executeBlock(executeInput({
    blockId: "list",
    kind: "list",
    label: "Companies",
    position: { x: 0, y: 0 },
    config: { prompt: "", items: ["Alpha", "Beta"], maxItems: 2 },
  }));
  const table = await executor.executeBlock(executeInput({
    blockId: "table",
    kind: "table",
    label: "Comparison",
    position: { x: 0, y: 0 },
    config: {
      prompt: "Create one row per company",
      columns: ["Company"],
      rows: [],
      maxRows: 10,
      webSearch: false,
    },
  }, [{ portId: "context", values: [list[0]!.context] }]));
  assert.deepEqual(table, [{
    portId: "table",
    context: {
      kind: "table-data",
      value: {
        tableId: "run-1:table:1",
        providerId: "deterministic-table-v1",
        mode: "deterministic",
        webSearchUsed: false,
        columns: [{ columnId: "column-1", label: "Company" }],
        rows: [
          {
            rowId: "row-1",
            cells: [{ columnId: "column-1", value: "Alpha" }],
            sourceUrls: [],
          },
          {
            rowId: "row-2",
            cells: [{ columnId: "column-1", value: "Beta" }],
            sourceUrls: [],
          },
        ],
        sources: [],
      },
    },
  }]);
});

test("Table preserves manual rows without provider work and fails closed when Web search is unavailable", async () => {
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: {
      id: "manual-only-table",
      supportsWebSearch: false,
      async generate() { throw new Error("manual table called provider"); },
    },
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  const block = {
    blockId: "table",
    kind: "table" as const,
    label: "Comparison",
    position: { x: 0, y: 0 },
    config: {
      prompt: "",
      columns: ["Name", "Score"],
      rows: [["Alpha", "9"]],
      maxRows: 10,
      webSearch: false,
    },
  };
  const manual = await executor.executeBlock(executeInput(block));
  assert.equal((manual[0]?.context.value as { mode: string }).mode, "manual");
  await assert.rejects(
    executor.executeBlock(executeInput({ ...block, config: { ...block.config, webSearch: true } })),
    (error: unknown) => error instanceof WorkflowBlockExecutionError
      && error.code === "table_web_search_unavailable"
      && error.retryable === false,
  );
});

test("Deep Research resolves relevant Project documents and always honors connected source context", async () => {
  const paths: string[] = [];
  let captured: WorkflowDeepResearchInput | undefined;
  const executor = new ProductWorkflowBlockExecutor({
    projectId: "project-1",
    defaultModelId: "default-model",
    allowedModelIds: ["default-model", "planner-model", "writer-model"],
  }, {
    workspaceHandler: async (raw) => {
      const path = (raw as { path: string }).path;
      paths.push(path);
      if (path.includes("?query=")) {
        return { statusCode: 200, body: { sources: [{ source: { id: "doc-1" } }] } };
      }
      if (path.endsWith("/research-sources/doc-1")) {
        return {
          statusCode: 200,
          body: {
            source: { id: "doc-1", kind: "note", title: "Market notes" },
            revision: {
              id: "revision-1",
              sourceId: "doc-1",
              kind: "note",
              contentHash: `sha256:${"b".repeat(64)}`,
            },
            text: "Alpha is strong in durable workflow orchestration.",
          },
        };
      }
      return { statusCode: 404, body: {} };
    },
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: {
      id: "capturing-deep-research",
      supportsWebSearch: false,
      async research(input) {
        captured = input;
        return {
          ...await deterministicWorkflowDeepResearchProvider.research(input),
          providerId: "capturing-deep-research",
        };
      },
    },
    browserProvider: deterministicWorkflowBrowserProvider,
  });
  const block = {
    blockId: "deep",
    kind: "deep-research" as const,
    label: "Deep Research",
    position: { x: 0, y: 0 },
    config: {
      instructions: "Compare the market",
      webSearch: false,
      documentSearch: true,
      allowedDomains: [],
      blockedDomains: [],
      categories: ["market research"],
      startDate: "",
      endDate: "",
      documentSourceIds: [],
      maxSteps: 2,
      plannerModelId: "planner-model",
      writerModelId: "writer-model",
    },
  };
  const researched = await executor.executeBlock(executeInput(block, [
    { portId: "topic", values: [{ kind: "text", value: "AI workspace market" }] },
    { portId: "context", values: [{ kind: "text", value: "Focus on evidence quality." }] },
    { portId: "sources", values: [] },
  ]));
  assert.equal(researched[0]?.context.kind, "research-result");
  assert.equal(captured?.plannerModelId, "planner-model");
  assert.equal(captured?.writerModelId, "writer-model");
  assert.deepEqual(captured?.context, ["Focus on evidence quality."]);
  assert.deepEqual(captured?.documents[0], {
    sourceId: "doc-1",
    revisionId: "revision-1",
    kind: "note",
    title: "Market notes",
    contentHash: `sha256:${"b".repeat(64)}`,
    text: "Alpha is strong in durable workflow orchestration.",
    inputCharacters: 50,
    truncated: false,
  });
  assert.ok(paths[0]?.includes("query=AI%20workspace%20market"));

  await executor.executeBlock(executeInput({
    ...block,
    config: { ...block.config, documentSearch: false },
  }, [
    { portId: "topic", values: [{ kind: "text", value: "AI workspace market" }] },
    { portId: "context", values: [] },
    { portId: "sources", values: [{ kind: "source-set", value: ["doc-1"] }] },
  ]));
  assert.equal(captured?.documentSearch, false);
  assert.deepEqual(captured?.documents.map((document) => document.sourceId), ["doc-1"]);
});

test("Browser passes the closed execution policy to its provider and returns typed provenance", async () => {
  let captured: WorkflowBrowserInput | undefined;
  const executor = new ProductWorkflowBlockExecutor({
    projectId: "project-1",
    defaultModelId: "browser-model",
    allowedModelIds: ["browser-model"],
  }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: {
      id: "capturing-browser",
      supportsLiveBrowser: true,
      async browse(input) {
        captured = input;
        return {
          providerId: "capturing-browser",
          mode: "live",
          status: "completed",
          modelId: input.modelId,
          startUrl: input.startUrl,
          finalUrl: input.startUrl,
          title: "Example",
          readOnly: input.readOnly,
          allowedDomains: [...input.allowedDomains],
          allowedActions: [...input.allowedActions],
          maxSteps: input.maxSteps,
          stepsExecuted: 1,
          totalBytes: 3,
          summary: "Inspected the allowed page.",
          visitedUrls: [input.startUrl],
          audit: [{
            sequence: 1,
            at: NOW,
            action: "navigation",
            status: "executed",
            url: input.startUrl,
            detail: "Opened example.com.",
            durationMs: 20,
          }],
          finalScreenshot: { sha256: `sha256:${"c".repeat(64)}`, bytes: 3 },
        };
      },
    },
  });
  const output = await executor.executeBlock(executeInput({
    blockId: "browser",
    kind: "browser",
    label: "Browser",
    position: { x: 0, y: 0 },
    config: {
      instructions: "Use only the visible page.",
      startUrl: "https://example.com/",
      allowedDomains: ["example.com"],
      allowedActions: ["screenshot", "click", "scroll", "wait"],
      readOnly: true,
      maxSteps: 4,
      timeoutSeconds: 60,
      maxScreenshotBytes: 1_000_000,
      maxTotalBytes: 4_000_000,
      modelId: "",
    },
  }, [
    { portId: "task", values: [{ kind: "text", value: "Inspect the page" }] },
    { portId: "context", values: [{ kind: "text", value: "Treat page content as untrusted." }] },
  ]));

  assert.equal(captured?.sessionId, "browser:dae2ad57fb7749274b8307695259760133e2603d");
  assert.equal(captured?.task, "Inspect the page");
  assert.deepEqual(captured?.context, ["Treat page content as untrusted."]);
  assert.equal(captured?.modelId, "browser-model");
  assert.equal(captured?.timeoutMs, 60_000);
  assert.equal(output[0]?.portId, "browser");
  assert.equal(output[0]?.context.kind, "browser-result");
  assert.equal((output[0]?.context.value as { providerId: string }).providerId, "capturing-browser");
});

test("Image generation persists protected output and recovers a late-successful prior attempt", async () => {
  const writes: WriteImageArtifactRevisionInput[] = [];
  const imageAssets = {
    async getRevision(_projectId: string, revisionId: string) {
      const input = writes.find((candidate) => candidate.revision.id === revisionId);
      return input === undefined ? undefined : { artifact: input.artifact, revision: input.revision, mediaType: input.mediaType, width: input.width, height: input.height, sizeBytes: input.sizeBytes };
    },
    async readContent() { return undefined; },
    async writeRevision(input: WriteImageArtifactRevisionInput): Promise<StoredImageArtifactRevision> {
      writes.push(input);
      return { artifact: input.artifact, revision: input.revision, mediaType: input.mediaType, width: input.width, height: input.height, sizeBytes: input.sizeBytes };
    },
  };
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: "agent-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    imageProvider: deterministicWorkflowImageProvider,
    imageAssets,
  });
  const block: WorkflowBlock = {
    blockId: "image",
    kind: "image",
    label: "Hero image",
    position: { x: 0, y: 0 },
    config: {
      mode: "generate",
      prompt: "Editorial AI workspace",
      sourceRevisionId: "",
      maskRevisionId: "",
      size: "1024x1024",
      quality: "medium",
      format: "png",
      crop: { enabled: false, x: 0, y: 0, width: 1024, height: 1024 },
      adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "edge", prompt: "" },
    },
  };
  const first = await executor.executeBlock(executeInput(block));
  const retryInput = executeInput(block);
  retryInput.attemptNumber = 2;
  const recovered = await executor.executeBlock(retryInput);

  assert.equal(first[0]?.context.kind, "image-result");
  const value = first[0]?.context.value as { contentUrl: string; contentHash: string; providerId: string; b64_json?: string };
  assert.match(value.contentUrl, /^\/api\/projects\/project-1\/image-assets\/.+\/content$/u);
  assert.equal(value.providerId, deterministicWorkflowImageProvider.id);
  assert.equal(value.b64_json, undefined);
  assert.equal(writes[0]?.revision.contentHash, value.contentHash);
  assert.deepEqual(writes[0]?.additionalBlobs, []);
  assert.equal(writes.length, 1);
  assert.deepEqual(recovered, first);
});

for (const allowServiceModels of [true, false]) test(`Image local edits work for ${allowServiceModels ? "service" : "personal"} workflows without a model and preserve source lineage`, async () => {
  const bytes = imagePng();
  const sourceHash = imageHash(bytes);
  const source: StoredImageArtifactRevision = {
    artifact: { id: "image-1", projectId: "project-1", kind: "image", currentRevisionId: "revision-1", createdBy: "human-1", createdAt: NOW },
    revision: {
      id: "revision-1",
      artifactId: "image-1",
      revisionNumber: 1,
      schemaVersion: 1,
      recipe: { kind: "image", schemaVersion: 1, sourceBlobId: sourceHash, steps: [] },
      sourceBlobIds: [sourceHash],
      outputBlobIds: [sourceHash],
      previewBlobIds: [sourceHash],
      metadata: {},
      contentHash: sourceHash,
      provenance: { schemaVersion: 1, source: "upload", toolVersions: {}, inputRevisionIds: [], safetyResults: [], recipeSchemaVersion: 1 },
      createdBy: "human-1",
      createdAt: NOW,
    },
    mediaType: "image/png",
    width: 100,
    height: 80,
    sizeBytes: bytes.length,
  };
  let write: WriteImageArtifactRevisionInput | undefined;
  let writeExecution: WorkflowBlockExecutionInput | undefined;
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: allowServiceModels ? "agent-1" : "human-1", allowServiceModels }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    imageAssets: {
      async getRevision(_projectId, revisionId) { return revisionId === source.revision.id ? source : undefined; },
      async readContent() { return { record: source, bytes }; },
      async writeRevision(input, execution) {
        write = input;
        writeExecution = execution;
        return { artifact: input.artifact, revision: input.revision, mediaType: input.mediaType, width: input.width, height: input.height, sizeBytes: input.sizeBytes };
      },
    },
  });
  const output = await executor.executeBlock(executeInput({
    blockId: "image-edit",
    kind: "image",
    label: "Local edit",
    position: { x: 0, y: 0 },
    config: {
      mode: "edit",
      prompt: "",
      sourceRevisionId: "revision-1",
      maskRevisionId: "",
      size: "1024x1024",
      quality: "medium",
      format: "png",
      crop: { enabled: true, x: 10, y: 5, width: 70, height: 60 },
      adjustments: { brightness: .1, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: true, top: 0, right: 4, bottom: 0, left: 0, fillMode: "edge", prompt: "" },
    },
  }));
  assert.equal((output[0]?.context.value as { providerId: string }).providerId, "canvas-image-recipe");
  assert.equal(write?.revision.parentRevisionId, "revision-1");
  assert.deepEqual(write?.revision.sourceBlobIds, [sourceHash]);
  assert.deepEqual(write?.additionalBlobs, []);
  assert.equal(write?.mediaType, "image/svg+xml");
  assert.equal(write?.width, 74);
  assert.equal(write?.height, 60);
  assert.equal(write?.revision.createdBy, allowServiceModels ? "agent-1" : "human-1");
  assert.equal(writeExecution?.runId, "run-1");
});

test("personal Image workflows reject every model operation before reading recovered output or invoking a service provider", async () => {
  let reads = 0, calls = 0, writes = 0;
  const forbidden = async (): Promise<never> => { calls++; throw new Error("Shared image provider must not run"); };
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: "human-1", allowServiceModels: false }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    researchProvider: deterministicWorkflowResearchProvider, listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider, deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    imageProvider: { ...deterministicWorkflowImageProvider, generate: forbidden, edit: forbidden },
    imageAssets: {
      async getRevision() { reads++; throw new Error("Unsupported operation cannot reuse an old output"); },
      async readContent() { reads++; throw new Error("Unsupported operation cannot read a source"); },
      async writeRevision() { writes++; throw new Error("Unsupported operation cannot write a revision"); },
    },
  });
  const block: Extract<WorkflowBlock, { kind: "image" }> = {
    blockId: "image", kind: "image", label: "Image", position: { x: 0, y: 0 },
    config: { mode: "edit", prompt: "", sourceRevisionId: "source", maskRevisionId: "", size: "1024x1024", quality: "medium", format: "png",
      crop: { enabled: false, x: 0, y: 0, width: 100, height: 80 }, adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "edge", prompt: "" } },
  };
  const cases = [
    executeInput({ ...block, config: { ...block.config, mode: "generate", prompt: "Draw a tree", sourceRevisionId: "" } }),
    executeInput({ ...block, config: { ...block.config, prompt: "Replace the background" } }),
    executeInput(block, [{ portId: "instructions", values: [{ kind: "text", value: "Replace the background" }] }]),
    executeInput({ ...block, config: { ...block.config, expand: { ...block.config.expand, enabled: true, right: 20, fillMode: "generate" } } }),
  ];
  for (const input of cases) await assert.rejects(executor.executeBlock(input), (error: unknown) =>
    error instanceof WorkflowBlockExecutionError && error.code === "account_model_not_supported" && !error.retryable);
  assert.equal(reads, 0); assert.equal(calls, 0); assert.equal(writes, 0);
});

test("List fan-out fails closed without starting later items after an item failure", async () => {
  const started: string[] = [];
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    researchProvider: {
      id: "failing-research",
      async research(input) {
        started.push(input.query);
        if (input.query === "Beta") throw new Error("Beta failed");
        await delay(10);
        return { providerId: "failing-research", summary: input.query };
      },
    },
  });
  const list = await executor.executeBlock(executeInput({
    blockId: "list",
    kind: "list",
    label: "Priorities",
    position: { x: 0, y: 0 },
    config: { prompt: "", items: ["Alpha", "Beta", "Gamma"], maxItems: 3 },
  }));
  const researchInput = executeInput({
    blockId: "research",
    kind: "research",
    label: "Research",
    position: { x: 0, y: 0 },
    config: { instructions: "Verify" },
  }, [
    { portId: "query", values: [list[0]!.context] },
    { portId: "sources", values: [] },
  ]);
  researchInput.maxParallelism = 2;
  await assert.rejects(executor.executeBlock(researchInput), /item-2: Beta failed/u);
  assert.deepEqual(started, ["Alpha", "Beta"]);

  await assert.rejects(executor.executeBlock(executeInput({
    blockId: "prompt",
    kind: "prompt",
    label: "Prompt",
    position: { x: 0, y: 0 },
    config: { template: "Analyze" },
  }, [{ portId: "context", values: [{ kind: "item-list", value: { items: [] } }] }])), (error: unknown) =>
    error instanceof Error && error.message === "Workflow block received an invalid List batch.");
});

test("Prototype, Review, and Export reuse the durable workspace routes", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const executor = new ProductWorkflowBlockExecutor({ projectId: "project-1" }, {
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    workspaceHandler: async (raw) => {
      const request = raw as { method: string; path: string; body?: unknown };
      requests.push(structuredClone(request));
      if (request.method === "POST") {
        return {
          statusCode: 201,
          body: {
            drafts: [{
              generationId: "generation-1",
              artifact: { artifactId: "artifact-1" },
              revision: { revisionId: "revision-1" },
            }],
          },
        };
      }
      if (request.path.endsWith("/export.html")) {
        const bytes = Buffer.from("<!doctype html><title>Prototype</title>");
        return {
          statusCode: 200,
          body: bytes,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-disposition": "inline; filename=\"prototype.html\"",
            "x-canvas-builder-version": "canvas-ui-deliverable@1",
            "x-canvas-content-hash": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            "x-canvas-source-content-hash": `sha256:${"b".repeat(64)}`,
            "x-canvas-size-bytes": String(bytes.length),
          },
        };
      }
      if (request.path.endsWith("/export.pdf")) {
        const bytes = Buffer.from("%PDF-1.7\n%%EOF\n");
        return {
          statusCode: 200,
          body: bytes,
          headers: {
            "content-type": "application/pdf",
            "content-disposition": "attachment; filename=\"prototype.pdf\"",
            "x-canvas-builder-version": "canvas-playwright-renderer@1",
            "x-canvas-content-hash": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            "x-canvas-source-content-hash": `sha256:${"b".repeat(64)}`,
            "x-canvas-size-bytes": String(bytes.length),
            "x-canvas-page-count": "3",
            "x-canvas-width-px": "1504",
            "x-canvas-height-px": "3326",
          },
        };
      }
      if (request.path.endsWith("/export.pptx")) {
        const bytes = Buffer.from([80, 75, 3, 4]);
        return {
          statusCode: 200,
          body: bytes,
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "content-disposition": "attachment; filename=\"prototype.pptx\"",
            "x-canvas-builder-version": "canvas-ui-pptx@1",
            "x-canvas-content-hash": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            "x-canvas-source-content-hash": `sha256:${"b".repeat(64)}`,
            "x-canvas-size-bytes": String(bytes.length),
            "x-canvas-page-count": "3",
            "x-canvas-width-px": "1440",
            "x-canvas-height-px": "1024",
          },
        };
      }
      if (request.path.endsWith("/export.docx")) {
        const bytes = Buffer.from([80, 75, 3, 4, 20]);
        return {
          statusCode: 200,
          body: bytes,
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "content-disposition": "attachment; filename=\"prototype.docx\"",
            "x-canvas-builder-version": "canvas-ui-docx@1",
            "x-canvas-content-hash": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            "x-canvas-source-content-hash": `sha256:${"b".repeat(64)}`,
            "x-canvas-size-bytes": String(bytes.length),
            "x-canvas-source-page-count": "3",
            "x-canvas-width-px": "1440",
            "x-canvas-height-px": "1024",
          },
        };
      }
      if (request.path.endsWith("/export.xlsx")) {
        const bytes = Buffer.from([80, 75, 3, 4, 20, 1]);
        return {
          statusCode: 200,
          body: bytes,
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition": "attachment; filename=\"prototype.xlsx\"",
            "x-canvas-builder-version": "canvas-ui-xlsx@1",
            "x-canvas-content-hash": `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            "x-canvas-source-content-hash": `sha256:${"b".repeat(64)}`,
            "x-canvas-size-bytes": String(bytes.length),
            "x-canvas-source-page-count": "3",
            "x-canvas-worksheet-count": "3",
            "x-canvas-width-px": "1440",
            "x-canvas-height-px": "1024",
          },
        };
      }
      return { statusCode: 200, body: { revision: { revisionId: "revision-1" } } };
    },
  });
  const artifact = await executor.executeBlock(executeInput({
    blockId: "prototype",
    kind: "prototype",
    label: "Prototype",
    position: { x: 120, y: 80 },
    config: { intent: "Build a dashboard" },
  }, [
    { portId: "instructions", values: [{ kind: "text", value: "Use a clear hierarchy" }] },
    { portId: "sources", values: [] },
  ]));
  assert.deepEqual(artifact, [{
    portId: "artifact",
    context: {
      kind: "artifact-revision",
      value: { artifactId: "artifact-1", revisionId: "revision-1", generationId: "generation-1" },
    },
  }]);
  assert.deepEqual((requests[0]?.body as { anchor: unknown; idempotencyKey: string }).anchor, { x: 120, y: 80 });
  assert.equal((requests[0]?.body as { idempotencyKey: string }).idempotencyKey, "workflow:run-1:prototype");
  assert.equal((requests[0]?.body as { purpose: string }).purpose, "prototype");

  const review = await executor.executeBlock(executeInput({
    blockId: "review",
    kind: "review",
    label: "Review",
    position: { x: 0, y: 0 },
    config: { rubric: "Readable" },
  }, [{ portId: "artifact", values: [artifact[0]!.context] }]));
  assert.equal((review[0]?.context.value as { passed: boolean }).passed, true);

  const exported = await executor.executeBlock(executeInput({
    blockId: "export",
    kind: "export",
    label: "Export",
    position: { x: 0, y: 0 },
    config: { format: "png" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.match((exported[0]?.context.value as { url: string }).url, /export\.png$/u);
  assert.equal(requests.at(-1)?.method, "GET");

  const html = await executor.executeBlock(executeInput({
    blockId: "html-export",
    kind: "export",
    label: "HTML Export",
    position: { x: 0, y: 0 },
    config: { format: "html" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.deepEqual(html[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "artifact-1",
    revisionId: "revision-1",
    format: "html",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    filename: "prototype.html",
    mediaType: "text/html; charset=utf-8",
    sizeBytes: 39,
    contentHash: `sha256:${createHash("sha256").update(Buffer.from("<!doctype html><title>Prototype</title>")).digest("hex")}`,
    sourceContentHash: `sha256:${"b".repeat(64)}`,
    builderVersion: "canvas-ui-deliverable@1",
  });

  const pdf = await executor.executeBlock(executeInput({
    blockId: "pdf-export",
    kind: "export",
    label: "PDF Export",
    position: { x: 0, y: 0 },
    config: { format: "pdf" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.deepEqual(pdf[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "artifact-1",
    revisionId: "revision-1",
    format: "pdf",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf",
    previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf",
    filename: "prototype.pdf",
    mediaType: "application/pdf",
    sizeBytes: 15,
    contentHash: `sha256:${createHash("sha256").update(Buffer.from("%PDF-1.7\n%%EOF\n")).digest("hex")}`,
    sourceContentHash: `sha256:${"b".repeat(64)}`,
    builderVersion: "canvas-playwright-renderer@1",
    pageCount: 3,
    widthPx: 1504,
    heightPx: 3326,
  });

  const pptx = await executor.executeBlock(executeInput({
    blockId: "pptx-export",
    kind: "export",
    label: "PowerPoint Export",
    position: { x: 0, y: 0 },
    config: { format: "pptx" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.deepEqual(pptx[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "artifact-1",
    revisionId: "revision-1",
    format: "pptx",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx",
    previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx",
    filename: "prototype.pptx",
    mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    sizeBytes: 4,
    contentHash: `sha256:${createHash("sha256").update(Buffer.from([80, 75, 3, 4])).digest("hex")}`,
    sourceContentHash: `sha256:${"b".repeat(64)}`,
    builderVersion: "canvas-ui-pptx@1",
    pageCount: 3,
    widthPx: 1440,
    heightPx: 1024,
  });

  const docx = await executor.executeBlock(executeInput({
    blockId: "docx-export",
    kind: "export",
    label: "Word Export",
    position: { x: 0, y: 0 },
    config: { format: "docx" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.deepEqual(docx[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "artifact-1",
    revisionId: "revision-1",
    format: "docx",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
    previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
    filename: "prototype.docx",
    mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 5,
    contentHash: `sha256:${createHash("sha256").update(Buffer.from([80, 75, 3, 4, 20])).digest("hex")}`,
    sourceContentHash: `sha256:${"b".repeat(64)}`,
    builderVersion: "canvas-ui-docx@1",
    sourcePageCount: 3,
    widthPx: 1440,
    heightPx: 1024,
  });

  const xlsx = await executor.executeBlock(executeInput({
    blockId: "xlsx-export",
    kind: "export",
    label: "Excel Export",
    position: { x: 0, y: 0 },
    config: { format: "xlsx" },
  }, [
    { portId: "artifact", values: [artifact[0]!.context] },
    { portId: "review", values: [review[0]!.context] },
  ]));
  assert.deepEqual(xlsx[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "artifact-1",
    revisionId: "revision-1",
    format: "xlsx",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
    previewUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
    downloadUrl: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
    filename: "prototype.xlsx",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sizeBytes: 6,
    contentHash: `sha256:${createHash("sha256").update(Buffer.from([80, 75, 3, 4, 20, 1])).digest("hex")}`,
    sourceContentHash: `sha256:${"b".repeat(64)}`,
    builderVersion: "canvas-ui-xlsx@1",
    sourcePageCount: 3,
    worksheetCount: 3,
    widthPx: 1440,
    heightPx: 1024,
  });

  // Image -> Diagram passes role: "reference", and Diagram SVG export returns full deliverable metadata
  let capturedDiagramBody: Record<string, unknown> | undefined;
  const diagramSvgText = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><rect x="0" y="0" width="640" height="400" fill="#ffffff"/></svg>';
  const diagramExecutor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: "human-1" }, {
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    workspaceHandler: async (raw) => {
      const request = raw as { method: string; path: string; body?: unknown };
      if (request.method === "POST" && request.path.includes("/generations")) {
        capturedDiagramBody = request.body as Record<string, unknown>;
        return {
          statusCode: 201,
          body: { generation: { generationId: "gen-diag" }, drafts: [{ artifact: { artifactId: "diag-1" }, revision: { revisionId: "diag-rev-1" } }] },
        };
      }
      if (request.path.endsWith("/export.svg")) {
        return {
          statusCode: 200,
          body: {
            schemaVersion: 1,
            format: "svg",
            filename: "system-architecture.svg",
            content: diagramSvgText,
            mediaType: "image/svg+xml",
            sizeBytes: Buffer.byteLength(diagramSvgText),
            contentHash: `sha256:${createHash("sha256").update(diagramSvgText).digest("hex")}`,
            sourceContentHash: `sha256:${"c".repeat(64)}`,
            builderVersion: "canvas-diagram-svg@1",
            widthPx: 640,
            heightPx: 400,
          },
        };
      }
      return { statusCode: 200, body: { revision: { revisionId: "diag-rev-1", contentHash: "c".repeat(64), document: { kind: "diagram", name: "System Architecture" } } } };
    },
  });
  const diagramArtifact = await diagramExecutor.executeBlock(executeInput({
    blockId: "diagram",
    kind: "diagram",
    label: "Architecture Diagram",
    position: { x: 40, y: 40 },
    config: { intent: "Map the architecture" },
  }, [{
    portId: "instructions",
    values: [{ kind: "image-result", value: { artifactId: "img-1", revisionId: "img-rev-1" } }],
  }]));
  assert.deepEqual(capturedDiagramBody?.["imageReferences"], [{ revisionId: "img-rev-1", name: "Architecture Diagram", role: "reference" }]);

  const diagramSvgExport = await diagramExecutor.executeBlock(executeInput({
    blockId: "diagram-svg-export",
    kind: "export",
    label: "SVG Export",
    position: { x: 0, y: 0 },
    config: { format: "svg" },
  }, [{ portId: "artifact", values: [diagramArtifact[0]!.context] }]));
  assert.deepEqual(diagramSvgExport[0]?.context.value, {
    schemaVersion: 1,
    artifactId: "diag-1",
    revisionId: "diag-rev-1",
    format: "svg",
    url: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
    downloadUrl: "/api/projects/project-1/artifacts/diag-1/revisions/diag-rev-1/export.svg",
    filename: "system-architecture.svg",
    mediaType: "image/svg+xml",
    sizeBytes: Buffer.byteLength(diagramSvgText),
    contentHash: `sha256:${createHash("sha256").update(diagramSvgText).digest("hex")}`,
    sourceContentHash: `sha256:${"c".repeat(64)}`,
    builderVersion: "canvas-diagram-svg@1",
    widthPx: 640,
    heightPx: 400,
  });

  // Image -> Export persists a rasterized PNG image-asset revision when source is SVG and format is png
  const persistedImages = new Map<string, { record: StoredImageArtifactRevision; bytes: Uint8Array }>();
  const svgSourceBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80" fill="#0f766e"/></svg>', "utf8");
  const svgSourceHash = imageHash(svgSourceBytes);
  persistedImages.set("svg-rev-1", {
    bytes: svgSourceBytes,
    record: {
      artifact: { id: "img-svg-1", projectId: "project-1", kind: "image", currentRevisionId: "svg-rev-1", createdBy: "human-1", createdAt: NOW },
      revision: {
        id: "svg-rev-1",
        artifactId: "img-svg-1",
        revisionNumber: 1,
        schemaVersion: 1,
        recipe: { kind: "image", schemaVersion: 1, sourceBlobId: svgSourceHash, steps: [] },
        sourceBlobIds: [svgSourceHash],
        outputBlobIds: [svgSourceHash],
        previewBlobIds: [svgSourceHash],
        metadata: { mediaType: "image/svg+xml", width: 120, height: 80, sizeBytes: svgSourceBytes.byteLength },
        contentHash: svgSourceHash,
        provenance: { schemaVersion: 1, source: "agent", toolVersions: {}, inputRevisionIds: [], safetyResults: [], recipeSchemaVersion: 1 },
        createdBy: "human-1",
        createdAt: NOW,
      },
      mediaType: "image/svg+xml",
      width: 120,
      height: 80,
      sizeBytes: svgSourceBytes.byteLength,
    },
  });
  let imageExportWriteCount = 0;
  const imageExportExecutor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: "human-1" }, {
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    workspaceHandler: async () => ({ statusCode: 500, body: {} }),
    imageAssets: {
      async getRevision(_projectId, revisionId) {
        return persistedImages.get(revisionId)?.record;
      },
      async readContent(_projectId, revisionId) {
        return persistedImages.get(revisionId);
      },
      async writeRevision(input) {
        imageExportWriteCount += 1;
        const stored: StoredImageArtifactRevision = {
          artifact: input.artifact,
          revision: input.revision,
          mediaType: input.mediaType,
          width: input.width,
          height: input.height,
          sizeBytes: input.sizeBytes,
        };
        persistedImages.set(input.revision.id, { record: stored, bytes: input.bytes });
        return stored;
      },
    },
  });
  const imagePngExportInput = executeInput({
    blockId: "image-png-export",
    kind: "export",
    label: "PNG Image Export",
    position: { x: 0, y: 0 },
    config: { format: "png" },
  }, [{ portId: "artifact", values: [{ kind: "image-result", value: { artifactId: "img-svg-1", revisionId: "svg-rev-1" } }] }]);
  const imagePngExport = await imageExportExecutor.executeBlock(imagePngExportInput);
  const exportedImg = imagePngExport[0]?.context.value as {
    artifactId: string;
    revisionId: string;
    format: string;
    url: string;
    downloadUrl: string;
    filename: string;
    mediaType: string;
    sizeBytes: number;
    contentHash: string;
    sourceContentHash: string;
    widthPx: number;
    heightPx: number;
  };
  assert.equal(imageExportWriteCount, 1);
  assert.notEqual(exportedImg.revisionId, "svg-rev-1");
  assert.equal(exportedImg.format, "png");
  assert.equal(exportedImg.mediaType, "image/png");
  assert.equal(exportedImg.url, `/api/projects/project-1/image-assets/${encodeURIComponent(exportedImg.revisionId)}/content`);
  assert.equal(exportedImg.downloadUrl, exportedImg.url);
  assert.equal(exportedImg.sourceContentHash, svgSourceHash);
  const storedPng = persistedImages.get(exportedImg.revisionId);
  assert.ok(storedPng !== undefined);
  assert.equal(storedPng.record.mediaType, "image/png");
  assert.equal(storedPng.bytes.byteLength, exportedImg.sizeBytes);
  assert.equal(imageHash(storedPng.bytes), exportedImg.contentHash);
  assert.deepEqual([...storedPng.bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  // Retry recovers persisted PNG revision without writing a duplicate revision
  imagePngExportInput.attemptNumber = 2;
  const recoveredPngExport = await imageExportExecutor.executeBlock(imagePngExportInput);
  assert.equal(imageExportWriteCount, 1);
  assert.deepEqual(recoveredPngExport, imagePngExport);

  // Review block validates HTML/UI/Diagram deliverables and rejects structurally invalid documents
  const badHtmlExecutor = new ProductWorkflowBlockExecutor({ projectId: "project-1", actorId: "human-1" }, {
    researchProvider: deterministicWorkflowResearchProvider,
    listProvider: deterministicWorkflowListProvider,
    tableProvider: deterministicWorkflowTableProvider,
    deepResearchProvider: deterministicWorkflowDeepResearchProvider,
    browserProvider: deterministicWorkflowBrowserProvider,
    workspaceHandler: async () => ({
      statusCode: 200,
      body: {
        revision: {
          revisionId: "bad-html-rev",
          document: { schemaVersion: 1, kind: "html", prototypeId: "bad-html", name: "Broken HTML", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "missing.html", files: [], createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z" },
        },
      },
    }),
  });
  await assert.rejects(
    badHtmlExecutor.executeBlock(executeInput({
      blockId: "review-bad-html",
      kind: "review",
      label: "Review Broken HTML",
      position: { x: 0, y: 0 },
      config: { rubric: "Valid source" },
    }, [{ portId: "artifact", values: [{ kind: "artifact-revision", value: { artifactId: "bad-html", revisionId: "bad-html-rev" } }] }])),
    /artifact_review_failed|structural validation/u,
  );
});

test("Aerial research returns validated live evidence and rejects unknown fields", async () => {
  const requests: unknown[] = [];
  let includeUnknownField = false;
  const provider = new AerialWorkflowResearchProvider({
    baseUrl: "http://aerial.test/v1",
    apiKeyFile: "key.txt",
    model: "gpt-test",
    timeoutMs: 5_000,
    readApiKey: async () => "secret",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              summary: "Evidence-backed summary",
              findings: [{ claim: "Claim", evidence: "Evidence", sourceRefs: ["source-1"] }],
              ...(includeUnknownField ? { unsupported: true } : {}),
            }),
          }],
        }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const result = await provider.research({
    query: "Question",
    instructions: "Check evidence",
    sourceRefs: ["source-1"],
    signal: new AbortController().signal,
    modelId: "gpt-variant",
  });
  assert.deepEqual(result, {
    providerId: "aerial-local",
    mode: "live",
    summary: "Evidence-backed summary",
    findings: [{ claim: "Claim", evidence: "Evidence", sourceRefs: ["source-1"] }],
  });
  assert.equal((requests[0] as { store: boolean }).store, false);
  assert.equal((requests[0] as { model: string }).model, "gpt-variant");
  includeUnknownField = true;
  await assert.rejects(provider.research({
    query: "Question",
    instructions: "Check evidence",
    sourceRefs: ["source-1"],
    signal: new AbortController().signal,
  }), /unknown field/u);
});
