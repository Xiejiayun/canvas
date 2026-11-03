import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { initialPosterScene, importNativePoster } from "@societas/poster-core";
import { ARTIFACT_CLIENT_CAPABILITIES, admitNativeArtifactResources, type ArtifactPlacementMutationResult, type PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { bindSqlClientToTransaction, createPgSqlClient, PostgresEditableArtifactStore, PostgresPersistenceAdapter, PostgresWorkflowRunStore, PostgresNativeExportStore, type BoardHistoryPage, type SqlClient } from "@societas/persistence-postgres";
import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import type { WorkflowGraphDocument, WorkflowRunSnapshot } from "@societas/workflow-graph";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { createPostgresCandidateHandler } from "../src/postgres-runtime.js";
import { authorizeNativeWorkflowApply } from "../src/workflow-native-edit.js";

const owner: ProductRequestIdentity = { actorId: "google:native-ai-owner", email: "native-ai@example.com", displayName: "Native AI owner", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:native-ai-other", email: "native-other@example.com", displayName: "Other owner", authMethod: "google" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(png).digest("hex")}`, mediaType: "image/png", sizeBytes: png.length };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
test("account native candidates preview/apply/undo and Workflow recover durably with exact resource pins", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() }), sql = createPgSqlClient(pool);
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: `${owner.email},${other.email}`, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const boards = new PostgresPersistenceAdapter(sql), artifacts = new PostgresEditableArtifactStore(sql);
  let workspace!: ProductRuntimeApiHandler, lifecycle!: ProductRuntimeApiHandler, candidate!: ProductRuntimeApiHandler, graphs!: ProductRuntimeApiHandler, runs!: ProductRuntimeApiHandler;
  let modelCalls = 0, pageId = "", loseApplyResponse = false;
  const backgroundFailures: unknown[] = [];
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "native-model", protocol: "openai-responses", timeoutMs: 2000, apiKey: "fixture-key", providerId: "native-model-provider",
    fetchImpl: (async (_url, init) => {
      modelCalls++; const body = JSON.parse(String(init!.body)); assert.equal(body.model, "native-model"); assert.match(body.input, /Pinned document/);
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ summary: "Rename the selected page", operationsJson: JSON.stringify([{ type: "renamePage", pageId, name: `AI page ${modelCalls}` }]) }) }] }] }), { status: 200 });
    }) as typeof fetch });
  const createRuntime = () => {
    const composition = createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; lifecycle = input.handler; candidate = input.candidateHandler; graphs = input.workflowGraphHandler; runs = input.workflowRunHandler; return { async listen() {}, async close() {} }; } }, {
      accountModels: { async resolveRoute(actorId) { return actorId === owner.actorId ? { providerId: provider.id, modelOrAgentId: "native-model" } : undefined; }, providerFor(actorId) { assert.equal(actorId, owner.actorId); return provider; } },
    });
    return new ProductRuntime({ ...composition, async buildLifecycle(current) {
      const lifecycle = await composition.buildLifecycle(current);
      // A stopped worker must fail at its cause, rather than look like a slow queued task.
      return { ...lifecycle, worker: {
        async run() { try { await lifecycle.worker.run(); } catch (error) { backgroundFailures.push(error); throw error; } },
        stop: () => lifecycle.worker.stop(),
      }, relay: {
        async run() { try { await lifecycle.relay.run(); } catch (error) { backgroundFailures.push(error); throw error; } },
        stopAndDrain: () => lifecycle.relay.stopAndDrain(),
      } };
    }, async openPool() {
      const current = await composition.openPool();
      const wrapped: SqlClient = { query: (query, params) => current.sql.query(query, params), async transaction(fn) {
        const result = await current.sql.transaction(fn);
        if (loseApplyResponse && typeof result === "object" && result !== null && "status" in result && result.status === "applied") { loseApplyResponse = false; throw new Error("Simulated response loss after candidate transaction commit"); }
        return result;
      } };
      return { ...current, sql: wrapped };
    } });
  };
  let runtime = createRuntime();
  const projectPath = (suffix: string) => `/api/projects/${config.projectId}${suffix}`;
  const boardPath = (suffix: string, boardId = config.boardId) => projectPath(`${suffix}?boardId=${boardId}`);
  const mutate = (body: object, boardId = config.boardId) => workspace({ method: "POST", path: boardPath("/artifact-mutations", boardId), body: { clientTimestamp: new Date().toISOString(), ...body }, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner);
  const createPoster = async (id: string, boardId = config.boardId) => {
    const scene = initialPosterScene(); pageId = Object.keys(scene.pages)[0]!;
    scene.assets["photo"] = { byteLength: png.length, mediaType: "image/png", width: 1, height: 1 };
    const now = new Date().toISOString();
    const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: id, name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: { photo: resource } } };
    return value<ArtifactPlacementMutationResult>(await mutate({ operation: "create", mutationId: `create-${id}`, document, resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "native-ai-photo" } }], placement: { placementId: id, x: 0, y: 0, width: 400, height: 300 } }, boardId));
  };
  const prepare = async (created: ArtifactPlacementMutationResult, key: string) => {
    const board = (await boards.getLatestBoardSnapshot(config.boardId))!;
    const task = value<{ taskAttempt: DurableTaskAttempt }>(await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks`, body: {
      capability: "native-edit", structuredIntent: { goal: "Rename this page", scope: "page" },
      selectionProjection: { selectedElementIds: [created.placement!.id], selectedArtifactRevisionId: created.revision!.revisionId, selectedPageId: pageId, selectedSemanticObjectIds: [], pinnedContextRevisionId: board.document.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
      contextRevisionId: board.document.contextRevisionId, baseBoardRevision: board.boardSequence, visibility: "private", idempotencyKey: key,
    } }, owner)).taskAttempt.task.task;
    for (let i = 0; ; i++) {
      assert.ifError(backgroundFailures[0]);
      assert.equal(runtime.isReady(), true, "Runtime must remain ready while preparing a native candidate");
      const state = value<{ taskAttempt: DurableTaskAttempt }>(await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${task.id}` }, owner)).taskAttempt;
      if (state.task.task.status === "ready") break;
      assert.ok(i < 200 && ["running", "queued"].includes(state.task.task.status), JSON.stringify(state)); await delay(25);
    }
    const set = value<{ candidateSets: CandidateSet[] }>(await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${task.id}/candidate-sets` }, owner)).candidateSets[0]!;
    const path = `/api/boards/${config.boardId}/candidate-sets/${set.id}`;
    return { task, set, path, apply: { method: "POST", path: `${path}/apply`, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { idempotencyKey: `apply-${key}`, expectedBaseBoardSequence: board.boardSequence } } };
  };
  try {
    await runtime.start(); value(await workspace({ method: "GET", path: projectPath("/workspace") }, owner));
    value(await workspace({ method: "POST", path: projectPath("/artifact-resource-uploads"), body: { schemaVersion: 1, uploadId: "native-ai-photo", resource, dataBase64: png.toString("base64") } }, owner), 201);
    const created = await createPoster("native-candidate");
    const ready = await prepare(created, "first");
    value(await candidate({ method: "GET", path: `${ready.path}/preview` }, other), 404);
    const preview = value<{ preview: { verdict: string }; revisions: CandidateRevision[]; artifactDiffs: unknown[] }>(await candidate({ method: "GET", path: `${ready.path}/preview` }, owner));
    assert.equal(preview.preview.verdict, "clean"); assert.equal(preview.artifactDiffs.length, 1);
    const proposed = preview.revisions[0]!.proposedArtifactRevisions[0]!.proposedRevisionId;
    assert.equal(await artifacts.getRevision(proposed), undefined);
    const { artifactCapabilities: _caps, ...oldClient } = ready.apply; void _caps; value(await candidate(oldClient, owner), 409);
    assert.equal(await artifacts.getRevision(proposed), undefined, "rejected old-client writes must not partially persist native revisions");
    const applied = value<{ result: { transactionId: string } }>(await candidate(ready.apply, owner));
    assert.equal((await artifacts.getArtifact("native-candidate"))!.currentRevisionId, proposed);
    const document = (await artifacts.getRevision(proposed))!.document; assert.equal(document.kind, "poster"); assert.equal(document.content.scene.pages[pageId]!.name, "AI page 1");
    const resourcePath = projectPath(`/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=native-candidate&revisionId=${encodeURIComponent(proposed)}`);
    assert.deepEqual(value<Buffer>(await workspace({ method: "GET", path: resourcePath }, owner)), png);
    const history = value<BoardHistoryPage>(await workspace({ method: "GET", path: boardPath("/board-history") }, owner));
    const entry = history.entries.find(item => item.originalTransactionId === applied.result.transactionId)!; assert.ok(entry?.available, JSON.stringify(history));
    const undone = value<{ transaction: { transactionId: string } }>(await workspace({ method: "POST", path: boardPath("/board-history/undo"), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { mutationId: "undo-native-ai", originalTransactionId: entry.originalTransactionId, expectedTransactionId: entry.expectedTransactionId } }, owner));
    assert.equal((await artifacts.getArtifact("native-candidate"))!.currentRevisionId, proposed, "undo restores a pin, never destroys retained resources or rewinds the library head");
    value(await workspace({ method: "POST", path: boardPath("/board-history/redo"), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { mutationId: "redo-native-ai", originalTransactionId: entry.originalTransactionId, expectedTransactionId: undone.transaction.transactionId } }, owner));
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    assert.deepEqual(value(await candidate(ready.apply, owner)), applied); assert.deepEqual(value(await workspace({ method: "GET", path: resourcePath }, owner)), png);
    const currentElement = (await boards.getLatestBoardSnapshot(config.boardId))!.document.elements["native-candidate"]!;
    assert.ok(currentElement.type === "poster");
    const stale = await prepare({ ...created, placement: currentElement, revision: { ...created.revision!, revisionId: proposed } }, "stale");
    value(await mutate({ operation: "update", mutationId: "move-before-apply", target: { placementId: currentElement.id, artifactId: currentElement.artifactId, revisionId: currentElement.artifactRevisionId, elementRevision: currentElement.elementRevision }, patch: { x: 50 } }));
    value(await candidate(stale.apply, owner), 409); assert.equal((await artifacts.listArtifactRevisions("native-candidate")).length, 2);

    // The Workflow graph belongs to the default Board, while this target belongs to another Canvas.
    const canvasId = randomUUID();
    value(await workspace({ method: "POST", path: projectPath("/canvases"), body: { canvasId, title: "Native workflow target", intent: "" } }, owner), 201);
    const workflowTarget = await createPoster("workflow-poster", canvasId);
    const graph = value<{ graph: WorkflowGraphDocument }>(await graphs({ method: "POST", path: projectPath("/workflows"), body: { idempotencyKey: "native-workflow", edges: [
      { edgeId: "edit-review", sourceBlockId: "edit", sourcePortId: "artifact", targetBlockId: "review", targetPortId: "artifact" },
      { edgeId: "edit-export", sourceBlockId: "edit", sourcePortId: "artifact", targetBlockId: "export", targetPortId: "artifact" },
      { edgeId: "review-export", sourceBlockId: "review", sourcePortId: "review", targetBlockId: "export", targetPortId: "review" },
    ], blocks: [{ blockId: "edit", kind: "native-edit", label: "Native edit", position: { x: 0, y: 0 }, config: { intent: "Rename the page", boardId: canvasId, placementId: "workflow-poster", artifactId: "workflow-poster", revisionId: workflowTarget.revision!.revisionId, scope: "page", pageId, objectIds: [] } },
      { blockId: "review", kind: "review", label: "Structural review", position: { x: 200, y: 0 }, config: { rubric: "Verify saved source and retained resources" } },
      { blockId: "export", kind: "export", label: "Pinned source archive", position: { x: 400, y: 0 }, config: { format: "poster" } },
    ] } }, owner), 201).graph;
    loseApplyResponse = true;
    const started = value<{ snapshot: WorkflowRunSnapshot }>(await runs({ method: "POST", path: projectPath(`/workflows/${graph.graphId}/runs`), body: { idempotencyKey: "native-run", maxParallelism: 1, maxAttemptsPerBlock: 2 } }, owner), 202).snapshot;
    let completed = started;
    for (let i = 0; ; i++) {
      assert.ifError(backgroundFailures[0]);
      assert.equal(runtime.isReady(), true, "Runtime must remain ready while completing the native Workflow");
      completed = value<{ snapshot: WorkflowRunSnapshot }>(await runs({ method: "GET", path: projectPath(`/workflow-runs/${started.run.runId}`) }, owner)).snapshot;
      if (completed.status === "succeeded") break;
      assert.ok(i < 300 && ["queued", "running"].includes(completed.status), JSON.stringify(completed)); await delay(25);
    }
    assert.equal(completed.blocks[0]!.attempts.length, 2, "response-loss recovery retries the persisted candidate apply");
    assert.equal(modelCalls, 3, "Workflow retry must not call the model again");
    assert.equal((await artifacts.listArtifactRevisions("workflow-poster")).length, 2);
    const output = completed.blocks[0]!.attempts.at(-1)!.outputs![0]!.context.value as { boardId: string; placementId: string; revisionId: string };
    assert.equal(output.boardId, canvasId); assert.equal(output.placementId, "workflow-poster");
    const reviewOutput = completed.blocks.find(block => block.blockId === "review")!.attempts.at(-1)!.outputs![0]!.context.value as { visualReview: string; checks: string[] };
    assert.equal(reviewOutput.visualReview, "not_performed"); assert.ok(reviewOutput.checks.includes("resource_bytes_admitted"));
    const exportOutput = completed.blocks.find(block => block.blockId === "export")!.attempts.at(-1)!.outputs![0]!.context.value as { exportId: string; revisionId: string; downloadUrl: string };
    assert.equal(exportOutput.revisionId, output.revisionId);
    const archive = value<Buffer>(await workspace({ method: "GET", path: exportOutput.downloadUrl.replace("/api/v1/", "/api/") }, owner));
    assert.equal((await importNativePoster(archive)).scene.pages[pageId]!.name, "AI page 3");
    const target = (await boards.getLatestBoardSnapshot(canvasId))!.document.elements["workflow-poster"]!; assert.ok(target.type === "poster"); assert.equal(target.artifactRevisionId, output.revisionId);

    pageId = Object.keys(document.content.scene.pages)[0]!;
    const current = (await boards.getLatestBoardSnapshot(config.boardId))!.document.elements["native-candidate"]!;
    const fenced = await prepare({ ...created, placement: current, revision: { ...created.revision!, revisionId: proposed } }, "fenced");
    await runtime.stop();
    // Test the same production guard and candidate transaction under real lease/cancel races.
    const runStore = new PostgresWorkflowRunStore(sql), now = new Date().toISOString(), runId = "native-fence-run";
    await runStore.createRun({ run: { runId, projectId: config.projectId, graphId: graph.graphId, graphVersion: graph.version, createdBy: owner.actorId, createdAt: now, policy: { maxParallelism: 1, maxAttemptsPerBlock: 2 } }, idempotencyKey: runId });
    const claimed = await runStore.claimRun({ projectId: config.projectId, owner: "native-fence-test", leaseToken: "native-fence-token", now, leaseUntil: new Date(Date.now() + 60_000).toISOString() }); assert.equal(claimed!.snapshot.run.runId, runId);
    const execution = { runId, signal: new AbortController().signal, executionFence: { leaseToken: claimed!.lease.leaseToken, leaseVersion: claimed!.lease.leaseVersion } };
    await runStore.appendClaimedEvent({ projectId: config.projectId, runId, ...execution.executionFence, event: { eventId: "native-fence-start", type: "run_started", observedAt: new Date().toISOString() } });
    const exports = new PostgresNativeExportStore(sql, { authorize: async () => {}, admitDocument: admitNativeArtifactResources });
    const exportActor = { tenantId: config.tenantId, projectId: config.projectId, actorId: owner.actorId, authorization: { authMethod: "google" as const } };
    const exportBody = { schemaVersion: 1, idempotencyKey: "fenced-workflow-export", format: "poster", options: {} };
    await assert.rejects(exports.create("native-candidate", proposed, exportBody, exportActor, tx => authorizeNativeWorkflowApply(tx, { ...execution, executionFence: { ...execution.executionFence, leaseVersion: execution.executionFence.leaseVersion + 1 } }, config.projectId, owner.actorId)), /lease is stale/);
    let exportChecks = 0;
    await assert.rejects(exports.create("native-candidate", proposed, exportBody, exportActor, async tx => {
      await authorizeNativeWorkflowApply(tx, execution, config.projectId, owner.actorId);
      if (++exportChecks === 1) { await tx.query("UPDATE workflow_run_execution_lease SET expires_at=clock_timestamp() + interval '1 millisecond' WHERE project_id=$1 AND run_id=$2", [config.projectId, runId]); await delay(15); }
    }), /lease is stale/);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM artifact_export_job WHERE idempotency_key=$1", [exportBody.idempotencyKey])).rows[0].n, 0, "export enqueue rolls back when the Workflow lease expires inside the transaction");
    const candidateRequest = { method: "POST", path: fenced.apply.path, body: fenced.apply.body };
    const makeCandidate = (beforeApply: NonNullable<Parameters<typeof createPostgresCandidateHandler>[3]>["beforeApply"]) => createPostgresCandidateHandler(sql, config, undefined, { tenantId: config.tenantId, projectId: config.projectId, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES,
      authorize: async () => {}, resources: { authorize: async () => {}, admitDocument: admitNativeArtifactResources }, ...(beforeApply === undefined ? {} : { beforeApply }) });
    await assert.rejects(makeCandidate(tx => authorizeNativeWorkflowApply(tx, { ...execution, executionFence: { ...execution.executionFence, leaseVersion: execution.executionFence.leaseVersion + 1 } }, config.projectId, owner.actorId))(candidateRequest), /lease is stale/);
    let checks = 0;
    await assert.rejects(makeCandidate(async tx => {
      await authorizeNativeWorkflowApply(tx, execution, config.projectId, owner.actorId);
      if (++checks === 1) { await tx.query("UPDATE workflow_run_execution_lease SET expires_at=clock_timestamp() + interval '1 millisecond' WHERE project_id=$1 AND run_id=$2", [config.projectId, runId]); await delay(15); }
    })(candidateRequest), /lease is stale/);
    assert.equal((await artifacts.listArtifactRevisions("native-candidate")).length, 2, "lease expiration before commit rolls back the Board, revision, resources and apply reservation");
    let acquired!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { acquired = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const cancellation = sql.transaction(async tx => {
      await tx.query("SELECT run_id FROM workflow_run WHERE project_id=$1 AND run_id=$2 FOR UPDATE", [config.projectId, runId]); acquired(); await gate;
      await new PostgresWorkflowRunStore(bindSqlClientToTransaction(tx)).appendEvent({ projectId: config.projectId, runId, event: { eventId: "native-fence-cancel", type: "run_cancel_requested", requestedBy: owner.actorId, observedAt: new Date().toISOString() } });
    });
    await locked;
    const cancelledApply = makeCandidate(tx => authorizeNativeWorkflowApply(tx, execution, config.projectId, owner.actorId))(candidateRequest);
    const rejected = assert.rejects(cancelledApply, /cancelled or its execution authority changed/);
    await delay(20); release(); await cancellation; await rejected;
    await assert.rejects(exports.create("native-candidate", proposed, exportBody, exportActor, tx => authorizeNativeWorkflowApply(tx, execution, config.projectId, owner.actorId)), /cancelled or its execution authority changed/);
    const orphaned = (await exports.create("native-candidate", proposed, { ...exportBody, idempotencyKey: "cancelled-workflow-recovery" }, { ...exportActor, authorization: { ...exportActor.authorization, workflowRunId: runId } })).job;
    runtime = createRuntime(); await runtime.start();
    for (let i = 0; ; i++) {
      const state = await exports.get(orphaned.exportId, exportActor);
      if (state.status === "cancelled") break;
      assert.ok(i < 100 && ["queued", "running"].includes(state.status), JSON.stringify(state)); await delay(25);
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM content_blob_descriptor WHERE scope->>'attemptId'=$1", [orphaned.exportId])).rows[0].n, 0, "a recovered export from a cancelled Workflow cannot publish bytes");
    assert.equal((await artifacts.listArtifactRevisions("native-candidate")).length, 2);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
