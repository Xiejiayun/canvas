import assert from "node:assert/strict";
import test from "node:test";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";
import { createPgSqlClient, PostgresPersistenceAdapter, PostgresPrototypeArtifactStore, type SqlClient } from "@societas/persistence-postgres";
import type { DiagramPrototypeDocument } from "@societas/prototype-artifacts";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";
import { deterministicPrototypeGenerationProvider, type PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

const owner: ProductRequestIdentity = { actorId: "google:edit-owner", email: "edit-owner@example.com", displayName: "Edit owner", authMethod: "google" };
const other: ProductRequestIdentity = { actorId: "google:edit-other", email: "edit-other@example.com", displayName: "Other project owner", authMethod: "google" };

test("account edits persist requester identity and preserve private Preview, Apply and history across restart", { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
  const pool = new Pool({ connectionString: container.getConnectionUri() });
  const sql = createPgSqlClient(pool);
  const boards = new PostgresPersistenceAdapter(sql);
  const artifacts = new PostgresPrototypeArtifactStore(sql);
  const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: `${owner.email},${other.email}`, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  const invokedActors: string[] = [];
  let generationCalls = 0;
  let routeGate: { calls: number; entered(): void; wait: Promise<void> } | undefined;
  let claimDeliveryGate: { entered(): void; wait: Promise<void> } | undefined;
  let onIdleClaim: (() => void) | undefined;
  const provider: PrototypeGenerationProvider = { id: "account-fixture", async generate(input) {
    generationCalls += 1;
    if (input.artifactEdit === undefined) {
      const result = await deterministicPrototypeGenerationProvider.generate(input);
      result.document.sourceFiles = [{ path: "notes.txt", content: "Preserve the source exactly." }];
      return { ...result, providerId: "account-fixture" };
    }
    const document = structuredClone(input.artifactEdit.document);
    assert.equal(document.kind, "diagram");
    if (input.artifactEdit.scope === "selection") document.nodes[input.artifactEdit.semanticObjectIds[0]!]!.label = "Requested account rename";
    else {
      document.nodes.cache = { id: "cache", type: "cache", label: "Added cache", x: 1100, y: 300, width: 180, height: 90 };
      document.nodeOrder.push("cache");
      document.edges.cache_link = { id: "cache_link", sourceNodeId: document.nodeOrder[0]!, targetNodeId: "cache", kind: "dependency" };
      document.edgeOrder.push("cache_link");
    }
    return { document, providerId: "account-fixture" };
  } };
  const accountModels = {
    async resolveRoute(actorId: string) {
      if (routeGate !== undefined && ++routeGate.calls === 2) { routeGate.entered(); await routeGate.wait; }
      return actorId === owner.actorId ? { providerId: "account-fixture", modelOrAgentId: "account-model" } : undefined;
    },
    providerFor(actorId: string) { assert.equal(actorId, owner.actorId); invokedActors.push(actorId); return provider; },
  };
  let workspace!: ProductRuntimeApiHandler, lifecycle!: ProductRuntimeApiHandler, candidate!: ProductRuntimeApiHandler;
  const createRuntime = () => {
    const composition = createPostgresRuntimeComposition(config, { async build(input) {
      workspace = input.workspaceHandler; lifecycle = input.handler; candidate = input.candidateHandler;
      return { async listen() {}, async close() {} };
    } }, { accountModels });
    return new ProductRuntime({ ...composition, async openPool() {
      const resource = await composition.openPool();
      const delayedSql: SqlClient = {
        query: (text, params) => resource.sql.query(text, params),
        async transaction(fn) {
          const result = await resource.sql.transaction(fn);
          if (claimDeliveryGate !== undefined && typeof result === "object" && result !== null && "claimed" in result && result.claimed === true) {
            const gate = claimDeliveryGate;
            claimDeliveryGate = undefined;
            // The transaction has committed, but its claimed attempt has not reached
            // the provider yet. Cancellation here cannot find an interaction scope.
            gate.entered();
            await gate.wait;
          }
          if (typeof result === "object" && result !== null && "claimed" in result && result.claimed === false && onIdleClaim !== undefined) {
            const idle = onIdleClaim;
            onIdleClaim = undefined;
            idle();
          }
          return result;
        },
      };
      return { ...resource, sql: delayedSql };
    } });
  };
  let runtime = createRuntime();
  try {
    await runtime.start();
    const generated = await workspace({ method: "POST", path: `/api/projects/${config.projectId}/generations`, body: { idempotencyKey: "seed-diagram", intent: "Existing architecture", kind: "architecture", scope: "project", anchor: { x: 80, y: 100 } } }, owner);
    assert.equal(generated.statusCode, 201, JSON.stringify(generated.body));
    const body = generated.body as { contextRevisionId: string; drafts: Array<{ placement: { elementId: string }; revision: { revisionId: string; artifactId: string; document: DiagramPrototypeDocument } }> };
    const draft = body.drafts[0]!;
    const original = draft.revision.document;
    const targetId = original.nodeOrder.find((id) => original.nodes[id]!.type !== "boundary")!;
    let currentRevisionId = draft.revision.revisionId;
    let expectedDocument = original;
    for (const scope of ["selection", "prototype"] as const) {
      const snapshot = await boards.getLatestBoardSnapshot(config.boardId);
      assert.ok(snapshot);
      const response = await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks`, body: {
        capability: "prototype-edit", structuredIntent: { goal: scope === "selection" ? "Rename selected node" : "Add a cache", scope, requestedByActorId: other.actorId },
        selectionProjection: { selectedElementIds: [draft.placement.elementId], selectedArtifactRevisionId: currentRevisionId, selectedSemanticObjectIds: scope === "selection" ? [targetId] : [], pinnedContextRevisionId: body.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
        contextRevisionId: body.contextRevisionId, baseBoardRevision: snapshot.boardSequence, visibility: "private", idempotencyKey: `edit-${scope}`,
      } }, owner);
      assert.equal(response.statusCode, 200, JSON.stringify(response.body));
      const created = response.body as { taskAttempt: { task: { task: { id: string; requestedByActorId?: string } } } };
      const taskId = created.taskAttempt.task.task.id;
      assert.equal(created.taskAttempt.task.task.requestedByActorId, owner.actorId);
      assert.equal((await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}` }, other)).statusCode, 404);
      for (let attempt = 0; attempt < 200; attempt++) {
        const current = await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}` }, owner);
        const state = current.body as { taskAttempt: { task: { task: { status: string } }; attempt: { terminalOutcome?: unknown } } };
        const status = state.taskAttempt.task.task.status;
        if (status === "ready") break;
        assert.ok(status === "queued" || status === "running", JSON.stringify(state));
        if (attempt === 199) assert.fail("Account edit did not become ready.");
        await new Promise((done) => setTimeout(done, 50));
      }
      const listed = await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}/candidate-sets` }, owner);
      const set = (listed.body as { candidateSets: Array<{ id: string }> }).candidateSets[0]!;
      const previewPath = `/api/boards/${config.boardId}/candidate-sets/${set.id}/preview`;
      assert.equal((await candidate({ method: "GET", path: previewPath }, other)).statusCode, 404);
      const preview = await candidate({ method: "GET", path: previewPath }, owner);
      assert.equal(preview.statusCode, 200, JSON.stringify(preview.body));
      const previewBody = preview.body as { preview: { verdict: string }; revisions: Array<{ proposedOperations: Array<{ type: string }>; proposedArtifactRevisions: Array<{ proposedRevisionId: string }> }> };
      assert.equal(previewBody.preview.verdict, "clean");
      assert.deepEqual(previewBody.revisions[0]!.proposedOperations.map((operation) => operation.type), ["replaceArtifactRevision"]);
      assert.deepEqual((await artifacts.getRevision(currentRevisionId))!.document, expectedDocument, "Preview must not mutate the current artifact.");
      assert.equal((await boards.getLatestBoardSnapshot(config.boardId))!.boardSequence, snapshot.boardSequence);
      const applyRequest = { method: "POST", path: `/api/boards/${config.boardId}/candidate-sets/${set.id}/apply`, body: { idempotencyKey: `apply-${scope}`, expectedBaseBoardSequence: snapshot.boardSequence } };
      assert.equal((await candidate(applyRequest, other)).statusCode, 404);
      const applied = await candidate(applyRequest, owner);
      assert.equal(applied.statusCode, 200, JSON.stringify(applied.body));
      currentRevisionId = previewBody.revisions[0]!.proposedArtifactRevisions[0]!.proposedRevisionId;
      const revision = await artifacts.getRevision(currentRevisionId);
      assert.ok(revision);
      assert.equal(revision.document.kind, "diagram");
      assert.equal(revision.status, "kept");
      assert.equal(revision.document.nodes[targetId]!.label, "Requested account rename");
      assert.equal(revision.document.nodes[targetId]!.x, original.nodes[targetId]!.x);
      assert.deepEqual(revision.document.sourceFiles, original.sourceFiles);
      if (scope === "prototype") {
        assert.equal(revision.document.nodes.cache!.label, "Added cache");
        assert.equal(revision.document.edges.cache_link!.targetNodeId, "cache");
      }
      expectedDocument = revision.document;
      const persisted = await pool.query("SELECT payload->>'requestedByActorId' AS requester FROM agent_task WHERE task_id=$1", [taskId]);
      assert.equal(persisted.rows[0].requester, owner.actorId);
    }
    assert.equal((await artifacts.listArtifactRevisions(draft.revision.artifactId)).length, 3);
    assert.ok(invokedActors.length >= 3 && invokedActors.every((actor) => actor === owner.actorId));
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    routeGate = { calls: 0, entered: () => entered(), wait: new Promise<void>((resolve) => { release = resolve; }) };
    const callsBeforeCancel = generationCalls;
    try {
      const snapshot = (await boards.getLatestBoardSnapshot(config.boardId))!;
      const queued = await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks`, body: {
        capability: "prototype-edit", structuredIntent: { goal: "Cancelled during account preflight", scope: "selection" },
        selectionProjection: { selectedElementIds: [draft.placement.elementId], selectedArtifactRevisionId: currentRevisionId, selectedSemanticObjectIds: [targetId], pinnedContextRevisionId: body.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
        contextRevisionId: body.contextRevisionId, baseBoardRevision: snapshot.boardSequence, visibility: "private", idempotencyKey: "cancel-preflight",
      } }, owner);
      assert.equal(queued.statusCode, 200);
      const taskId = (queued.body as { taskAttempt: { task: { task: { id: string } } } }).taskAttempt.task.task.id;
      await waiting;
      const running = await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}` }, owner);
      const version = (running.body as { taskAttempt: { task: { version: number } } }).taskAttempt.task.version;
      const cancelled = await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}/cancel`, body: { expectedVersion: version } }, owner);
      assert.equal(cancelled.statusCode, 200, JSON.stringify(cancelled.body));
      release();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(generationCalls, callsBeforeCancel, "A cancelled preflight must not start the account model.");
      assert.equal((await artifacts.listArtifactRevisions(draft.revision.artifactId)).length, 3);
    } finally { release(); routeGate = undefined; }

    let releaseClaim!: () => void;
    let claimEntered!: () => void;
    const claimed = new Promise<void>((resolve) => { claimEntered = resolve; });
    claimDeliveryGate = { entered: claimEntered, wait: new Promise<void>((resolve) => { releaseClaim = resolve; }) };
    const callsBeforeClaimCancel = generationCalls;
    try {
      const snapshot = (await boards.getLatestBoardSnapshot(config.boardId))!;
      const queued = await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks`, body: {
        capability: "prototype-edit", structuredIntent: { goal: "Cancelled before the claim is delivered", scope: "selection" },
        selectionProjection: { selectedElementIds: [draft.placement.elementId], selectedArtifactRevisionId: currentRevisionId, selectedSemanticObjectIds: [targetId], pinnedContextRevisionId: body.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
        contextRevisionId: body.contextRevisionId, baseBoardRevision: snapshot.boardSequence, visibility: "private", idempotencyKey: "cancel-claim-delivery",
      } }, owner);
      assert.equal(queued.statusCode, 200);
      const taskId = (queued.body as { taskAttempt: { task: { task: { id: string } } } }).taskAttempt.task.task.id;
      await claimed;
      const running = await lifecycle({ method: "GET", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}` }, owner);
      const version = (running.body as { taskAttempt: { task: { version: number } } }).taskAttempt.task.version;
      const cancelled = await lifecycle({ method: "POST", path: `/api/boards/${config.boardId}/agent-tasks/${taskId}/cancel`, body: { expectedVersion: version } }, owner);
      assert.equal(cancelled.statusCode, 200, JSON.stringify(cancelled.body));
      const drained = new Promise<void>((resolve) => { onIdleClaim = resolve; });
      releaseClaim();
      // Keep the runtime active until its worker finishes this attempt and resumes
      // polling. Shutdown aborting the broker must not make this regression pass.
      await drained;
      await runtime.stop();
      assert.equal(generationCalls, callsBeforeClaimCancel, "A cancellation committed before claim delivery must not invoke the account model.");
      assert.equal((await artifacts.listArtifactRevisions(draft.revision.artifactId)).length, 3);
    } finally { releaseClaim(); claimDeliveryGate = undefined; onIdleClaim = undefined; }
    await runtime.stop();
    runtime = createRuntime();
    await runtime.start();
    assert.equal((await workspace({ method: "GET", path: `/api/projects/${config.projectId}/workspace` }, owner)).statusCode, 200);
    assert.deepEqual((await artifacts.getRevision(currentRevisionId))!.document, expectedDocument);
  } finally {
    await runtime.stop();
    await pool.end();
    await container.stop();
  }
});
