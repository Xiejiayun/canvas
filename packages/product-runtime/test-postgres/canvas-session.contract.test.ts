import assert from "node:assert/strict";
import test from "node:test";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { Pool } from "pg";
import { ARTIFACT_CLIENT_CAPABILITIES, type ArtifactPlacementMutationResult } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresPersistenceAdapter } from "@societas/persistence-postgres";
import type { ProjectContextRevision } from "@societas/project-context";
import type { DiagramPrototypeDocument } from "@societas/prototype-artifacts";
import { createPostgresRuntimeComposition, hashProjectApiTokenSecret, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity, type ProjectApiTokenAuthenticationPort } from "../src/index.js";
import { deterministicPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { PostgresGenerationRunStore } from "../src/generation-run-store.js";

const owner: ProductRequestIdentity = { actorId: "google:canvas-owner", email: "canvas-owner@example.com", displayName: "Canvas owner", authMethod: "google" };
const canvasA = "3a44cf0d-7422-46bb-97a2-4f6e01d20350";
const canvasB = "f9fb2a0b-5bf7-48fa-9546-7c6b6873c349";

function value<T>(response: { statusCode: number; body: unknown }, statusCode = 200): T {
  assert.equal(response.statusCode, statusCode, JSON.stringify(response.body));
  return response.body as T;
}

test("a Project token can create and arrange an Agent-authored App without returning the private workspace", { timeout: 120_000 }, async context => {
  const container = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email });
  let workspace!: ProductRuntimeApiHandler, tokens: ProjectApiTokenAuthenticationPort | undefined;
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    workspace = input.workspaceHandler;
    tokens = input.apiTokenStore;
    return { async listen() {}, async close() {} };
  } }));
  context.after(async () => { try { await runtime.stop(); } finally { await container.stop(); } });
  await runtime.start();
  assert.ok(tokens);
  const root = `/api/projects/${config.projectId}`;
  value(await workspace({ method: "GET", path: `${root}/canvases` }, owner));
  const created = await workspace({ method: "POST", path: `${root}/api-tokens`, body: {
    name: "Canvas Agent test", scope: "write", expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  } }, owner);
  assert.equal(created.statusCode, 201);
  const tokenHash = hashProjectApiTokenSecret((created.body as { secret: string }).secret);
  const principal = await tokens.authenticateToken(tokenHash, new Date().toISOString());
  assert.ok(principal);
  const identity: ProductRequestIdentity = { actorId: principal.actorId, email: principal.email, displayName: principal.displayName,
    authMethod: "api_token", apiTokenId: principal.tokenId, apiTokenProjectId: principal.projectId, apiTokenScope: principal.scope };
  const call = (method: string, path: string, body?: object) => workspace({ method, path: root + path, body, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, identity);
  assert.equal(value<{ readOnly: boolean }>(await call("GET", "/canvases")).readOnly, false);
  value(await call("POST", "/canvases", { canvasId: canvasA, title: "Agent", intent: "" }), 201);
  const now = new Date().toISOString();
  const mutation = { operation: "create", clientTimestamp: now, mutationId: "create-agent-app", resources: [],
    placement: { placementId: "app-one", x: 0, y: 0, width: 1280, height: 800 },
    document: { schemaVersion: 1, prototypeId: "html-one", name: "My App", kind: "html", preset: "web", purpose: "prototype", createdAt: now, updatedAt: now,
      defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body>Agent</body></html>" }] } };
  const saved = value<ArtifactPlacementMutationResult>(await call("POST", `/artifact-mutations?boardId=${canvasA}`, mutation));
  assert.equal(saved.placement?.id, "app-one");
  const organize = { action: "set_bookmark", elementId: "app-one", bookmarked: true, expectedBoardRevision: saved.boardRevision, idempotencyKey: "bookmark", clientTimestamp: now };
  const result = value<{ board: { elements: { "app-one": { bookmarked: boolean } } } }>(await call("POST", `/canvas-organization?boardId=${canvasA}`, organize));
  assert.equal(result.board.elements["app-one"].bookmarked, true);
  assert.deepEqual(Object.keys(result).sort(), ["board", "boardId", "organization", "projectId"]);
  assert.deepEqual(value<{ board: unknown }>(await call("GET", `/canvas-board?boardId=${canvasA}`)).board, result.board);
  value(await workspace({ method: "POST", path: `${root}/api-tokens/${principal.tokenId}/revoke`, body: { expectedStatus: "active" } }, owner));
  assert.equal(await tokens.authenticateToken(tokenHash, new Date().toISOString()), undefined);
  assert.equal((await call("POST", `/artifact-mutations?boardId=${canvasA}`, mutation)).statusCode, 403);
});

test("a workspace read cannot pair an older board with a newly completed generation", { timeout: 120_000 }, async context => {
  const container = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email });
  let workspace!: ProductRuntimeApiHandler;
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    workspace = input.workspaceHandler;
    return { async listen() {}, async close() {} };
  } }, { accountModels: {
    async resolveRoute() { return { providerId: deterministicPrototypeGenerationProvider.id, modelOrAgentId: "canvas-model" }; },
    providerFor: () => deterministicPrototypeGenerationProvider,
  } }));
  context.after(async () => { try { await runtime.stop(); } finally { await container.stop(); } });
  await runtime.start();
  const root = `/api/projects/${config.projectId}`;
  value(await workspace({ method: "POST", path: `${root}/canvases`, body: { canvasId: canvasA, title: "Snapshot", intent: "" } }, owner), 201);
  const generate = async (idempotencyKey: string) => value(await workspace({ method: "POST", path: `${root}/generations?boardId=${canvasA}`,
    body: { idempotencyKey, intent: `Architecture for ${idempotencyKey}`, kind: "architecture", scope: "project", anchor: { x: 80, y: 100 } } }, owner), 201);
  const read = async () => value<{
    canvas: { prototypeCount: number };
    generations: Array<{ idempotencyKey: string; prototypeId: string; status: string }>;
    prototypes: Array<{ revision: { document: { prototypeId: string } } }>;
  }>(await workspace({ method: "GET", path: `${root}/workspace?boardId=${canvasA}` }, owner));
  await generate("first");
  const before = await read();
  assert.equal(before.canvas.prototypeCount, 1);
  const getSnapshot = PostgresPersistenceAdapter.prototype.getLatestBoardSnapshot;
  let interleaved = false;
  context.mock.method(PostgresPersistenceAdapter.prototype, "getLatestBoardSnapshot", async function (this: PostgresPersistenceAdapter, boardId: string) {
    const snapshot = await getSnapshot.call(this, boardId);
    if (boardId === canvasA && !interleaved) {
      interleaved = true;
      await generate("second");
    }
    return snapshot;
  });
  const during = await read();
  assert.ok(interleaved, "The writer must commit after the board read and before projection.");
  assert.deepEqual(during.generations.map(run => run.idempotencyKey), ["first"]);
  assert.deepEqual(during, before, "The board, placements, runs and canvas summary must reflect the same snapshot.");
  const after = await read();
  assert.equal(after.canvas.prototypeCount, 2);
  assert.equal(after.prototypes.length, 2);
  assert.equal(after.generations.length, 2);
  for (const run of after.generations) {
    assert.equal(run.status, "completed");
    assert.equal(after.prototypes.filter(item => item.revision.document.prototypeId === run.prototypeId).length, 1);
  }
});

