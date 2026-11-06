import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { createPgSqlClient, PostgresWorkflowRunStore, type SqlExecutor } from "@societas/persistence-postgres";
import type { WorkflowBlock, WorkflowRunSnapshot } from "@societas/workflow-graph";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, type PostgresRuntimeHttpFactory } from "../src/postgres-runtime.js";
import { parseProductRuntimeConfig } from "../src/config.js";
import { ProductRuntime } from "../src/runtime.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";

type Handlers = Parameters<PostgresRuntimeHttpFactory["build"]>[0];
type Surface = "workspaceHandler" | "workflowGraphHandler" | "workflowRunHandler";
const alice: ProductRequestIdentity = { actorId: "google:local-alice", email: "local-alice@example.invalid", displayName: "Alice", authMethod: "google" };
const bob: ProductRequestIdentity = { actorId: "google:local-bob", email: "local-bob@example.invalid", displayName: "Bob", authMethod: "google" };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5ZkAAAAASUVORK5CYII=";
type ImageView = { artifactId: string; revisionId: string; contentUrl: string; width: number; height: number; providerId?: string };
type Pause = { phase: "before-authority" | "during-write"; entered: boolean; resume: Promise<void>; release(): void };
function pauseAt(phase: Pause["phase"]): Pause {
  let release!: () => void;
  return { phase, entered: false, resume: new Promise<void>(resolve => { release = resolve; }), release: () => release() };
}
async function until(check: () => Promise<boolean>, message: string) {
  const deadline = Date.now() + 15_000;
  while (!await check()) { assert.ok(Date.now() < deadline, message); await delay(20); }
}

