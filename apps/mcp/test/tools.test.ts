import assert from "node:assert/strict";
import test from "node:test";

import { CanvasApiError } from "@societas/canvas-sdk";
import { validateEditableArtifactDocument } from "@societas/editable-artifact-contracts";
import { evaluateUiPrototype, type UiPrototypeDocument } from "@societas/prototype-artifacts";

import {
  CANVAS_MCP_TOOLS,
  callCanvasMcpTool,
  type CanvasClientPort,
  McpInvalidParamsError,
} from "../src/tools.js";

function client(calls: Array<{ method: string; args: unknown[] }>): CanvasClientPort {
  return new Proxy({}, {
    get(_target, property) {
      return async (...args: unknown[]) => {
        calls.push({ method: String(property), args });
        if (property === "getArtifactExport") {
          return {
            kind: "binary",
            format: "pdf",
            bytes: new Uint8Array([1, 2, 3]),
            mediaType: "application/pdf",
            filename: "report.pdf",
            contentHash: "sha256:test",
          };
        }
        return { schemaVersion: 1, method: String(property) };
      };
    },
  }) as CanvasClientPort;
}

test("publishes a unique closed project tool surface with mutation annotations", () => {
  assert.equal(CANVAS_MCP_TOOLS.length, 49);
  assert.equal(new Set(CANVAS_MCP_TOOLS.map((tool) => tool.name)).size, 49);
  assert.equal(CANVAS_MCP_TOOLS.find(tool => tool.name === "open_canvas")?._meta?.ui.resourceUri, "ui://societas-canvas/workbench-v1.html");
  assert.ok(CANVAS_MCP_TOOLS.every((tool) => tool.inputSchema["additionalProperties"] === false));
  assert.equal(CANVAS_MCP_TOOLS.find((tool) => tool.name === "list_graphs")?.annotations.readOnlyHint, true);
  assert.equal(CANVAS_MCP_TOOLS.find((tool) => tool.name === "save_graph")?.annotations.destructiveHint, true);
  assert.equal(CANVAS_MCP_TOOLS.find((tool) => tool.name === "start_run")?.annotations.idempotentHint, true);
  assert.equal(CANVAS_MCP_TOOLS.find((tool) => tool.name === "create_document")?.annotations.idempotentHint, true);
  assert.match(CANVAS_MCP_TOOLS.find((tool) => tool.name === "upload_artifact_resource")?.description ?? "", /Poster: <=5 MiB image, <=4 MiB font, <=6 MiB total; Scene GLB: <=8 MiB/u);
});

