import assert from "node:assert/strict";
import test from "node:test";

import {
  CanvasApiError,
  CanvasClient,
  CanvasProtocolError,
  type CanvasWorkflowBlock,
  type CanvasWorkflowGraph,
} from "../src/index.js";

const TOKEN = `canvas_pat_${"a".repeat(43)}`;

test("canvas lifecycle and layout stay on the versioned token-bound project routes", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = new CanvasClient({ baseUrl: "https://canvas.example", token: TOKEN, fetch: async (url, init) => {
    calls.push({ url: String(url), ...(init === undefined ? {} : { init }) });
    return json({});
  } });
  const input = { canvasId: "board 1", title: "Draft", intent: "" };
  await client.listCanvases("proj");
  await client.createCanvas("proj", input);
  await client.getCanvas("proj", input.canvasId);
  await client.organizeCanvas("proj", input.canvasId, { action: "move_frame" });
  await client.deleteCanvas("proj", input.canvasId);
  assert.deepEqual(calls.map(({ url, init }) => `${init?.method} ${url.split("/api/v1/projects/proj/")[1]}`), [
    "GET canvases", "POST canvases", "GET canvas-board?boardId=board%201", "POST canvas-organization?boardId=board%201", "DELETE canvases/board%201",
  ]);
  assert.deepEqual(JSON.parse(String(calls[1]?.init?.body)), input);
  assert.equal(calls[4]?.init?.body, undefined);
  assert.ok(calls.every(call => new Headers(call.init?.headers).get("authorization") === `Bearer ${TOKEN}`));
});

test("native export jobs preserve fixed revisions, replay keys and authenticated bounded downloads", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const hash = `sha256:${"a".repeat(64)}`;
  const client = new CanvasClient({ baseUrl: "https://canvas.example", token: TOKEN, fetch: async (url, init) => {
    calls.push({ url: String(url), ...(init === undefined ? {} : { init }) });
    return String(url).endsWith("/download") ? new Response(new Uint8Array([1, 2]), { headers: { "x-canvas-api-version": "1", "content-type": "model/gltf-binary", "content-disposition": 'attachment; filename="scene.glb"', "x-canvas-content-hash": hash } }) : json({ schemaVersion: 1, exportId: "job-1", status: "queued" });
  } });
  const request = { schemaVersion: 1 as const, idempotencyKey: "stable-export-key", format: "glb" as const, options: {} };
  await client.createNativeExport("project one", "artifact", "r1", request);
  await client.createNativeExport("project one", "artifact", "r1", request);
  await client.getNativeExport("project one", "job-1");
  await client.cancelNativeExport("project one", "job-1");
  await client.retryNativeExport("project one", "job-1");
  assert.deepEqual(await client.downloadNativeExport("project one", "job-1"), { bytes: new Uint8Array([1, 2]), mediaType: "model/gltf-binary", filename: "scene.glb", contentHash: hash });
  assert.ok(calls[0]!.url.endsWith("/projects/project%20one/artifacts/artifact/revisions/r1/exports"));
  assert.deepEqual(calls[0]!.init?.body, calls[1]!.init?.body);
  assert.deepEqual(JSON.parse(calls[3]!.init!.body as string), { schemaVersion: 1 });
  assert.ok(calls[4]!.url.endsWith("/artifact-exports/job-1/retry"));
  for (const call of calls) assert.equal(new Headers(call.init?.headers).get("authorization"), `Bearer ${TOKEN}`);
  const oversized = new CanvasClient({ baseUrl: "https://canvas.example", token: TOKEN, fetch: async () => new Response(null, { headers: { "x-canvas-api-version": "1", "content-length": String(16 * 1024 * 1024 + 1) } }) });
  await assert.rejects(oversized.downloadNativeExport("project", "job-1"), CanvasProtocolError);
});

