import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setImmediate as yieldImmediate } from "node:timers/promises";

import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { Pool } from "pg";

import { createPgSqlClient, PostgresPersistenceAdapter } from "@societas/persistence-postgres";
import type { DiagramPrototypeDocument } from "@societas/prototype-artifacts";

import { parseProductRuntimeConfig } from "../src/config.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import {
  createPostgresRuntimeComposition,
  type PostgresRuntimeHttpFactory,
  type ProductRuntimeApiHandler,
} from "../src/postgres-runtime.js";
import { deterministicPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { ProductRuntime } from "../src/runtime.js";

type HttpHandlers = Parameters<PostgresRuntimeHttpFactory["build"]>[0];
type HandlerKey = "workspaceHandler" | "workflowGraphHandler" | "workflowRunHandler" | "workflowScheduleHandler" | "handler" | "candidateHandler" | "presenceHandler";
type Response = Awaited<ReturnType<ProductRuntimeApiHandler>>;
interface Home { projectId: string; boardId: string }
interface Draft {
  placement: { elementId: string };
  revision: { revisionId: string; artifactId: string; document: DiagramPrototypeDocument };
}

const person = (name: string, email = `${name}@example.com`): ProductRequestIdentity => ({
  actorId: `google:${name}`, email, displayName: name, authMethod: "google",
});
const ALICE = person("alice");
const BOB = person("bob", "second-owner@example.com");
const LEGACY = person("legacy", "legacy@example.com");
const projectPath = (home: Home) => `/api/projects/${encodeURIComponent(home.projectId)}`;
const boardPath = (home: Home) => `/api/boards/${encodeURIComponent(home.boardId)}`;

function status(response: Response, expected: number, label: string): Response {
  assert.equal(response.statusCode, expected, `${label}: ${JSON.stringify(response.body)}`);
  return response;
}

test("private workspaces route every runtime surface to the signed-in Google account", { timeout: 120_000 }, async (t) => {
  const container = await startTestPostgres();
  const pool = new Pool({
    connectionString: container.getConnectionUri(), max: 1,
    connectionTimeoutMillis: 10_000, query_timeout: 10_000,
  });
  const clientClosures: Promise<void>[] = [];
  pool.on("connect", (client) => {
    clientClosures.push(new Promise<void>((resolve) => { client.once("end", resolve); }));
  });
  const boards = new PostgresPersistenceAdapter(createPgSqlClient(pool));
  const config = parseProductRuntimeConfig({
    DATABASE_URL: container.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake",
    WORKSPACE_OWNER_EMAILS: `${LEGACY.email},${BOB.email}`,
    WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20", WORKFLOW_SCHEDULE_POLL_MS: "50",
  });
  const generatedBy: string[] = [];
  const providerSelections: string[] = [];
  const routeSelections: string[] = [];
  let handlers!: HttpHandlers;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, {
    async build(input) {
      handlers = input;
      return { async listen() {}, async close() {} };
    },
  }, {
    accountModels: {
      async resolveRoute(actorId) {
        routeSelections.push(actorId);
        return { providerId: "private-account-fixture", modelOrAgentId: "private-model" };
      },
      providerFor(actorId) {
        providerSelections.push(actorId);
        return {
          id: "private-account-fixture",
          async generate(input) {
            generatedBy.push(actorId);
            if (input.artifactEdit !== undefined) {
              const document = structuredClone(input.artifactEdit.document);
              assert.equal(document.kind, "diagram");
              const nodeId = document.nodeOrder.find((id) => document.nodes[id]!.type !== "boundary")!;
              document.nodes[nodeId]!.label = `Agent edit for ${actorId}`;
              return { document, providerId: "private-account-fixture" };
            }
            const generated = await deterministicPrototypeGenerationProvider.generate(input);
            return { ...generated, providerId: "private-account-fixture" };
          },
        };
      },
    },
  }));
  const call = (key: HandlerKey, identity: ProductRequestIdentity, method: string, path: string, body?: unknown) =>
    handlers[key]({ method, path, ...(body === undefined ? {} : { body }) }, identity);
  const home = async (identity: ProductRequestIdentity): Promise<Home> => {
    const opened = status(await call("workspaceHandler", identity, "GET", "/api/workspace-access"), 200, `${identity.actorId} home`);
    const access = opened.body as { projectId: string; membership: { role: string; actor: { actorId: string } } };
    assert.equal(access.membership.role, "owner");
    assert.equal(access.membership.actor.actorId, identity.actorId);
    const workspace = status(await call("workspaceHandler", identity, "GET", `/api/projects/${encodeURIComponent(access.projectId)}/workspace`), 200, "own workspace");
    const scope = workspace.body as Home;
    assert.equal(scope.projectId, access.projectId);
    assert.equal(typeof scope.boardId, "string");
    return { projectId: scope.projectId, boardId: scope.boardId };
  };
  const generate = async (identity: ProductRequestIdentity, scope: Home): Promise<Draft> => {
    const created = status(await call("workspaceHandler", identity, "POST", `${projectPath(scope)}/generations?boardId=${encodeURIComponent(scope.boardId)}`, {
      idempotencyKey: "same-key-for-each-user", intent: "A browser connects to an API and a database",
      kind: "architecture", scope: "project", anchor: { x: 80, y: 120 },
    }), 201, "own account generation");
    const draft = (created.body as { drafts: Draft[] }).drafts[0]!;
    assert.equal(draft.revision.document.kind, "diagram");
    return draft;
  };
  let runtime = createRuntime();
  let failure: unknown;
  try {
    await runtime.start();
    const legacyBefore = await boards.getLatestBoardSnapshot(config.boardId);
    const [alice, bob] = await Promise.all([home(ALICE), home(BOB)]);
    assert.notEqual(alice.projectId, bob.projectId);
    assert.notEqual(alice.boardId, bob.boardId);
    assert.notEqual(bob.projectId, config.projectId, "Other configured owners receive a private home.");
    const legacy = await home(LEGACY);
    assert.deepEqual(legacy, { projectId: config.projectId, boardId: config.boardId });
    assert.deepEqual(await boards.getLatestBoardSnapshot(legacy.boardId), legacyBefore);
    const reassignedOwner = person("different-google-subject", LEGACY.email);
    assert.notEqual((await home(reassignedOwner)).projectId, legacy.projectId);
    status(await call("workspaceHandler", reassignedOwner, "GET", `${projectPath(legacy)}/workspace`), 404, "matching email cannot adopt another Google subject's workspace");
    const [aliceDraft, bobDraft] = await Promise.all([generate(ALICE, alice), generate(BOB, bob)]);
    assert.notEqual(aliceDraft.revision.artifactId, bobDraft.revision.artifactId);
    assert.deepEqual([...generatedBy].sort(), [ALICE.actorId, BOB.actorId].sort());

    const edited = structuredClone(aliceDraft.revision.document);
    const editedNode = edited.nodeOrder.find((id) => edited.nodes[id]!.type !== "boundary")!;
    edited.nodes[editedNode]!.label = "Alice's private saved change";
    const saved = status(await call("workspaceHandler", ALICE, "POST", `${projectPath(alice)}/drafts/${encodeURIComponent(aliceDraft.revision.revisionId)}/save`, { document: edited }), 200, "own draft save");
    const savedRevision = (saved.body as { draft: { revisionId: string } }).draft.revisionId;
    const ownArtifact = `${projectPath(alice)}/artifacts/${encodeURIComponent(aliceDraft.revision.artifactId)}`;
    status(await call("workspaceHandler", ALICE, "GET", `${ownArtifact}/revisions/${encodeURIComponent(savedRevision)}/export.svg`), 200, "own SVG export");
    status(await call("workspaceHandler", ALICE, "GET", `${ownArtifact}/revisions`), 200, "own artifact history");
    status(await call("workspaceHandler", ALICE, "GET", `${projectPath(alice)}/context`), 200, "own project context");
    status(await call("presenceHandler", ALICE, "GET", `${boardPath(alice)}/presence/jobs`), 200, "own encoded-board Agent presence");
    for (const encodedProject of [encodeURIComponent(alice.projectId), alice.projectId]) {
      const sessionId = `session-${encodedProject}`;
      status(await call("workspaceHandler", ALICE, "POST", `/api/projects/${encodedProject}/presence/sessions`, {
        boardId: alice.boardId,
        sessionId,
        sequence: 1,
        activity: "active",
        cursor: { x: 16, y: 24 },
        selection: { nodeIds: [] },
        viewport: { x: 0, y: 0, zoom: 1 },
      }), 200, `own presence upsert (${encodedProject})`);
      const listedPresence = status(
        await call("workspaceHandler", ALICE, "GET", `/api/projects/${encodedProject}/presence?boardId=${encodeURIComponent(alice.boardId)}`),
        200,
        `own presence list (${encodedProject})`,
      );
      assert.equal((listedPresence.body as { presence: { members: unknown[] } }).presence.members.length, 1);
      status(
        await call("workspaceHandler", ALICE, "POST", `/api/projects/${encodedProject}/presence/sessions/${encodeURIComponent(sessionId)}/leave`, { sequence: 2 }),
        200,
        `own presence leave (${encodedProject})`,
      );
    }

    const graphCreated = status(await call("workflowGraphHandler", BOB, "POST", `${projectPath(bob)}/workflows`, {
      idempotencyKey: "bob-workflow",
      blocks: [
        { blockId: "input", kind: "input", label: "Bob's input", position: { x: 0, y: 0 }, config: { text: "Bob's private workflow" } },
        { blockId: "diagram", kind: "diagram", label: "Bob's diagram", position: { x: 400, y: 0 }, config: { intent: "Show a private browser to API connection" } },
      ],
      edges: [{ edgeId: "brief", sourceBlockId: "input", sourcePortId: "value", targetBlockId: "diagram", targetPortId: "instructions" }],
    }), 201, "own workflow create");
    const graphId = (graphCreated.body as { graph: { graphId: string } }).graph.graphId;
    const runCreated = status(await call("workflowRunHandler", BOB, "POST", `${projectPath(bob)}/workflows/${encodeURIComponent(graphId)}/runs`, { idempotencyKey: "bob-run" }), 202, "own workflow run");
    const runId = (runCreated.body as { snapshot: { run: { runId: string } } }).snapshot.run.runId;
    for (let attempt = 0; ; attempt += 1) {
      const response = status(await call("workflowRunHandler", BOB, "GET", `${projectPath(bob)}/workflow-runs/${encodeURIComponent(runId)}`), 200, "own workflow progress");
      const snapshot = (response.body as { snapshot: { status: string; run: { createdBy: string } } }).snapshot;
      assert.equal(snapshot.run.createdBy, BOB.actorId);
      if (snapshot.status === "succeeded") break;
      assert.ok(attempt < 200 && ["queued", "running"].includes(snapshot.status), JSON.stringify(response.body));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.deepEqual(generatedBy.slice(2), [BOB.actorId], "A lazy-started private workflow uses its creator's account provider.");

    const bobSnapshot = (await boards.getLatestBoardSnapshot(bob.boardId))!;
    const taskCreated = status(await call("handler", BOB, "POST", `${boardPath(bob)}/agent-tasks`, {
      capability: "prototype-edit", structuredIntent: { goal: "Update this private diagram", scope: "prototype", requestedByActorId: ALICE.actorId },
      selectionProjection: { selectedElementIds: [bobDraft.placement.elementId], selectedArtifactRevisionId: bobDraft.revision.revisionId, selectedSemanticObjectIds: [], pinnedContextRevisionId: bobSnapshot.document.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
      contextRevisionId: bobSnapshot.document.contextRevisionId, baseBoardRevision: bobSnapshot.boardSequence,
      visibility: "private", idempotencyKey: "bob-private-agent",
    }), 200, "own agent task");
    const task = (taskCreated.body as { taskAttempt: { task: { task: { id: string; requestedByActorId: string } } } }).taskAttempt.task.task;
    assert.equal(task.requestedByActorId, BOB.actorId, "The authenticated actor overrides a body-supplied requester.");
    for (let attempt = 0; ; attempt += 1) {
      const response = status(await call("handler", BOB, "GET", `${boardPath(bob)}/agent-tasks/${encodeURIComponent(task.id)}`), 200, "own agent progress");
      const taskStatus = (response.body as { taskAttempt: { task: { task: { status: string } } } }).taskAttempt.task.task.status;
      if (taskStatus === "ready") break;
      assert.ok(attempt < 200 && ["queued", "running"].includes(taskStatus), JSON.stringify(response.body));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const candidates = status(await call("handler", BOB, "GET", `${boardPath(bob)}/agent-tasks/${encodeURIComponent(task.id)}/candidate-sets`), 200, "own agent candidates");
    const candidateId = (candidates.body as { candidateSets: Array<{ id: string }> }).candidateSets[0]!.id;
    status(await call("candidateHandler", BOB, "GET", `${boardPath(bob)}/candidate-sets/${encodeURIComponent(candidateId)}/preview`), 200, "own private candidate preview");
    assert.deepEqual(generatedBy.slice(2), [BOB.actorId, BOB.actorId]);

    await t.test("foreign project and board requests fail before selecting a provider", async () => {
      const before = { generations: generatedBy.length, providers: providerSelections.length, routes: routeSelections.length };
      const cases: Array<[HandlerKey, string, string, unknown?]> = [
        ["workspaceHandler", "GET", `${projectPath(bob)}/workspace`],
        ["workspaceHandler", "GET", `${projectPath(bob)}/membership`],
        ["workspaceHandler", "GET", `${projectPath(bob)}/context`],
        ["workspaceHandler", "POST", `${projectPath(bob)}/context`, {}],
        ["workspaceHandler", "POST", `${projectPath(bob)}/generations`, {}],
        ["workspaceHandler", "POST", `${projectPath(bob)}/canvas-organization`, {}],
        ["workspaceHandler", "POST", `${projectPath(bob)}/drafts/${encodeURIComponent(bobDraft.revision.revisionId)}/save`, { document: bobDraft.revision.document }],
        ["workspaceHandler", "GET", `${projectPath(bob)}/artifacts/${encodeURIComponent(bobDraft.revision.artifactId)}/revisions`],
        ["workspaceHandler", "GET", `${projectPath(bob)}/artifacts/${encodeURIComponent(bobDraft.revision.artifactId)}/revisions/${encodeURIComponent(bobDraft.revision.revisionId)}/export.svg`],
        ["workspaceHandler", "GET", `${projectPath(bob)}/presence?boardId=${encodeURIComponent(bob.boardId)}`],
        ["workspaceHandler", "POST", `${projectPath(bob)}/presence/sessions`, {}],
        ["workflowGraphHandler", "GET", `${projectPath(bob)}/workflows`],
        ["workflowGraphHandler", "POST", `${projectPath(bob)}/workflows`, {}],
        ["workflowRunHandler", "GET", `${projectPath(bob)}/workflow-models`],
        ["workflowRunHandler", "POST", `${projectPath(bob)}/workflows/${encodeURIComponent(graphId)}/runs`, {}],
        ["workflowRunHandler", "GET", `${projectPath(bob)}/workflow-runs/${encodeURIComponent(runId)}`],
        ["workflowScheduleHandler", "GET", `${projectPath(bob)}/workflow-schedules`],
        ["workflowScheduleHandler", "POST", `${projectPath(bob)}/workflows/${encodeURIComponent(graphId)}/schedules`, {}],
        ["handler", "GET", `${boardPath(bob)}/agent-tasks/${encodeURIComponent(task.id)}`],
        ["handler", "POST", `${boardPath(bob)}/agent-tasks`, {}],
        ["candidateHandler", "GET", `${boardPath(bob)}/candidate-sets/${encodeURIComponent(candidateId)}/preview`],
        ["candidateHandler", "POST", `${boardPath(bob)}/candidate-sets/${encodeURIComponent(candidateId)}/apply`, {}],
        ["presenceHandler", "GET", `${boardPath(bob)}/presence/members/foreign-member`],
      ];
      for (const [key, method, path, body] of cases) status(await call(key, ALICE, method, path, body), 404, `${key} ${method} ${path}`);
      status(await call("workspaceHandler", BOB, "GET", `${projectPath(legacy)}/workspace`), 404, "second configured owner cannot enter legacy workspace");
      status(await call("workspaceHandler", LEGACY, "GET", `${projectPath(alice)}/workspace`), 404, "legacy owner cannot enter another private workspace");
      assert.deepEqual({ generations: generatedBy.length, providers: providerSelections.length, routes: routeSelections.length }, before);
    });

    await t.test("a foreign artifact, revision, workflow, task, or candidate stays hidden inside an owned URL", async () => {
      const artifact = `${projectPath(alice)}/artifacts/${encodeURIComponent(bobDraft.revision.artifactId)}`;
      for (const suffix of ["/revisions", `/revisions/${encodeURIComponent(bobDraft.revision.revisionId)}`, `/revisions/${encodeURIComponent(bobDraft.revision.revisionId)}/export.svg`]) {
        status(await call("workspaceHandler", ALICE, "GET", `${artifact}${suffix}`), 404, `foreign artifact ${suffix}`);
      }
      status(await call("workspaceHandler", ALICE, "POST", `${projectPath(alice)}/drafts/${encodeURIComponent(bobDraft.revision.revisionId)}/save`, { document: bobDraft.revision.document }), 404, "foreign draft save");
      status(await call("workflowGraphHandler", ALICE, "GET", `${projectPath(alice)}/workflows/${encodeURIComponent(graphId)}`), 404, "foreign workflow graph");
      status(await call("workflowRunHandler", ALICE, "GET", `${projectPath(alice)}/workflow-runs/${encodeURIComponent(runId)}`), 404, "foreign workflow run");
      status(await call("handler", ALICE, "GET", `${boardPath(alice)}/agent-tasks/${encodeURIComponent(task.id)}`), 404, "foreign agent task");
      status(await call("candidateHandler", ALICE, "GET", `${boardPath(alice)}/candidate-sets/${encodeURIComponent(candidateId)}/preview`), 404, "foreign candidate preview");
      status(await call("candidateHandler", ALICE, "POST", `${boardPath(alice)}/candidate-sets/${encodeURIComponent(candidateId)}/apply`, { idempotencyKey: "cross-apply", expectedBaseBoardSequence: bobSnapshot.boardSequence }), 404, "foreign candidate apply");
      assert.equal(generatedBy.length, 4);
    });

    await t.test("restarting the runtime restores each home and its saved canvas without changing legacy data", async () => {
      assert.equal(runtime.isReady(), true, "Multi-board events must leave the worker and relay healthy.");
      const aliceBefore = await boards.getLatestBoardSnapshot(alice.boardId);
      const bobBefore = await boards.getLatestBoardSnapshot(bob.boardId);
      await runtime.stop();
      runtime = createRuntime();
      await runtime.start();
      assert.equal(runtime.isReady(), true);
      assert.deepEqual(await home(ALICE), alice);
      assert.deepEqual(await home(BOB), bob);
      assert.deepEqual(await home(LEGACY), legacy);
      assert.deepEqual(await boards.getLatestBoardSnapshot(alice.boardId), aliceBefore);
      assert.deepEqual(await boards.getLatestBoardSnapshot(bob.boardId), bobBefore);
      assert.deepEqual(await boards.getLatestBoardSnapshot(legacy.boardId), legacyBefore);
      const restored = status(await call("workspaceHandler", ALICE, "GET", `${ownArtifact}/revisions/${encodeURIComponent(savedRevision)}`), 200, "restored saved revision");
      assert.deepEqual((restored.body as { revision: { document: DiagramPrototypeDocument } }).revision.document.nodes, edited.nodes);
      status(await call("workspaceHandler", BOB, "GET", `${projectPath(alice)}/workspace`), 404, "cross-user denial after restart");
      const graphRead = status(await call("workflowGraphHandler", BOB, "GET", `${projectPath(bob)}/workflows/${encodeURIComponent(graphId)}`), 200, "restored own workflow");
      assert.equal((graphRead.body as { graph: { projectId: string } }).graph.projectId, bob.projectId);
    });

    await t.test("each private project supports independent registered canvases without cross-user board access", async () => {
      const secondary = async (identity: ProductRequestIdentity, primary: Home) => {
        const boardId = randomUUID();
        status(await call("workspaceHandler", identity, "POST", `${projectPath(primary)}/canvases`, {
          canvasId: boardId, title: `${identity.displayName}'s second canvas`, intent: "An independent canvas",
        }), 201, "create personal secondary canvas");
        return { projectId: primary.projectId, boardId };
      };
      const [aliceSecond, bobSecond] = await Promise.all([secondary(ALICE, alice), secondary(BOB, bob)]);
      const aliceHomeBefore = await boards.getLatestBoardSnapshot(alice.boardId);
      const bobHomeBefore = await boards.getLatestBoardSnapshot(bob.boardId);
      const start = generatedBy.length;
      const [secondDraftA, secondDraftB] = await Promise.all([generate(ALICE, aliceSecond), generate(BOB, bobSecond)]);
      assert.deepEqual(generatedBy.slice(start).sort(), [ALICE.actorId, BOB.actorId].sort());
      assert.notEqual(secondDraftA.revision.artifactId, aliceDraft.revision.artifactId);
      assert.notEqual(secondDraftB.revision.artifactId, bobDraft.revision.artifactId);
      assert.deepEqual(await boards.getLatestBoardSnapshot(alice.boardId), aliceHomeBefore);
      assert.deepEqual(await boards.getLatestBoardSnapshot(bob.boardId), bobHomeBefore);
      for (const [identity, primary, second] of [[ALICE, alice, aliceSecond], [BOB, bob, bobSecond]] as const) {
        const listed = status(await call("workspaceHandler", identity, "GET", `${projectPath(primary)}/canvases`), 200, "own personal canvas catalog");
        const canvasIds = (listed.body as { canvases: Array<{ canvasId: string }> }).canvases.map((canvas) => canvas.canvasId).sort();
        assert.deepEqual(canvasIds, [primary.boardId, second.boardId].sort());
        status(await call("presenceHandler", identity, "GET", `${boardPath(second)}/presence/jobs`), 200, "registered secondary board dispatch");
      }
      const beforeForeign = { providers: providerSelections.length, generations: generatedBy.length };
      status(await call("workspaceHandler", ALICE, "GET", `${projectPath(bob)}/canvases`), 404, "foreign canvas catalog");
      status(await call("workspaceHandler", ALICE, "POST", `${projectPath(bob)}/canvases`, { canvasId: randomUUID(), title: "Forbidden", intent: "" }), 404, "foreign canvas creation");
      status(await call("workspaceHandler", ALICE, "GET", `${projectPath(alice)}/workspace?boardId=${bobSecond.boardId}`), 404, "foreign registered board in own project query");
      status(await call("workspaceHandler", ALICE, "POST", `${projectPath(alice)}/generations?boardId=${bobSecond.boardId}`, {}), 404, "foreign registered board generation");
      status(await call("presenceHandler", ALICE, "GET", `${boardPath(bobSecond)}/presence/jobs`), 404, "foreign registered board route");
      status(await call("handler", ALICE, "POST", `${boardPath(bobSecond)}/agent-tasks`, {}), 404, "foreign secondary board agent creation");
      status(await call("candidateHandler", ALICE, "GET", `${boardPath(bobSecond)}/candidate-sets/${encodeURIComponent(candidateId)}/preview`), 404, "foreign secondary board candidate access");
      assert.deepEqual({ providers: providerSelections.length, generations: generatedBy.length }, beforeForeign);

      const secondGraph = status(await call("workflowGraphHandler", ALICE, "POST", `${projectPath(alice)}/workflows?boardId=${aliceSecond.boardId}`, {
        idempotencyKey: "secondary-generation-workflow",
        blocks: [
          { blockId: "brief", kind: "input", label: "Private brief", position: { x: 0, y: 0 }, config: { text: "A second canvas diagram" } },
          { blockId: "diagram", kind: "diagram", label: "Diagram", position: { x: 500, y: 0 }, config: { intent: "Show a browser and API" } },
        ],
        edges: [{ edgeId: "instructions", sourceBlockId: "brief", sourcePortId: "value", targetBlockId: "diagram", targetPortId: "instructions" }],
      }), 201, "secondary-board workflow create");
      const secondGraphId = (secondGraph.body as { graph: { graphId: string } }).graph.graphId;
      const started = status(await call("workflowRunHandler", ALICE, "POST", `${projectPath(alice)}/workflows/${encodeURIComponent(secondGraphId)}/runs?boardId=${aliceSecond.boardId}`, { idempotencyKey: "secondary-run" }), 202, "secondary-board workflow queue");
      const secondRunId = (started.body as { snapshot: { run: { runId: string } } }).snapshot.run.runId;
      for (let attempt = 0; ; attempt += 1) {
        const response = status(await call("workflowRunHandler", ALICE, "GET", `${projectPath(alice)}/workflow-runs/${encodeURIComponent(secondRunId)}?boardId=${aliceSecond.boardId}`), 200, "secondary-board workflow progress");
        const snapshot = (response.body as { snapshot: { status: string } }).snapshot;
        if (snapshot.status === "succeeded") break;
        assert.ok(attempt < 200 && ["queued", "running"].includes(snapshot.status), JSON.stringify(response.body));
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.equal(generatedBy.at(-1), ALICE.actorId);
      assert.deepEqual(await boards.getLatestBoardSnapshot(alice.boardId), aliceHomeBefore, "A secondary-board workflow must never write to the user's home board.");
      assert.equal(Object.keys((await boards.getLatestBoardSnapshot(aliceSecond.boardId))!.document.elements).length, 2);
      assert.equal(Object.keys((await boards.getLatestBoardSnapshot(bobSecond.boardId))!.document.elements).length, 1);
      status(await call("workflowGraphHandler", ALICE, "GET", `${projectPath(alice)}/workflows/${encodeURIComponent(secondGraphId)}`), 404, "secondary workflow stays scoped to its canvas");

      await runtime.stop();
      runtime = createRuntime();
      await runtime.start();
      assert.deepEqual(await home(ALICE), alice);
      assert.deepEqual(await home(BOB), bob);
      for (const [identity, second] of [[ALICE, aliceSecond], [BOB, bobSecond]] as const) {
        const reopened = status(await call("workspaceHandler", identity, "GET", `${projectPath(second)}/workspace?boardId=${second.boardId}`), 200, "secondary canvas survives restart");
        assert.equal((reopened.body as { boardId: string }).boardId, second.boardId);
        status(await call("presenceHandler", identity, "GET", `${boardPath(second)}/presence/jobs`), 200, "secondary board scope restored after restart");
      }
      status(await call("workspaceHandler", BOB, "GET", `${projectPath(bob)}/workspace?boardId=${aliceSecond.boardId}`), 404, "cross-user secondary board denied after restart");
      assert.equal(runtime.isReady(), true);
    });
  } catch (error) {
    failure = error;
  }
  try { await runtime.stop(); } catch (error) { failure ??= error; }
  try {
    // pg-pool can finish ending before its physical connections close, including
    // pools from earlier runtime instances. Keep PostgreSQL alive until they do.
    const deadline = Date.now() + 10_000;
    for (;;) {
      const connections = await pool.query(
        "SELECT pid, state FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()",
      );
      if (connections.rowCount === 0) break;
      assert.ok(Date.now() < deadline, `Runtime database connections did not close: ${JSON.stringify(connections.rows)}`);
      await yieldImmediate();
    }
  } catch (error) { failure ??= error; }
  let closeTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await pool.end();
        await Promise.all(clientClosures);
      })(),
      new Promise<never>((_resolve, reject) => {
        closeTimeout = setTimeout(() => reject(new Error("Observation database connections did not close")), 10_000);
      }),
    ]);
  } catch (error) { failure ??= error; }
  finally { clearTimeout(closeTimeout); }
  try { await container.stop(); } catch (error) { failure ??= error; }
  if (failure !== undefined) throw failure;
});