test("Web canvases persist independent boards, scope editing and collaboration, and retain the legacy board across restart", { timeout: 120_000 }, async () => {
  const container = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler, lifecycle!: ProductRuntimeApiHandler, candidate!: ProductRuntimeApiHandler, workflow!: ProductRuntimeApiHandler, runs!: ProductRuntimeApiHandler, schedules!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) {
    workspace = input.workspaceHandler; lifecycle = input.handler; candidate = input.candidateHandler; workflow = input.workflowGraphHandler; runs = input.workflowRunHandler; schedules = input.workflowScheduleHandler;
    return { async listen() {}, async close() {} };
  } }, { accountModels: { async resolveRoute() { return { providerId: "canvas-fixture", modelOrAgentId: "canvas-model" }; }, providerFor() { return {
    id: "canvas-fixture", async generate(input) {
      if (input.artifactEdit === undefined) return deterministicPrototypeGenerationProvider.generate(input);
      const document = structuredClone(input.artifactEdit.document);
      assert.equal(document.kind, "diagram");
      document.nodes[document.nodeOrder[0]!]!.label = "Updated in the first canvas";
      return { document, providerId: "canvas-fixture" };
    },
  }; } } }));
  const path = (suffix: string, boardId?: string) => `/api/projects/${config.projectId}${suffix}${boardId === undefined ? "" : `?boardId=${boardId}`}`;
  const read = (boardId?: string) => workspace({ method: "GET", path: path("/workspace", boardId) }, owner);
  type Workspace = { canvas: { canvasId: string; title: string; intent: string }; board: { boardRevision: number; contextRevisionId: string; elements: Record<string, unknown> }; prototypes: Array<{ elementId: string; revision: { artifactId: string; revisionId: string; document: DiagramPrototypeDocument } }> };
  const generate = (boardId?: string) => workspace({ method: "POST", path: path("/generations", boardId), body: { idempotencyKey: "same-generation-key", intent: `Architecture for ${boardId ?? "legacy"}`, kind: "architecture", scope: "project", anchor: { x: 80, y: 100 } } }, owner);
  let runtime = createRuntime();
  let failure: unknown;
  try {
    await runtime.start();
    assert.deepEqual(value<{ canvases: Array<{ canvasId: string }> }>(await workspace({ method: "GET", path: path("/canvases") }, owner)).canvases.map((canvas) => canvas.canvasId), [config.boardId]);
    value(await generate(), 201);
    for (const [canvasId, title] of [[canvasA, "First canvas"], [canvasB, "Second canvas"]] as const) {
      const request = { method: "POST", path: path("/canvases"), body: { canvasId, title, intent: `${title} brief` } };
      const created = value<{ canvas: { createdAt: string } }>(await workspace(request, owner), 201);
      const replayed = value<{ canvas: { createdAt: string } }>(await workspace(request, owner));
      assert.equal(replayed.canvas.createdAt, created.canvas.createdAt);
      assert.equal((await workspace({ ...request, body: { ...request.body, title: "Changed title" } }, owner)).statusCode, 409);
      assert.equal(value<Workspace>(await read(canvasId)).prototypes.length, 0);
      value(await generate(canvasId), 201);
    }
    let first = value<Workspace>(await read(canvasA));
    const second = value<Workspace>(await read(canvasB));
    const legacy = value<Workspace>(await read());
    assert.equal(first.canvas.title, "First canvas");
    assert.equal(first.canvas.intent, "First canvas brief");
    assert.equal(first.prototypes.length, 1);
    assert.equal(second.prototypes.length, 1);
    assert.equal(legacy.prototypes.length, 1);
    const draft = first.prototypes[0]!;
    const readToken = { ...owner, authMethod: "api_token" as const, apiTokenId: "read-token", apiTokenScope: "read" as const, apiTokenProjectId: config.projectId };
    const requestBoard = { method: "GET", path: path("/canvas-board", canvasA) };
    assert.equal(value<{ readOnly: boolean }>(await workspace({ method: "GET", path: path("/canvases") }, readToken)).readOnly, true);
    assert.equal((await workspace({ method: "DELETE", path: path(`/canvases/${canvasA}`) }, readToken)).statusCode, 403);
    assert.equal((await workspace({ method: "POST", path: path("/canvas-organization", canvasA), body: {} }, readToken)).statusCode, 403);
    const board = value<{ boardId: string; board: { boardRevision: number } }>(await workspace(requestBoard, readToken));
    assert.equal(board.boardId, canvasA);
    assert.equal(board.board.boardRevision, first.board.boardRevision);
    assert.deepEqual(Object.keys(board).sort(), ["board", "boardId", "projectId", "schemaVersion"]);
    assert.equal((await workspace(requestBoard, { ...readToken, apiTokenProjectId: "other-project" })).statusCode, 404);
    assert.notEqual(draft.revision.artifactId, second.prototypes[0]!.revision.artifactId);
    assert.notEqual(draft.revision.artifactId, legacy.prototypes[0]!.revision.artifactId);
    assert.equal((await read("missing-canvas")).statusCode, 404);
    assert.equal((await workspace({ method: "GET", path: `${path("/workspace")}?boardId=${canvasA}&boardId=${canvasB}` }, owner)).statusCode, 404);
    assert.equal((await workspace({ method: "GET", path: path("/canvases") }, { ...owner, actorId: "outsider", email: "outsider@example.com" })).statusCode, 404);
    assert.equal((await workspace({ method: "POST", path: path("/canvases"), body: { canvasId: "1bf19b87-28be-4f3e-8a41-56a36a70b455", title: "Blocked", intent: "" } }, { ...owner, authMethod: "api_token", apiTokenId: "read-token", apiTokenScope: "read", apiTokenProjectId: config.projectId })).statusCode, 403);

    // Artifact writes cannot silently mutate another Canvas in the same Project.
    assert.equal((await workspace({ method: "POST", path: path(`/drafts/${encodeURIComponent(draft.revision.revisionId)}/keep`, canvasB), body: {} }, owner)).statusCode, 409);
    assert.equal((await workspace({ method: "POST", path: path(`/drafts/${encodeURIComponent(draft.revision.revisionId)}/discard`, canvasB) }, owner)).statusCode, 404);
    assert.equal((await workspace({ method: "GET", path: path(`/artifacts/${encodeURIComponent(draft.revision.artifactId)}/revisions`, canvasB) }, owner)).statusCode, 404);
    const moved = await workspace({ method: "POST", path: path("/canvas-organization", canvasA), body: { action: "set_bookmark", elementId: draft.elementId, bookmarked: true, expectedBoardRevision: first.board.boardRevision, idempotencyKey: "bookmark", clientTimestamp: new Date().toISOString() } }, owner);
    first = value<Workspace>(moved);
    assert.deepEqual(value<Workspace>(await read(canvasB)).board, second.board);

    const commentRequest = { method: "POST", path: path("/comments", canvasA), body: { anchor: { kind: "element", elementId: draft.elementId }, body: "Comment on first canvas", idempotencyKey: "comment-key" } };
    value(await workspace(commentRequest, owner), 201);
    assert.deepEqual(value<{ comments: unknown[] }>(await workspace({ method: "GET", path: path("/comments", canvasB) }, owner)).comments, []);
    const comments = value<{ comments: Array<{ orphaned: boolean }> }>(await workspace({ method: "GET", path: path("/comments", canvasA) }, owner));
    assert.equal(comments.comments.length, 1);
    assert.equal(comments.comments[0]!.orphaned, false);
    value(await workspace({ method: "POST", path: path("/presence/sessions", canvasA), body: { boardId: canvasA, sessionId: "presence-first", sequence: 1, activity: "active", cursor: null, selection: { nodeIds: [] }, viewport: { x: 0, y: 0, zoom: 1 } } }, owner));
    assert.equal(value<{ presence: { members: unknown[] } }>(await workspace({ method: "GET", path: path("/presence", canvasB) }, owner)).presence.members.length, 0);
    assert.equal(value<{ presence: { members: unknown[] } }>(await workspace({ method: "GET", path: path("/presence", canvasA) }, owner)).presence.members.length, 1);

    // Shared Project memory is repinned on every Canvas atomically.
    const context = value<{ context: ProjectContextRevision }>(await workspace({ method: "GET", path: path("/context", canvasA) }, owner)).context;
    const contextRequest = { method: "POST", path: path("/context", canvasA), body: { expectedRevisionNumber: context.revisionNumber, expectedBoardRevision: first.board.boardRevision, idempotencyKey: "shared-project-memory", projectGoals: ["Shared memory across canvases"], targetAudiences: context.targetAudiences, brandVoice: context.brandVoice, semanticRationale: context.semanticRationale, accessibilityPolicy: context.accessibilityPolicy, forbiddenPatterns: context.forbiddenPatterns } };
    const savedContext = value<{ context: ProjectContextRevision }>(await workspace(contextRequest, owner)).context;
    value(await workspace(contextRequest, owner));
    for (const id of [undefined, canvasA, canvasB]) assert.equal(value<Workspace>(await read(id)).board.contextRevisionId, savedContext.id);

    // A complete account edit uses the selected Board through worker, Preview and Apply.
    first = value<Workspace>(await read(canvasA));
    const taskResponse = value<{ taskAttempt: { task: { task: { id: string } } } }>(await lifecycle({ method: "POST", path: `/api/boards/${canvasA}/agent-tasks?boardId=${canvasA}`, body: { capability: "prototype-edit", structuredIntent: { goal: "Rename the first node", scope: "prototype" }, selectionProjection: { selectedElementIds: [draft.elementId], selectedArtifactRevisionId: draft.revision.revisionId, selectedSemanticObjectIds: [], pinnedContextRevisionId: savedContext.id, allowedOperationTypes: ["replaceArtifactRevision"] }, contextRevisionId: savedContext.id, baseBoardRevision: first.board.boardRevision, visibility: "private", idempotencyKey: "edit-first-canvas" } }, owner));
    const taskId = taskResponse.taskAttempt.task.task.id;
    assert.equal((await lifecycle({ method: "GET", path: `/api/boards/${canvasB}/agent-tasks/${taskId}` }, owner)).statusCode, 404);
    for (let attempt = 0; ; attempt++) {
      const task = value<{ taskAttempt: { task: { task: { status: string } } } }>(await lifecycle({ method: "GET", path: `/api/boards/${canvasA}/agent-tasks/${taskId}` }, owner));
      if (task.taskAttempt.task.task.status === "ready") break;
      assert.ok(attempt < 200 && ["queued", "running"].includes(task.taskAttempt.task.task.status), JSON.stringify(task));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const sets = value<{ candidateSets: Array<{ id: string }> }>(await lifecycle({ method: "GET", path: `/api/boards/${canvasA}/agent-tasks/${taskId}/candidate-sets` }, owner));
    const candidateId = sets.candidateSets[0]!.id;
    assert.equal((await candidate({ method: "GET", path: `/api/boards/${canvasB}/candidate-sets/${candidateId}/preview` }, owner)).statusCode, 404);
    value(await candidate({ method: "GET", path: `/api/boards/${canvasA}/candidate-sets/${candidateId}/preview?boardId=${canvasA}` }, owner));
    value(await candidate({ method: "POST", path: `/api/boards/${canvasA}/candidate-sets/${candidateId}/apply`, body: { idempotencyKey: "apply-first", expectedBaseBoardSequence: first.board.boardRevision } }, owner));
    first = value<Workspace>(await read(canvasA));
    assert.equal(first.prototypes[0]!.revision.document.nodes[draft.revision.document.nodeOrder[0]!]!.label, "Updated in the first canvas");
    assert.equal(value<Workspace>(await read(canvasB)).prototypes[0]!.revision.revisionId, second.prototypes[0]!.revision.revisionId);

    const graphBody = { idempotencyKey: "same-graph-key", blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "A brief" } }], edges: [] };
    const graphA = value<{ graph: { graphId: string } }>(await workflow({ method: "POST", path: path("/workflows", canvasA), body: graphBody }, owner), 201).graph;
    const graphB = value<{ graph: { graphId: string } }>(await workflow({ method: "POST", path: path("/workflows", canvasB), body: graphBody }, owner), 201).graph;
    assert.notEqual(graphA.graphId, graphB.graphId);
    assert.equal(value<{ graphs: unknown[] }>(await workflow({ method: "GET", path: path("/workflows", canvasA) }, owner)).graphs.length, 1);
    assert.equal((await workflow({ method: "GET", path: path(`/workflows/${graphA.graphId}`, canvasB) }, owner)).statusCode, 404);
    assert.equal((await runs({ method: "POST", path: path(`/workflows/${graphA.graphId}/runs`, canvasB), body: { idempotencyKey: "run", maxParallelism: 1, maxAttemptsPerBlock: 1 } }, owner)).statusCode, 404);
    assert.equal(value<{ schedules: unknown[] }>(await schedules({ method: "GET", path: path("/workflow-schedules", canvasA) }, owner)).schedules.length, 0);

    const beforeRestart = value<{ canvases: Array<{ canvasId: string; title: string; prototypeCount: number }> }>(await workspace({ method: "GET", path: path("/canvases") }, owner)).canvases;
    assert.equal(beforeRestart.length, 3);
    assert.ok(beforeRestart.every((canvas) => canvas.prototypeCount === 1));
    await runtime.stop();
    runtime = createRuntime();
    await runtime.start();
    assert.deepEqual(value<{ canvases: unknown[] }>(await workspace({ method: "GET", path: path("/canvases") }, owner)).canvases, beforeRestart);
    assert.deepEqual(value<Workspace>(await read(canvasA)).prototypes, first.prototypes);
    assert.equal(value<Workspace>(await read(canvasB)).canvas.title, "Second canvas");
    assert.deepEqual(value<Workspace>(await read()).prototypes, legacy.prototypes);

    const emptyCanvas = "df903e96-7270-467b-93c3-dce16a7d56b1";
    const emptyInput = { canvasId: emptyCanvas, title: "Unfinished canvas", intent: "" };
    value(await workspace({ method: "POST", path: path("/canvases"), body: emptyInput }, owner), 201);
    const remove = (id: string, identity = owner) => workspace({ method: "DELETE", path: path(`/canvases/${encodeURIComponent(id)}`) }, identity);
    assert.equal((await remove(emptyCanvas, { ...owner, actorId: "outsider", email: "outsider@example.com" })).statusCode, 404);
    assert.equal((await remove(emptyCanvas, { ...owner, authMethod: "api_token", apiTokenId: "read-token", apiTokenScope: "read", apiTokenProjectId: config.projectId })).statusCode, 403);
    assert.equal((await workspace({ method: "DELETE", path: `/api/projects/other-project/canvases/${emptyCanvas}` }, owner)).statusCode, 404);
    assert.equal((await remove("missing-canvas")).statusCode, 404);

    // Running work blocks deletion; failed/interrupted work remains removable.
    const pool = new Pool({ connectionString: container.getConnectionUri() });
    try {
      const generations = new PostgresGenerationRunStore(createPgSqlClient(pool));
      const scope = { tenantId: config.tenantId, projectId: config.projectId, boardId: emptyCanvas };
      const claimInput = { ...scope, generationId: "delete-active", prototypeId: "delete-prototype", actorId: owner.actorId, request: { intent: "A pending generation" } };
      const claimed = await generations.claim(claimInput);
      assert.equal((await remove(emptyCanvas)).statusCode, 409);
      assert.equal((await read(emptyCanvas)).statusCode, 200);
      await generations.finish(scope, claimInput.generationId, claimed.token!, "failed", { code: "test_failure", message: "Generation failed" });
      const raceInput = { ...claimInput, generationId: "delete-race" };
      const [deletion, racedClaim] = await Promise.all([
        remove(emptyCanvas),
        generations.claim(raceInput).then(result => ({ ok: true as const, result }), error => ({ ok: false as const, error: error as Error })),
      ]);
      if (racedClaim.ok) {
        assert.equal(deletion.statusCode, 409, "Deletion must not overtake a generation claim.");
        await generations.finish(scope, raceInput.generationId, racedClaim.result.token!, "failed");
        value(await remove(emptyCanvas));
      } else {
        value(deletion);
        assert.match(racedClaim.error.message, /canvas was deleted/);
      }
      value(await remove(emptyCanvas));
      await assert.rejects(generations.claim(claimInput), (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "canvas_deleted");
      // Older accounts may have a baseline Board without a catalog record.
      await pool.query("DELETE FROM canvas WHERE canvas_id = $1 AND project_id = $2", [config.boardId, config.projectId]);
    } finally { await pool.end(); }
    assert.equal((await read(emptyCanvas)).statusCode, 404);
    assert.equal((await generate(emptyCanvas)).statusCode, 404);
    assert.equal((await workspace({ method: "POST", path: path("/canvases"), body: emptyInput }, owner)).statusCode, 409);
    const sharedBoard = value<Workspace>(await read(canvasB));
    const share = value<{ shareLink: { linkId: string } }>(await workspace({ method: "POST", path: path("/share-links"), body: {
      target: { kind: "board_snapshot", boardId: canvasB, boardSequence: sharedBoard.board.boardRevision },
      audience: "project_members", capabilities: ["view"], expiresAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: "share-before-delete",
    } }, owner), 201);
    const readShare = () => workspace({ method: "GET", path: `/api/share-links/${share.shareLink.linkId}` }, owner);
    assert.equal((await readShare()).statusCode, 200);
    value(await remove(canvasB));
    const unavailableShare = await readShare();
    assert.equal(unavailableShare.statusCode, 409);
    assert.equal((unavailableShare.body as { preview?: unknown }).preview, undefined);
    value(await remove(config.boardId));
    assert.equal((await read(canvasB)).statusCode, 404);
    assert.equal((await read()).statusCode, 404);
    assert.equal((await lifecycle({ method: "GET", path: `/api/boards/${canvasB}/agent-tasks` }, owner)).statusCode, 404);
    assert.deepEqual(value<{ canvases: Array<{ canvasId: string }> }>(await workspace({ method: "GET", path: path("/canvases") }, owner)).canvases.map(canvas => canvas.canvasId), [canvasA]);
    await runtime.stop();
    runtime = createRuntime();
    await runtime.start();
    assert.deepEqual(value<{ canvases: Array<{ canvasId: string }> }>(await workspace({ method: "GET", path: path("/canvases") }, owner)).canvases.map(canvas => canvas.canvasId), [canvasA]);
    assert.deepEqual(value<Workspace>(await read(canvasA)).prototypes, first.prototypes);
    assert.equal((await read()).statusCode, 404);
    const replacementId = "d8d55d7c-f5cc-4fc0-bf65-e0c370bf17f0";
    value(await workspace({ method: "POST", path: path("/canvases"), body: { canvasId: replacementId, title: "A fresh canvas", intent: "" } }, owner), 201);
    assert.equal(value<Workspace>(await read(replacementId)).board.contextRevisionId, savedContext.id);
    value(await remove(replacementId));
  } catch (error) { failure = error; }
  try { await runtime.stop(); } catch (error) { failure ??= error; }
  try { await container.stop(); } catch (error) { failure ??= error; }
  if (failure !== undefined) throw failure;
});