test("native resource methods preserve explicit pins, proof scope and capability headers without upgrading legacy calls", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const hash = `sha256:${"a".repeat(64)}`;
  const client = new CanvasClient({ baseUrl: "https://canvas.example", token: TOKEN, fetch: async (url, init) => {
    calls.push({ url: String(url), ...(init === undefined ? {} : { init }) });
    return String(url).includes("/artifact-resources/") ? new Response(new Uint8Array([1, 2]), { headers: { "x-canvas-api-version": "1", "content-type": "image/png" } }) : json({ schemaVersion: 1, items: [] });
  } });
  await client.listResources("project one", { limit: 2, cursor: "opaque&cursor" });
  await client.listResourceRevisions("project one", "a");
  await client.getResourceRevision("project one", "a", "r1");
  const mutation = { operation: "pin" as const, mutationId: "stable", clientTimestamp: "2026-10-30T00:00:00.000Z", target: { placementId: "p", artifactId: "a", revisionId: "r1", elementRevision: 7 }, revisionId: "r2" };
  await client.mutateArtifact("project one", "board one", mutation);
  await client.uploadArtifactResource("project one", { schemaVersion: 1, uploadId: "u", resource: { kind: "canvas-resource", hash, mediaType: "image/png", sizeBytes: 2 }, dataBase64: "AQI=" });
  assert.deepEqual(await client.readArtifactResource("project one", hash, { kind: "revision", artifactId: "a", revisionId: "r1" }), { bytes: new Uint8Array([1, 2]), mediaType: "image/png" });
  await client.listBoardHistory("project one", "board one", 5);
  await client.mutateBoardHistory("project one", "board one", "undo", { mutationId: "undo", originalTransactionId: "t1", expectedTransactionId: "t1" });
  await client.listGraphs("project one");
  assert.match(calls[0]!.url, /artifact-library\?limit=2&cursor=opaque%26cursor$/u);
  assert.match(calls[3]!.url, /artifact-mutations\?boardId=board%20one$/u);
  assert.deepEqual(JSON.parse(calls[3]!.init!.body as string), mutation);
  assert.match(calls[5]!.url, /\?artifactId=a&revisionId=r1$/u);
  for (const call of calls.slice(0, -1)) assert.deepEqual(JSON.parse(new Headers(call.init?.headers).get("x-canvas-artifact-capabilities")!).documentVersions.poster, [1]);
  assert.equal(new Headers(calls.at(-1)?.init?.headers).has("x-canvas-artifact-capabilities"), false);
  assert.throws(() => client.listResources("project", { limit: 101 }));
  await assert.rejects(client.readArtifactResource("project", hash, { kind: "revision", artifactId: "a" } as never), /context/u);
});

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-canvas-api-version": "1",
      ...headers,
    },
  });
}

function graph(): CanvasWorkflowGraph {
  return {
    graphId: "graph:one",
    projectId: "project one",
    boardId: "board-1",
    version: 1,
    blocks: [],
    edges: [],
    createdBy: "owner-1",
    updatedBy: "owner-1",
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
  };
}

test("validates configuration and sends a closed Bearer request", async () => {
  assert.throws(() => new CanvasClient({ baseUrl: "file:///tmp/canvas", token: TOKEN }), /HTTP or HTTPS/u);
  assert.throws(() => new CanvasClient({ baseUrl: "https://canvas.example", token: "short" }), /canonical/u);
  let observed: { url: string; authorization: string | null; method: string | undefined; redirect: RequestRedirect | undefined } | undefined;
  const client = new CanvasClient({
    baseUrl: "https://canvas.example/",
    token: TOKEN,
    fetch: async (input, init) => {
      observed = {
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        method: init?.method,
        redirect: init?.redirect,
      };
      return json({ schemaVersion: 1, projectId: "project one", boardId: "board-1", graphs: [graph()] });
    },
  });
  const response = await client.listGraphs("project one");
  assert.equal(response.graphs[0]?.graphId, "graph:one");
  assert.deepEqual(observed, {
    url: "https://canvas.example/api/v1/projects/project%20one/graphs",
    authorization: `Bearer ${TOKEN}`,
    method: "GET",
    redirect: "error",
  });
});

