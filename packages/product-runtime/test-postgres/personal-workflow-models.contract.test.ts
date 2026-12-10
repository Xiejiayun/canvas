import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { createPgSqlClient, PostgresWorkflowRunStore, type SqlExecutor } from "@societas/persistence-postgres";
import type { WorkflowRunSnapshot } from "@societas/workflow-graph";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { parseProductRuntimeConfig } from "../src/config.js";
import { ProductRuntime } from "../src/runtime.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";

type Handlers = Parameters<PostgresRuntimeHttpFactory["build"]>[0];
type Surface = "workspaceHandler" | "workflowGraphHandler" | "workflowRunHandler";
const person = (name: string): ProductRequestIdentity => ({ actorId: `google:${name}`, email: `${name}@example.com`, displayName: name, authMethod: "google" });
const alice = person("alice"), bob = person("bob");
function latch() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function until(check: () => Promise<boolean>, message: string) {
  const deadline = Date.now() + 15_000;
  while (!await check()) { assert.ok(Date.now() < deadline, message); await delay(20); }
}

test("real personal connections run List and Table with isolated credentials, durable outputs and revocable authority", { timeout: 120_000 }, async t => {
  const container = await startTestPostgres();
  const directory = await mkdtemp(join(tmpdir(), "canvas-personal-workflow-"));
  const keyFile = join(directory, "key");
  await writeFile(keyFile, Buffer.alloc(32, 23).toString("base64url"));
  const pool = new Pool({ connectionString: container.getConnectionUri(), max: 2 });
  const readStore = new PostgresWorkflowRunStore(createPgSqlClient(pool));
  const requests: Array<{ authorization: string | undefined; model: string; name: string; input: string }> = [];
  const serverErrors: unknown[] = [];
  let modelPause: { reached: ReturnType<typeof latch>; resume: ReturnType<typeof latch> } | undefined;
  let commitPause: { reached: ReturnType<typeof latch>; resume: ReturnType<typeof latch> } | undefined;
  let beforeCommitPause: { armed: boolean; reached: ReturnType<typeof latch>; resume: ReturnType<typeof latch> } | undefined;
  const server = createServer((request, response) => { void (async () => {
    response.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "alice-model" }, { id: "bob-model" }, { id: "replacement-model" }] })); return;
    }
    let text = ""; for await (const chunk of request) text += String(chunk);
    const body = JSON.parse(text) as { model: string; input?: string; messages?: Array<{ content: string }>; text?: { format: { name: string } }; response_format?: { json_schema: { name: string } } };
    const name = body.text?.format.name ?? body.response_format?.json_schema.name;
    const responses = request.url === "/v1/responses";
    assert.ok(responses || request.url === "/v1/chat/completions");
    let result = "OK";
    if (name) {
      const input = body.input ?? body.messages!.at(-1)!.content;
      requests.push({ authorization: request.headers.authorization, model: body.model, name, input });
      if (modelPause) { const paused = modelPause; modelPause = undefined; paused.reached.release(); await paused.resume.promise; }
      result = JSON.stringify(name === "workflow_list_items" ? { items: [`${body.model} task`] }
        : { columns: ["Task", "Owner"], rows: [{ values: [`${body.model} task`, body.model], sourceUrls: [] }] });
      if (beforeCommitPause && name === "workflow_list_items") beforeCommitPause.armed = true;
    }
    response.end(JSON.stringify(responses ? { status: "completed", output: [{ content: [{ type: "output_text", text: result }] }] }
      : { choices: [{ finish_reason: "stop", message: { content: result } }] }));
  })().catch(error => { serverErrors.push(error); response.statusCode = 500; response.end(); }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake",
    MODEL_CONNECTION_ENCRYPTION_KEY_FILE: keyFile, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20", WORKFLOW_SCHEDULE_POLL_MS: "50" });
  let handlers!: Handlers;
  const composition = createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } });
  const openPool = composition.openPool.bind(composition);
  composition.openPool = async () => {
    const resource = await openPool(), sql = resource.sql;
    return { ...resource, sql: { ...sql, query: sql.query.bind(sql), transaction: <T>(work: (tx: SqlExecutor) => Promise<T>) => sql.transaction(tx => work({
      query: async (query, params) => {
        const event = params?.[4] as { type?: string; blockId?: string } | undefined;
        if (commitPause && query.includes("INSERT INTO workflow_run_event") && event?.type === "block_succeeded" && event.blockId === "list") {
          const paused = commitPause; commitPause = undefined; paused.reached.release(); await paused.resume.promise;
        }
        const result = await tx.query(query, params);
        // Pause after the run header is locked, before output authority is checked.
        if (beforeCommitPause?.armed && query.includes("FROM workflow_run wr") && query.includes("WHERE wr.project_id = $1 AND wr.run_id = $2 FOR UPDATE OF wr")) {
          const paused = beforeCommitPause; beforeCommitPause = undefined; paused.reached.release(); await paused.resume.promise;
        }
        return result;
      },
    })) } };
  };
  const runtime = new ProductRuntime(composition);
  const call = async (surface: Surface, actor: ProductRequestIdentity, method: string, path: string, body?: unknown, expected = 200) => {
    const result = await handlers[surface]({ method, path, ...(body === undefined ? {} : { body }) }, actor);
    assert.equal(result.statusCode, expected, `${method} ${path}: ${JSON.stringify(result.body)}`); return result.body;
  };
  const homes = new Map<string, string>();
  const project = (actor: ProductRequestIdentity) => homes.get(actor.actorId)!;
  const prefix = (actor: ProductRequestIdentity) => `/api/projects/${encodeURIComponent(project(actor))}`;
  const save = (actor: ProductRequestIdentity, expectedVersion: number, model: string, protocol = "openai-responses") => call("workspaceHandler", actor, "PUT", "/api/account/model-connection", {
    expectedVersion, connection: { protocol, baseUrl: `http://127.0.0.1:${address.port}/v1`, model, timeoutMs: 30_000, apiKey: `fixture-${actor.displayName}-key` },
  });
  const start = async (actor: ProductRequestIdentity, label: string, table = true) => {
    const created = await call("workflowGraphHandler", actor, "POST", `${prefix(actor)}/workflows`, {
      idempotencyKey: label,
      blocks: [
        { blockId: "input", kind: "input", label: "Context", position: { x: 0, y: 0 }, config: { text: `Private context for ${actor.displayName}` } },
        { blockId: "list", kind: "list", label: "Tasks", position: { x: 300, y: 0 }, config: { prompt: "Extract tasks", items: [], maxItems: 3 } },
        ...(table ? [{ blockId: "table", kind: "table", label: "Owners", position: { x: 600, y: 0 }, config: { prompt: "Arrange supplied tasks", columns: ["Task", "Owner"], rows: [], maxRows: 3, webSearch: false } }] : []),
      ],
      edges: [{ edgeId: "context", sourceBlockId: "input", sourcePortId: "value", targetBlockId: "list", targetPortId: "context" },
        ...(table ? [{ edgeId: "tasks", sourceBlockId: "list", sourcePortId: "items", targetBlockId: "table", targetPortId: "context" }] : [])],
    }, 201) as { graph: { graphId: string } };
    const queued = await call("workflowRunHandler", actor, "POST", `${prefix(actor)}/workflows/${encodeURIComponent(created.graph.graphId)}/runs`, { idempotencyKey: label, maxAttemptsPerBlock: 1 }, 202) as { snapshot: WorkflowRunSnapshot };
    return queued.snapshot.run.runId;
  };
  const terminal = async (actor: ProductRequestIdentity, runId: string, expected: string) => {
    let result: WorkflowRunSnapshot | undefined;
    await until(async () => { result = await readStore.getRunSnapshot(project(actor), runId); return result !== undefined && ["failed", "succeeded", "cancelled"].includes(result.status); }, `run ${runId} did not finish`);
    assert.equal(result!.status, expected, JSON.stringify(result)); return result!;
  };
  try {
    await runtime.start();
    for (const actor of [alice, bob]) {
      const home = await call("workspaceHandler", actor, "GET", "/api/workspace-access") as { projectId: string };
      homes.set(actor.actorId, home.projectId);
      await save(actor, 0, `${actor.displayName}-model`, actor === bob ? "openai-chat-completions" : "openai-responses");
    }
    await t.test("each account uses its selected protocol and encrypted credentials, with no service fallback", async () => {
      for (const actor of [alice, bob]) {
        const models = await call("workflowRunHandler", actor, "GET", `${prefix(actor)}/workflow-models`) as { models: unknown[]; capabilities: unknown };
        assert.deepEqual(models.models, [{ providerId: "account-model-connection", modelId: `${actor.displayName}-model`, displayName: `${actor.displayName}-model` }]);
        assert.deepEqual(models.capabilities, { imageGeneration: { enabled: false } });
        const runId = await start(actor, `happy-${actor.displayName}`);
        const result = await terminal(actor, runId, "succeeded");
        assert.equal(result.blocks.find(block => block.blockId === "table")!.status, "succeeded");
        assert.match(JSON.stringify(result), new RegExp(`${actor.displayName}-model task`, "u"));
        const readback = await call("workflowRunHandler", actor, "GET", `${prefix(actor)}/workflow-runs/${encodeURIComponent(runId)}`) as { snapshot: WorkflowRunSnapshot };
        assert.deepEqual(readback.snapshot, result);
      }
      assert.equal(requests.length, 4);
      for (const request of requests) {
        assert.equal(request.authorization, `Bearer fixture-${request.model.split("-")[0]}-key`);
        assert.match(request.input, new RegExp(request.name === "workflow_list_items" ? `Private context for ${request.model.split("-")[0]}` : `${request.model} task`, "u"));
      }
      assert.deepEqual(serverErrors, []);
    });
    await t.test("cancellation discards an in-flight response", async () => {
      const paused = { reached: latch(), resume: latch() }; modelPause = paused;
      const runId = await start(alice, "cancel");
      try {
        await paused.reached.promise;
        await call("workflowRunHandler", alice, "POST", `${prefix(alice)}/workflow-runs/${encodeURIComponent(runId)}/cancel`, { idempotencyKey: "cancel" });
      } finally { paused.resume.release(); }
      const result = await terminal(alice, runId, "cancelled");
      assert.ok(result.blocks.find(block => block.blockId === "list")!.attempts.every(attempt => attempt.outputs === undefined));
    });
    await t.test("connection replacement and removal reject late results and preserve history", async () => {
      const paused = { reached: latch(), resume: latch() }; modelPause = paused;
      const runId = await start(alice, "replace");
      try { await paused.reached.promise; await save(alice, 1, "replacement-model"); }
      finally { paused.resume.release(); }
      const result = await terminal(alice, runId, "failed");
      assert.ok(result.blocks.find(block => block.blockId === "list")!.attempts.every(attempt => attempt.outputs === undefined));
      await call("workspaceHandler", alice, "DELETE", "/api/account/model-connection", { expectedVersion: 2 }, 204);
      const before = requests.length;
      await terminal(alice, await start(alice, "disconnected"), "failed");
      assert.equal(requests.length, before, "No account connection must not select a service provider.");
      await call("workflowRunHandler", alice, "GET", `${prefix(alice)}/workflow-runs/${encodeURIComponent(runId)}`);
      await save(alice, 0, "alice-model");
    });
    await t.test("membership revocation wins before a model response", async () => {
      const paused = { reached: latch(), resume: latch() }; modelPause = paused;
      const runId = await start(alice, "revoke");
      try {
        await paused.reached.promise;
        await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [project(alice), alice.actorId]);
      } finally { paused.resume.release(); }
      const result = await terminal(alice, runId, "failed");
      assert.ok(result.blocks.find(block => block.blockId === "list")!.attempts.every(attempt => attempt.outputs === undefined));
      assert.equal(runtime.isReady(), true);
      await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [project(alice), alice.actorId]);
    });
    await t.test("revocation after execution but before output commit produces a durable failure and keeps the worker healthy", async () => {
      const paused = { armed: false, reached: latch(), resume: latch() }; beforeCommitPause = paused;
      const runId = await start(alice, "revoke-before-commit", false);
      try {
        await paused.reached.promise;
        await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [project(alice), alice.actorId]);
      } finally { paused.resume.release(); }
      try {
        const result = await terminal(alice, runId, "failed");
        const attempts = result.blocks.find(block => block.blockId === "list")!.attempts;
        assert.ok(attempts.every(attempt => attempt.outputs === undefined));
        assert.equal(attempts.at(-1)!.error!.code, "project_write_forbidden");
        assert.equal(runtime.isReady(), true);
      } finally { await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [project(alice), alice.actorId]); }
    });
    await t.test("a successful output holds membership authority through the real SQL commit", async () => {
      const paused = { reached: latch(), resume: latch() }; commitPause = paused;
      const runId = await start(alice, "commit-lock", false);
      const demoter = await pool.connect();
      let demotion: Promise<unknown> | undefined;
      try {
        await paused.reached.promise;
        const pid = (await demoter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
        demotion = demoter.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [project(alice), alice.actorId]);
        await until(async () => (await pool.query("SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [pid])).rows[0].blocked === true, "demotion did not wait for output transaction");
      } finally { paused.resume.release(); await demotion; demoter.release(true); }
      const result = await terminal(alice, runId, "succeeded");
      assert.equal(result.blocks.find(block => block.blockId === "list")!.status, "succeeded");
      assert.equal(runtime.isReady(), true);
    });
  } finally {
    modelPause?.resume.release(); commitPause?.resume.release(); beforeCommitPause?.resume.release();
    await runtime.stop();
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await until(async () => (await pool.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()")).rowCount === 0, "runtime database connections did not close");
    await pool.end(); await container.stop(); await rm(directory, { recursive: true, force: true });
  }
});