test("automation and native job tools use the authenticated project and scoped arguments", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = { projectId: "project-1", client: client(calls) };
  const invocations = [
    ["create_native_export", { artifactId: "poster", revisionId: "rev", format: "poster", options: {}, idempotencyKey: "export" }, "createNativeExport"],
    ["get_native_export", { exportId: "job" }, "getNativeExport"],
    ["retry_native_export", { exportId: "job" }, "retryNativeExport"],
    ["cancel_native_export", { exportId: "job" }, "cancelNativeExport"],
    ["list_schedules", { graphId: "g" }, "listSchedules"],
    ["create_schedule", { graphId: "g", name: "Daily", cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" }, idempotencyKey: "schedule" }, "createSchedule"],
    ["get_schedule", { scheduleId: "s" }, "getSchedule"],
    ["pause_schedule", { scheduleId: "s" }, "pauseSchedule"],
    ["resume_schedule", { scheduleId: "s" }, "resumeSchedule"],
    ["list_schedule_triggers", { scheduleId: "s" }, "listScheduleTriggers"],
    ["list_webhooks", {}, "listWebhooks"],
    ["list_webhook_deliveries", { subscriptionId: "w" }, "listWebhookDeliveries"],
    ["disable_webhook", { subscriptionId: "w" }, "disableWebhook"],
  ] as const;
  for (const [name, args, expected] of invocations) {
    const result = await callCanvasMcpTool(name, args, context);
    assert.equal(result.isError, undefined, name);
    assert.equal(calls.at(-1)?.method, expected);
    assert.equal(calls.at(-1)?.args[0], context.projectId);
  }
  await assert.rejects(callCanvasMcpTool("list_schedules", { projectId: "elsewhere" }, context), McpInvalidParamsError);
  await assert.rejects(callCanvasMcpTool("create_native_export", { format: "poster", options: { width: 32 }, idempotencyKey: "job" }, context), McpInvalidParamsError);
  await assert.rejects(
    callCanvasMcpTool("create_native_export", { artifactId: "scene-1", revisionId: "rev-1", format: "png", options: { width: 640, height: 480 }, idempotencyKey: "scene-png" }, context),
    (error: unknown) => error instanceof McpInvalidParamsError && /export\.options\.viewId/u.test(error.message),
  );
  await assert.rejects(callCanvasMcpTool("delete_canvas", { boardId: "one" }, context), McpInvalidParamsError);
  assert.equal(calls.length, invocations.length);
});

test("keeps signing material out of tool content and honors read-only Project snapshots", async () => {
  const api = {
    listCanvases: async () => ({ canvases: [{ canvasId: "one" }], readOnly: true }),
    getCanvas: async () => ({ boardId: "one", board: { id: "one" } }),
    createWebhook: async () => ({ webhook: { name: "Hook" }, secret: "fixture-signing-value" }),
    downloadNativeExport: async () => ({ bytes: new Uint8Array([1, 2, 3]), mediaType: "model/stl" }),
  } as unknown as CanvasClientPort;
  const context = { projectId: "project-1", client: api };
  const opened = await callCanvasMcpTool("open_canvas", {}, context);
  assert.equal(opened.structuredContent?.readOnly, true);
  assert.doesNotMatch(JSON.stringify(opened._meta), /create_webhook/u);
  const args = { name: "Hook", endpointUrl: "https://events.example/hook", eventTypes: ["workflow.run.started.v1"], idempotencyKey: "hook-1" };
  const result = await callCanvasMcpTool("create_webhook", args, context);
  assert.deepEqual(CANVAS_MCP_TOOLS.find(tool => tool.name === "create_webhook")?._meta?.ui.visibility, ["app"]);
  assert.equal(result._meta?.signingSecret, "fixture-signing-value");
  assert.doesNotMatch(JSON.stringify([result.content, result.structuredContent]), /fixture-signing-value/u);
  await assert.rejects(callCanvasMcpTool("create_webhook", { ...args, endpointUrl: "http://events.example" }, context), /HTTPS/u);
  assert.equal((await callCanvasMcpTool("download_native_export", { exportId: "job" }, context)).structuredContent?.base64, "AQID");
  await assert.rejects(callCanvasMcpTool("download_native_export", { exportId: "job" }, { ...context, maxExportBytes: 2 }), /MCP_MAX_EXPORT_BYTES/u);
});

test("resource tools bind project scope and preserve exact version/CAS identities", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = { client: client(calls), projectId: "trusted-project" };
  const mutation = { operation: "pin", mutationId: "stable", clientTimestamp: "2026-10-30T00:00:00.000Z", target: { placementId: "p", artifactId: "a", revisionId: "r1", elementRevision: 7 }, revisionId: "r2" };
  await callCanvasMcpTool("list_resources", { limit: 20, cursor: "cursor" }, context);
  await callCanvasMcpTool("list_resource_revisions", { artifactId: "a" }, context);
  await callCanvasMcpTool("get_resource_revision", { artifactId: "a", revisionId: "r1" }, context);
  await callCanvasMcpTool("mutate_artifact", { boardId: "b", mutation }, context);
  await callCanvasMcpTool("list_board_history", { boardId: "b", beforeSequence: 4 }, context);
  await callCanvasMcpTool("mutate_board_history", { boardId: "b", action: "undo", mutationId: "undo", originalTransactionId: "t1", expectedTransactionId: "t1" }, context);
  assert.deepEqual(calls.map(call => call.method), ["listResources", "listResourceRevisions", "getResourceRevision", "mutateArtifact", "listBoardHistory", "mutateBoardHistory"]);
  assert.ok(calls.every(call => call.args[0] === context.projectId));
  assert.deepEqual(calls[3]?.args, [context.projectId, "b", mutation]);
  await assert.rejects(callCanvasMcpTool("mutate_artifact", { boardId: "b", mutation, projectId: "other" }, context), McpInvalidParamsError);
  await assert.rejects(callCanvasMcpTool("list_resources", { limit: 101 }, context), McpInvalidParamsError);
});