test("maps the complete versioned route family without putting ids in raw path segments", async () => {
  const calls: Array<{ method: string | undefined; url: string; body?: unknown }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      method: init?.method,
      url: String(input),
      ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) as unknown }),
    });
    const url = String(input);
    if (url.includes("/webhooks") || url.endsWith("/webhook-deliveries")) return json({ webhooks: [], deliveries: [] });
    if (url.includes("/schedules")) return json({ schemaVersion: 1, schedule: {}, schedules: [], triggers: [] });
    if (url.endsWith("/exports/svg")) return json({ schemaVersion: 1, format: "svg", filename: "diagram.svg", content: "<svg/>" });
    if (url.includes("/artifacts/") && url.endsWith("/revisions")) return json({ schemaVersion: 1, artifact: {}, revisions: [] });
    if (url.includes("/artifacts/")) return json({ schemaVersion: 1, artifact: {}, revision: {} });
    if (url.endsWith("/preview")) return json({ candidateSet: {}, revisions: [], preview: {}, artifactDiffs: [] });
    if (url.endsWith("/apply")) return json({ result: { status: "applied", transactionId: "transaction-1", appliedRevisionIds: [] } });
    if (url.endsWith("/candidate-sets")) return json({ candidateSets: [] });
    if (url.includes("/tasks/") && url.includes("/events")) return json({ events: [], nextAfterSequence: null });
    if (url.includes("/tasks")) return json({ taskAttempt: {} });
    if (url.includes("/runs/") && url.endsWith("/events?afterSequence=2")) return json({ schemaVersion: 1, projectId: "project/encoded", runId: "run:one", events: [] });
    if (url.includes("/runs") || url.endsWith("/runs")) return json({ schemaVersion: 1, snapshot: { status: "succeeded" } });
    if (url.endsWith("/graphs")) return init?.method === "POST"
      ? json({ schemaVersion: 1, graph: graph() }, 201)
      : json({ schemaVersion: 1, projectId: "project one", boardId: "board-1", graphs: [] });
    return json({ schemaVersion: 1, graph: graph() });
  };
  const client = new CanvasClient({ baseUrl: "https://canvas.example", token: TOKEN, fetch: fetchImpl });
  const block: CanvasWorkflowBlock = { blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Build" } };
  await client.listWebhooks("project one");
  await client.createWebhook("project one", {
    name: "Run completion",
    endpointUrl: "https://hooks.example/canvas",
    eventTypes: ["workflow.run.succeeded.v1"],
    idempotencyKey: "webhook-create",
  });
  await client.disableWebhook("project one", "webhook:one");
  await client.listWebhookDeliveries("project one");
  await client.listWebhookDeliveries("project one", "webhook:one");
  await client.listGraphs("project one");
  await client.getGraph("project one", "graph:one");
  await client.createGraph("project one", { blocks: [block], edges: [], idempotencyKey: "graph-create" });
  await client.saveGraph("project one", "graph:one", { expectedVersion: 1, blocks: [block], edges: [], idempotencyKey: "graph-save" });
  await client.startRun("project one", "graph:one", { idempotencyKey: "run-start" });
  await client.listSchedules("project one", "graph:one");
  await client.getSchedule("project one", "schedule:one");
  await client.createSchedule("project one", "graph:one", {
    name: "Daily",
    cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" },
    idempotencyKey: "schedule-create",
  });
  await client.pauseSchedule("project one", "schedule:one");
  await client.resumeSchedule("project one", "schedule:one");
  await client.listScheduleTriggers("project one", "schedule:one");
  await client.getRun("project one", "run:one");
  await client.listRunEvents("project one", "run:one", 2);
  await client.cancelRun("project one", "run:one", "run-cancel");
  await client.retryRun("project one", "run:one", "run-retry");
  await client.createTask("board one", {
    capability: "prototype",
    structuredIntent: { prompt: "Build" },
    selectionProjection: { selectedElementIds: [], pinnedContextRevisionId: "context-1", allowedOperationTypes: [] },
    contextRevisionId: "context-1",
    baseBoardRevision: 1,
    visibility: "private",
    idempotencyKey: "task-create",
  });
  await client.getTask("board one", "task:one");
  await client.listTaskEvents("board one", "task:one", 3);
  await client.listCandidateSets("board one", "task:one");
  await client.previewCandidateSet("board one", "candidate:one");
  await client.applyCandidateSet("board one", "candidate:one", { idempotencyKey: "apply", expectedBaseBoardSequence: 4 });
  await client.listArtifactRevisions("project one", "artifact:one");
  await client.getArtifactRevision("project one", "artifact:one", "revision:one");
  const exported = await client.getArtifactExport("project one", "artifact:one", "revision:one", "svg");
  assert.equal(exported.kind, "inline");
  assert.equal(calls.length, 29);
  assert.ok(calls.every((call) => call.url.startsWith("https://canvas.example/api/v1/")));
  assert.ok(calls.some((call) => call.url.includes("board%20one/tasks/task%3Aone/events?afterSequence=3")));
  assert.ok(calls.some((call) => call.url.includes("project%20one/webhooks/webhook%3Aone/deliveries")));
  assert.ok(calls.some((call) => call.url.includes("project%20one/schedules?graphId=graph%3Aone")));
  assert.ok(calls.some((call) => call.url.includes("project%20one/schedules/schedule%3Aone/triggers")));
  await assert.rejects(
    client.getArtifactExport("project one", "artifact:one", "revision:one", "../secret" as never),
    /supported/u,
  );
});