test("personal local Image workflows persist real recipes without a model and fence each image commit", { timeout: 120_000 }, async t => {
  const database = await startTestPostgres(), pool = new Pool({ connectionString: database.getConnectionUri(), max: 3 });
  const store = new PostgresWorkflowRunStore(createPgSqlClient(pool));
  const config = parseProductRuntimeConfig({ DATABASE_URL: database.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let handlers!: Handlers, pause: Pause | undefined;
  const makeRuntime = () => {
    const composition = createPostgresRuntimeComposition(config, { async build(input) { handlers = input; return { async listen() {}, async close() {} }; } });
    const openPool = composition.openPool.bind(composition);
    composition.openPool = async () => {
      const resource = await openPool(), sql = resource.sql;
      return { ...resource, sql: { ...sql, query: sql.query.bind(sql), transaction: <T>(work: (tx: SqlExecutor) => Promise<T>) => sql.transaction(tx => work({
        query: async (query, params) => {
          const current = pause;
          if (current && !current.entered && (current.phase === "before-authority"
            ? query.includes("SELECT status,cancel_requested_at,created_by FROM workflow_run")
            : query.includes("INSERT INTO image_artifact_revision") && typeof params?.[4] === "string")) {
            current.entered = true; await current.resume;
          }
          return tx.query(query, params);
        },
      })) } };
    };
    return new ProductRuntime(composition);
  };
  let runtime = makeRuntime();
  const projects = new Map<string, string>();
  const project = (actor = alice) => projects.get(actor.actorId)!;
  const prefix = (actor = alice) => `/api/projects/${encodeURIComponent(project(actor))}`;
  const call = async (surface: Surface, actor: ProductRequestIdentity, method: string, path: string, body?: unknown, expected = 200) => {
    const result = await handlers[surface]({ method, path, ...(body === undefined ? {} : { body }) }, actor);
    assert.equal(result.statusCode, expected, `${method} ${path}: ${JSON.stringify(result.body)}`); return result.body;
  };
  const prepare = async (label: string, actor = alice) => {
    const source = await call("workspaceHandler", actor, "POST", `${prefix(actor)}/image-assets/uploads`, { idempotencyKey: label, fileName: "source.png", mediaType: "image/png", bytesBase64: PNG }, 201) as ImageView;
    const block: Extract<WorkflowBlock, { kind: "image" }> = {
      blockId: "image", kind: "image", label: "Local image", position: { x: 0, y: 0 },
      config: { mode: "edit", prompt: "", sourceRevisionId: source.revisionId, maskRevisionId: "", size: "1024x1024", quality: "medium", format: "png",
        crop: { enabled: true, x: 0, y: 0, width: 1, height: 1 }, adjustments: { brightness: .1, contrast: 0, saturation: 0, blur: 0 },
        expand: { enabled: true, top: 0, right: 1, bottom: 0, left: 0, fillMode: "edge", prompt: "" } },
    };
    const created = await call("workflowGraphHandler", actor, "POST", `${prefix(actor)}/workflows`, { idempotencyKey: label, blocks: [block], edges: [] }, 201) as { graph: { graphId: string } };
    return { source, graphId: created.graph.graphId, label, actor };
  };
  const run = async (prepared: Awaited<ReturnType<typeof prepare>>) => {
    const result = await call("workflowRunHandler", prepared.actor, "POST", `${prefix(prepared.actor)}/workflows/${encodeURIComponent(prepared.graphId)}/runs`, { idempotencyKey: prepared.label, maxAttemptsPerBlock: 1 }, 202) as { snapshot: WorkflowRunSnapshot };
    return result.snapshot.run.runId;
  };
  const terminal = async (runId: string, actor = alice) => {
    let result: WorkflowRunSnapshot | undefined;
    await until(async () => { result = await store.getRunSnapshot(project(actor), runId); return result !== undefined && ["succeeded", "failed", "cancelled"].includes(result.status); }, "Image run did not finish");
    return result!;
  };
  const revisionCount = async (source: ImageView) => Number((await pool.query("SELECT count(*) FROM image_artifact_revision WHERE artifact_id=$1", [source.artifactId])).rows[0].count);
  try {
    await runtime.start();
    for (const actor of [alice, bob]) {
      const access = await call("workspaceHandler", actor, "GET", "/api/workspace-access") as { projectId: string }; projects.set(actor.actorId, access.projectId);
    }
    await t.test("two disconnected accounts edit real uploads and retain content and history across runtime restart", async () => {
      for (const actor of [alice, bob]) {
        const configuration = await call("workflowRunHandler", actor, "GET", `${prefix(actor)}/workflow-models`) as { models: unknown[]; capabilities: { imageGeneration: { enabled: boolean } } };
        assert.deepEqual(configuration.models, []); assert.equal(configuration.capabilities.imageGeneration.enabled, false);
        const prepared = await prepare(`local-${actor.displayName}`, actor), runId = await run(prepared), snapshot = await terminal(runId, actor);
        assert.equal(snapshot.status, "succeeded", JSON.stringify(snapshot));
        const image = snapshot.blocks[0]!.attempts.at(-1)!.outputs![0]!.context.value as unknown as ImageView;
        assert.equal(image.providerId, "canvas-image-recipe"); assert.equal(image.artifactId, prepared.source.artifactId);
        assert.equal(image.width, 2); assert.equal(image.height, 1); assert.equal(await revisionCount(prepared.source), 2);
        const bytes = await call("workspaceHandler", actor, "GET", image.contentUrl);
        assert.match(Buffer.from(bytes as Uint8Array).toString("utf8"), /<svg/u);
        assert.deepEqual(await call("workspaceHandler", actor, "GET", prepared.source.contentUrl), Buffer.from(PNG, "base64"));
        const other = actor === alice ? bob : alice;
        const denied = await handlers.workspaceHandler({ method: "GET", path: image.contentUrl }, other); assert.ok(denied.statusCode >= 400);
        await runtime.stop(); runtime = makeRuntime(); await runtime.start();
        assert.deepEqual(await store.getRunSnapshot(project(actor), runId), snapshot);
        assert.deepEqual(await call("workspaceHandler", actor, "GET", image.contentUrl), bytes);
      }
    });
    await t.test("revocation before the image transaction writes leaves the uploaded source unchanged", async () => {
      const prepared = await prepare("revoke"), current = pauseAt("before-authority"); pause = current;
      const runId = await run(prepared);
      try { await until(async () => current.entered, "Image did not reach authority check"); await pool.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [project(), alice.actorId]); }
      finally { current.release(); pause = undefined; }
      try { assert.equal((await terminal(runId)).status, "failed"); assert.equal(await revisionCount(prepared.source), 1); assert.equal(runtime.isReady(), true); }
      finally { await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [project(), alice.actorId]); }
    });
    await t.test("cancellation before image authority is acquired prevents a late image revision", async () => {
      const prepared = await prepare("cancel"), current = pauseAt("before-authority"); pause = current;
      const runId = await run(prepared);
      try { await until(async () => current.entered, "Image did not reach cancellation checkpoint"); await call("workflowRunHandler", alice, "POST", `${prefix()}/workflow-runs/${encodeURIComponent(runId)}/cancel`, { idempotencyKey: "cancel" }); }
      finally { current.release(); pause = undefined; }
      assert.equal((await terminal(runId)).status, "cancelled"); assert.equal(await revisionCount(prepared.source), 1);
    });
    await t.test("membership remains locked until the image bytes and revision commit", async () => {
      const prepared = await prepare("locked-commit"), current = pauseAt("during-write"); pause = current;
      const runId = await run(prepared), demoter = await pool.connect(); let demotion: Promise<unknown> | undefined;
      try {
        await until(async () => current.entered, "Image did not reach its write transaction");
        const pid = (await demoter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
        demotion = demoter.query("UPDATE project_membership SET role='viewer' WHERE project_id=$1 AND actor_id=$2", [project(), alice.actorId]);
        await until(async () => (await pool.query("SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [pid])).rows[0].blocked === true, "Revocation did not wait for image commit");
      } finally { current.release(); pause = undefined; await demotion; demoter.release(true); }
      try {
        // Revocation may win the later block-output transaction, but the image
        // write itself must finish under the authority it locked before demotion.
        assert.ok(["succeeded", "failed"].includes((await terminal(runId)).status)); assert.equal(await revisionCount(prepared.source), 2);
      } finally { await pool.query("UPDATE project_membership SET role='owner' WHERE project_id=$1 AND actor_id=$2", [project(), alice.actorId]); }
      const next = await prepare("after-revocation"); assert.equal((await terminal(await run(next))).status, "succeeded"); assert.equal(runtime.isReady(), true);
    });
  } finally { pause?.release(); await runtime.stop(); await pool.end(); await database.stop(); }
});