test("maps every MCP tool to the Project-scoped SDK without raw path input", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = { client: client(calls), projectId: "project-1" };
  const block = { blockId: "input", kind: "input", label: "Brief", position: { x: 1, y: 2 }, config: { text: "Build" } };
  const invocations: Array<[string, Record<string, unknown>]> = [
    ["list_graphs", {}],
    ["get_graph", { graphId: "graph-1" }],
    ["create_graph", { blocks: [block], edges: [], idempotencyKey: "create" }],
    ["save_graph", { graphId: "graph-1", expectedVersion: 1, blocks: [block], edges: [], idempotencyKey: "save" }],
    ["start_run", { graphId: "graph-1", idempotencyKey: "start", maxParallelism: 2 }],
    ["get_run", { runId: "run-1" }],
    ["list_run_events", { runId: "run-1", afterSequence: 4 }],
    ["cancel_run", { runId: "run-1", idempotencyKey: "cancel" }],
    ["retry_run", { runId: "run-1", idempotencyKey: "retry" }],
    ["create_agent_task", {
      boardId: "board-1",
      capability: "prototype",
      structuredIntent: { prompt: "Build" },
      selectionProjection: { selectedElementIds: [], pinnedContextRevisionId: "context-1", allowedOperationTypes: [] },
      contextRevisionId: "context-1",
      baseBoardRevision: 1,
      visibility: "private",
      idempotencyKey: "task",
    }],
    ["get_agent_task", { boardId: "board-1", taskId: "task-1" }],
    ["list_agent_task_events", { boardId: "board-1", taskId: "task-1", afterSequence: 2 }],
    ["list_candidate_sets", { boardId: "board-1", taskId: "task-1" }],
    ["preview_candidate_set", { boardId: "board-1", candidateSetId: "candidate-1" }],
    ["apply_candidate_set", { boardId: "board-1", candidateSetId: "candidate-1", idempotencyKey: "apply", expectedBaseBoardSequence: 4 }],
    ["list_artifact_revisions", { artifactId: "artifact-1" }],
    ["get_artifact_revision", { artifactId: "artifact-1", revisionId: "revision-1" }],
    ["get_artifact_export", { artifactId: "artifact-1", revisionId: "revision-1", format: "pdf" }],
  ];
  const results = [];
  for (const [name, args] of invocations) results.push(await callCanvasMcpTool(name, args, context));

  assert.equal(calls.length, 18);
  assert.deepEqual(calls.slice(0, 9).map((call) => call.args[0]), Array(9).fill("project-1"));
  assert.ok(results.every((result) => result.isError !== true));
  const exported = JSON.parse(results.at(-1)!.content[0]!.text) as Record<string, unknown>;
  assert.equal(exported["base64"], "AQID");
  assert.equal(exported["sizeBytes"], 3);
});

test("closes arguments and returns safe structured API failures", async () => {
  const context = { client: client([]), projectId: "project-1" };
  await assert.rejects(callCanvasMcpTool("get_graph", { graphId: "graph-1", extra: true }, context), McpInvalidParamsError);
  await assert.rejects(callCanvasMcpTool("get_artifact_export", { artifactId: "a", revisionId: "r", format: "exe" }, context), /format/u);
  await assert.rejects(callCanvasMcpTool("unknown", {}, context), /Unknown/u);

  const denied = new Proxy({}, {
    get() {
      return async () => { throw new CanvasApiError(403, "insufficient_api_token_scope", "Read only", { actualScope: "read" }); };
    },
  }) as CanvasClientPort;
  const result = await callCanvasMcpTool("list_graphs", {}, { client: denied, projectId: "project-1" });
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0]!.text), {
    error: { kind: "api", statusCode: 403, code: "insufficient_api_token_scope", message: "Read only", detail: { actualScope: "read" } },
  });
});