test("maps API failures, rejects protocol drift, and never exposes the token", async () => {
  const rejected = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    fetch: async () => json({ rejection: { code: "insufficient_api_token_scope", message: `Read only ${TOKEN}`, detail: { actualScope: "read", [TOKEN]: TOKEN } } }, 403),
  });
  await assert.rejects(rejected.listGraphs("project-1"), (error: unknown) => {
    assert.ok(error instanceof CanvasApiError);
    assert.equal(error.statusCode, 403);
    assert.equal(error.code, "insufficient_api_token_scope");
    assert.deepEqual(error.detail, { actualScope: "read", "[REDACTED]": "[REDACTED]" });
    assert.equal(String(error).includes(TOKEN), false);
    assert.equal(JSON.stringify(error.detail).includes(TOKEN), false);
    return true;
  });

  const drifted = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(drifted.listGraphs("project-1"), CanvasProtocolError);

  const redirected = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    fetch: async () => new Response(null, { status: 302, headers: { location: "https://other.example" } }),
  });
  await assert.rejects(redirected.listGraphs("project-1"), /redirects/u);

  const oversized = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    maxJsonBytes: 1_024,
    fetch: async () => json({}, 200, { "content-length": "2048" }),
  });
  await assert.rejects(oversized.listGraphs("project-1"), /exceeds/u);

  const conflict = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    fetch: async () => json({ report: { kind: "conflict", currentBoardSequence: 5 } }, 409),
  });
  assert.deepEqual(await conflict.applyCandidateSet("board-1", "candidate-1", {
    idempotencyKey: "apply",
    expectedBaseBoardSequence: 4,
  }), { report: { kind: "conflict", currentBoardSequence: 5 } });
});

test("waits for a terminal Run and preserves binary export metadata", async () => {
  let reads = 0;
  const client = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    fetch: async (input) => {
      if (String(input).endsWith("/exports/pdf")) {
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: {
            "content-type": "application/pdf",
            "content-disposition": "attachment; filename=\"report.pdf\"",
            "x-canvas-api-version": "1",
            "x-canvas-content-hash": `sha256:${"b".repeat(64)}`,
          },
        });
      }
      reads += 1;
      return json({
        schemaVersion: 1,
        snapshot: {
          run: { runId: "run-1", projectId: "project-1", graphId: "graph-1", graphVersion: 1, policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 }, createdBy: "owner-1", createdAt: "2026-08-02T00:00:00.000Z" },
          status: reads === 1 ? "running" : "succeeded",
          highWaterSequence: reads,
          blocks: [],
        },
      });
    },
  });
  const snapshot = await client.waitForRun("project-1", "run-1", { pollIntervalMs: 50, timeoutMs: 2_000 });
  assert.equal(snapshot.status, "succeeded");
  assert.equal(reads, 2);
  const exported = await client.getArtifactExport("project-1", "artifact-1", "revision-1", "pdf");
  assert.equal(exported.kind, "binary");
  if (exported.kind === "binary") {
    assert.deepEqual([...exported.bytes], [1, 2, 3]);
    assert.equal(exported.filename, "report.pdf");
    assert.equal(exported.contentHash, `sha256:${"b".repeat(64)}`);
  }
});

test("bounds request lifetime and composes caller cancellation", async () => {
  const pendingFetch: typeof fetch = async (_input, init) => {
    const signal = init?.signal;
    if (signal?.aborted === true) throw new Error("aborted");
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };
  const timed = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    timeoutMs: 5,
    fetch: pendingFetch,
  });
  await assert.rejects(timed.listGraphs("project-1"), /timed out/u);

  const controller = new AbortController();
  const cancelled = new CanvasClient({
    baseUrl: "https://canvas.example",
    token: TOKEN,
    timeoutMs: 1_000,
    fetch: pendingFetch,
  });
  const request = cancelled.listGraphs("project-1", { signal: controller.signal });
  controller.abort();
  await assert.rejects(request, /cancelled/u);
});