test("create_document creates valid starter envelopes across all six kinds in project mode", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = { client: client(calls), projectId: "project-1" };
  const clientTimestamp = "2026-12-16T00:00:00.000Z";
  for (const kind of ["blank", "diagram", "ui", "html", "poster", "scene"] as const) {
    calls.length = 0;
    const result = await callCanvasMcpTool("create_document", {
      boardId: "board-1",
      kind,
      name: `Starter ${kind}`,
      mutationId: `create-${kind}`,
      clientTimestamp,
      ...(kind === "poster" ? { artifactId: "custom-poster", placementId: "place-poster", x: 24, y: 48, width: 600, height: 800, parentId: "frame-1" } : {}),
    }, context);
    assert.equal(result.isError, undefined, kind);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.method, "mutateArtifact");
    assert.equal(calls[0]?.args[0], "project-1");
    assert.equal(calls[0]?.args[1], "board-1");
    const mutation = calls[0]?.args[2] as {
      operation: string;
      mutationId: string;
      clientTimestamp: string;
      placement: { placementId: string; x: number; y: number; width: number; height: number; parentId?: string };
      document: Record<string, unknown>;
    };
    assert.equal(mutation.operation, "create");
    assert.equal(mutation.mutationId, `create-${kind}`);
    assert.equal(mutation.clientTimestamp, clientTimestamp);
    validateEditableArtifactDocument(mutation.document);
    assert.equal(mutation.document["kind"], kind);
    assert.equal(mutation.document["name"], `Starter ${kind}`);
    if (kind === "poster") {
      assert.equal(mutation.document["prototypeId"], "custom-poster");
      assert.deepEqual(mutation.placement, { placementId: "place-poster", x: 24, y: 48, width: 600, height: 800, parentId: "frame-1" });
      const fonts = ((mutation.document["content"] as { scene: { fonts: Record<string, unknown> } }).scene.fonts);
      assert.ok("noto-regular" in fonts && "noto-bold" in fonts);
    }
    if (kind === "ui") {
      assert.equal(evaluateUiPrototype(mutation.document as unknown as UiPrototypeDocument).automatedStatus, "passed");
    }
  }
  await assert.rejects(
    callCanvasMcpTool("create_document", { boardId: "board-1", kind: "invalid", name: "Bad", mutationId: "m1", clientTimestamp }, context),
    McpInvalidParamsError,
  );
  await assert.rejects(
    callCanvasMcpTool("create_document", { boardId: "board-1", kind: "html", name: "Bad", mutationId: "m2", clientTimestamp: "not-a-timestamp" }, context),
    McpInvalidParamsError,
  );
});

test("create_app accepts subdirectory HTML entrypoints up to 240 chars and rejects invalid paths", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = { client: client(calls), projectId: "project-1" };
  const clientTimestamp = "2026-12-16T00:00:00.000Z";
  const nestedPath = `${"nested/".repeat(25)}page.html`;
  assert.ok(nestedPath.length > 80 && nestedPath.length <= 240);
  const created = await callCanvasMcpTool("create_app", {
    boardId: "board-1",
    name: "Multi-page App",
    entrypoint: "pages/index.html",
    files: [
      { path: "pages/index.html", content: "<!doctype html><html><body>Nested</body></html>" },
      { path: nestedPath, content: "<!doctype html><html><body>Deep</body></html>" },
    ],
    mutationId: "app-nested",
    clientTimestamp,
  }, context);
  assert.equal(created.isError, undefined);
  const mutation = calls[0]?.args[2] as { document: { entrypoint: string; files: Array<{ path: string }> } };
  assert.equal(mutation.document.entrypoint, "pages/index.html");
  assert.equal(mutation.document.files[1]?.path, nestedPath);

  for (const badPath of ["../index.html", "/index.html", "pages//index.html", `${"a".repeat(237)}.html`]) {
    await assert.rejects(
      callCanvasMcpTool("create_app", {
        boardId: "board-1",
        name: "Invalid App",
        entrypoint: badPath,
        files: [{ path: badPath, content: "<!doctype html><html><body>Bad</body></html>" }],
        mutationId: "app-bad",
        clientTimestamp,
      }, context),
      McpInvalidParamsError,
    );
  }
});
