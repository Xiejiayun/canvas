import assert from "node:assert/strict";
import { test } from "node:test";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";

import {
  createPostgresRuntimeComposition,
  ProductRuntime,
  type PostgresRuntimeHttpFactory,
  type PostgresRuntimePool,
  type ProductRuntimeConfig,
} from "../src/index.js";

const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";

type LifecycleHandler = (raw: unknown) => Promise<ApiHandlerResponse>;
interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
}

function objectBody(response: ApiHandlerResponse): Record<string, unknown> {
  if (typeof response.body !== "object" || response.body === null || Array.isArray(response.body)) {
    throw new Error("expected object response body");
  }
  return response.body as Record<string, unknown>;
}

function taskAttemptBody(response: ApiHandlerResponse) {
  assert.equal(response.statusCode, 200);
  const body = objectBody(response);
  assert.ok("taskAttempt" in body);
  return body["taskAttempt"] as {
    task: { task: { id: string; status: string }; version: number };
    attempt: { attempt: { id: string } };
  };
}

async function waitForReadyTask(handler: LifecycleHandler, taskId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${taskId}`,
    });
    const taskAttempt = taskAttemptBody(response);
    if (taskAttempt.task.task.status === "ready") return taskAttempt;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`task ${taskId} did not become ready`);
}

test("real PostgreSQL runtime completes the deterministic local lifecycle", { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  let runtime: ProductRuntime<PostgresRuntimePool> | undefined;
  let verificationPool: Pool | undefined;
  try {
    const config: ProductRuntimeConfig = {
      nodeEnv: "test",
      host: "127.0.0.1",
      port: 3000,
      databaseUrl: container.getConnectionUri(),
      databasePoolSize: 4,
      tenantId: "tenant-demo",
      projectId: "project-demo",
      boardId: "board-demo",
      callerActorId: "human-demo",
      agentActorId: "agent-demo",
      providerId: "deterministic-fake-provider",
      modelOrAgentId: "deterministic-fake-v1",
      capabilityContractVersion: "v1",
      workerOwner: "runtime-smoke",
      workerLeaseMs: 5_000,
      workerHeartbeatMs: 500,
      workerIdleBackoffMs: 10,
      relayPollMs: 10,
      devAuthEnabled: true,
      providerMode: "fake",
      aerialBaseUrl: "http://127.0.0.1:18181/v1",
      aerialTimeoutMs: 180_000,
    };
    let handler: LifecycleHandler | undefined;
    let candidateHandler: LifecycleHandler | undefined;
    let workspaceHandler: LifecycleHandler | undefined;
    let readiness: (() => boolean) | undefined;
    let listening = false;
    const httpFactory: PostgresRuntimeHttpFactory = {
      async build(input) {
        workspaceHandler = input.workspaceHandler;
        handler = input.handler;
        candidateHandler = input.candidateHandler;
        readiness = input.isReady;
        return {
          async listen() {
            assert.equal(input.isReady(), false);
            listening = true;
          },
          async close() {
            listening = false;
          },
        };
      },
    };
    const composition = createPostgresRuntimeComposition(config, httpFactory);
    runtime = new ProductRuntime(composition);
    await runtime.start();
    assert.equal(listening, true);
    assert.equal(readiness?.(), true);
    assert.ok(handler);
    assert.ok(candidateHandler);
    assert.ok(workspaceHandler);

    const workspace = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(workspace.statusCode, 200);
    assert.deepEqual((workspace.body as { prototypes: unknown[] }).prototypes, []);

    const createRequest = {
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: { goal: "align" },
        selectionProjection: {
          selectedElementIds: [],
          pinnedContextRevisionId: "context-1",
          allowedOperationTypes: ["createElement"],
        },
        contextRevisionId: "context-1",
        baseBoardRevision: 0,
        visibility: "private",
        idempotencyKey: "runtime-smoke-create",
      },
    };
    const created = taskAttemptBody(await handler(createRequest));
    const replayed = taskAttemptBody(await handler(createRequest));
    assert.equal(replayed.task.task.id, created.task.task.id);
    assert.equal(replayed.attempt.attempt.id, created.attempt.attempt.id);
    const secondCreateRequest = structuredClone(createRequest);
    secondCreateRequest.body.idempotencyKey = "runtime-smoke-create-second";
    const secondCreated = taskAttemptBody(await handler(secondCreateRequest));

    const ready = await waitForReadyTask(handler, created.task.task.id);
    await waitForReadyTask(handler, secondCreated.task.task.id);
    const events = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/events?afterSequence=0`,
    });
    assert.equal(events.statusCode, 200);
    const eventsBody = objectBody(events);
    assert.ok(Array.isArray(eventsBody["events"]));
    const eventRecords = eventsBody["events"] as Array<{ eventType: string; sequence: number }>;
    assert.deepEqual(eventRecords.map((event) => event.eventType), [
      "agent.task.queued.v1",
      "agent.attempt.running.v1",
      "agent.attempt.completed.v1",
    ]);
    assert.deepEqual(
      eventRecords.map((event) => event.sequence),
      [...eventRecords].map((event) => event.sequence).sort((left, right) => left - right),
    );

    const candidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/candidate-sets`,
    });
    assert.equal(candidateSets.statusCode, 200);
    const candidateSetsBody = objectBody(candidateSets);
    assert.ok(Array.isArray(candidateSetsBody["candidateSets"]));
    assert.equal(candidateSetsBody["candidateSets"].length, 1);
    const candidateSet = (candidateSetsBody["candidateSets"] as Array<{ id: string; state: string }>)[0];
    assert.ok(candidateSet);
    const secondCandidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${secondCreated.task.task.id}/candidate-sets`,
    });
    const secondCandidateSet = (
      objectBody(secondCandidateSets)["candidateSets"] as Array<{ id: string; state: string }>
    )[0];
    assert.ok(secondCandidateSet);

    const preview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${candidateSet.id}/preview`,
    });
    assert.equal(preview.statusCode, 200);
    const previewBody = objectBody(preview) as {
      preview: { verdict: string; currentBoardSequence: number };
      revisions: Array<{ proposedOperations: unknown[] }>;
    };
    assert.equal(previewBody.preview.verdict, "clean");
    assert.equal(previewBody.preview.currentBoardSequence, 0);
    assert.equal(previewBody.revisions[0]?.proposedOperations.length, 1);

    const applyRequest = {
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${candidateSet.id}/apply`,
      body: { idempotencyKey: "runtime-smoke-apply", expectedBaseBoardSequence: 0 },
    };
    const applied = await candidateHandler(applyRequest);
    const replayedApply = await candidateHandler(applyRequest);
    assert.equal(applied.statusCode, 200);
    assert.deepEqual(replayedApply, applied);
    const appliedBody = objectBody(applied) as { result: { transactionId: string } };
    assert.ok(appliedBody.result.transactionId.length > 0);

    const refreshedCandidates = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/candidate-sets`,
    });
    assert.equal(
      (objectBody(refreshedCandidates)["candidateSets"] as Array<{ state: string }>)[0]?.state,
      "applied",
    );

    const stalePreview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${secondCandidateSet.id}/preview`,
    });
    assert.equal(stalePreview.statusCode, 200);
    assert.equal((objectBody(stalePreview)["preview"] as { verdict: string }).verdict, "stale");
    const conflictedApply = await candidateHandler({
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${secondCandidateSet.id}/apply`,
      body: { idempotencyKey: "runtime-smoke-apply-second", expectedBaseBoardSequence: 0 },
    });
    assert.equal(conflictedApply.statusCode, 409);
    const secondCandidatesAfterConflict = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${secondCreated.task.task.id}/candidate-sets`,
    });
    assert.equal(
      (objectBody(secondCandidatesAfterConflict)["candidateSets"] as Array<{ state: string }>)[0]?.state,
      "ready",
    );

    for (const action of ["retry", "cancel"] as const) {
      const conflict: ApiHandlerResponse = await handler({
        method: "POST",
        path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/${action}`,
        body: { expectedVersion: ready.task.version - 1 },
      });
      assert.equal(conflict.statusCode, 409, action);
    }

    verificationPool = new Pool({ connectionString: config.databaseUrl });
    const artifacts = await verificationPool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM schema_migrations WHERE version = 6) AS migration_v6,
        (SELECT COUNT(*)::int FROM agent_task WHERE task_id = $1) AS tasks,
        (SELECT COUNT(*)::int FROM agent_attempt WHERE task_id = $1) AS attempts,
        (SELECT COUNT(*)::int FROM candidate_set WHERE task_id = $1) AS candidate_sets,
        (SELECT COUNT(*)::int FROM outbox_event WHERE correlation_id = $1) AS events,
        (SELECT COUNT(*)::int FROM board_snapshot WHERE snapshot_id = 'snapshot:board-demo:0' AND board_sequence = 0) AS board_zero,
        (SELECT jsonb_array_length(payload->'proposedOperations') FROM candidate_revision WHERE candidate_set_id IN (SELECT candidate_set_id FROM candidate_set WHERE task_id = $1) LIMIT 1) AS proposed_operations,
        (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence,
        (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS board_transactions,
        (SELECT COUNT(*)::int FROM candidate_apply_idempotency WHERE candidate_set_id IN (SELECT candidate_set_id FROM candidate_set WHERE task_id = $1)) AS apply_records`,
      [created.task.task.id],
    );
    assert.deepEqual(artifacts.rows[0], {
      migration_v6: 1,
      tasks: 1,
      attempts: 1,
      candidate_sets: 1,
      events: 3,
      board_zero: 1,
      proposed_operations: 1,
      board_sequence: 1,
      board_transactions: 1,
      apply_records: 1,
    });

    let shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    assert.equal(listening, false);
    assert.equal(readiness?.(), false);

    runtime = new ProductRuntime(createPostgresRuntimeComposition(config, httpFactory));
    await runtime.start();
    assert.equal(listening, true);
    assert.equal(readiness?.(), true);
    assert.ok(handler);
    assert.ok(candidateHandler);

    const restartCreateRequest = structuredClone(createRequest);
    restartCreateRequest.body.baseBoardRevision = 1;
    restartCreateRequest.body.idempotencyKey = "runtime-smoke-create-after-restart";
    const restartCreated = taskAttemptBody(await handler(restartCreateRequest));
    await waitForReadyTask(handler, restartCreated.task.task.id);
    const restartCandidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${restartCreated.task.task.id}/candidate-sets`,
    });
    const restartCandidateSet = (
      objectBody(restartCandidateSets)["candidateSets"] as Array<{ id: string }>
    )[0];
    assert.ok(restartCandidateSet);
    const restartApply = await candidateHandler({
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${restartCandidateSet.id}/apply`,
      body: {
        idempotencyKey: "runtime-smoke-apply-after-restart",
        expectedBaseBoardSequence: 1,
      },
    });
    assert.equal(restartApply.statusCode, 200);
    const restartTransactionId = (
      objectBody(restartApply) as { result: { transactionId: string } }
    ).result.transactionId;
    const publishDeadline = Date.now() + 5_000;
    while (Date.now() < publishDeadline) {
      const published = await verificationPool.query(
        `SELECT published_at FROM outbox_event
         WHERE payload->'transaction'->>'transactionId' = $1`,
        [restartTransactionId],
      );
      if (published.rows[0]?.published_at !== null && published.rows[0]?.published_at !== undefined) {
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    const restartState = await verificationPool.query(
      `SELECT
        (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence,
        (SELECT published_at IS NOT NULL FROM outbox_event
         WHERE payload->'transaction'->>'transactionId' = $1) AS published`,
      [restartTransactionId],
    );
    assert.deepEqual(restartState.rows[0], { board_sequence: 2, published: true });
    assert.equal(readiness?.(), true);

    assert.ok(workspaceHandler);
    const generationRequest = {
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-mobile-generation",
        intent: "A mobile operations workspace",
        kind: "mobile",
        scope: "project",
        anchor: { x: 180, y: 120 },
      },
    };
    const generated = await workspaceHandler(generationRequest);
    assert.equal(generated.statusCode, 201);
    const generatedBody = objectBody(generated) as {
      boardId: string;
      boardRevision: number;
      contextRevisionId: string;
      drafts: Array<{
        draftId: string;
        artifact: { artifactId: string };
        placement: {
          elementId: string;
          transform: { x: number; y: number; scaleX: number; scaleY: number; rotation: number };
        };
        revision: {
          status: string;
          document: {
            kind: "ui";
            pageOrder: string[];
            pages: Record<string, { nodes: Record<string, { type: string; text?: string }> }>;
          };
        };
      }>;
    };
    const generatedDraft = generatedBody.drafts[0];
    assert.ok(generatedDraft);
    assert.equal(generatedDraft.revision.status, "draft");
    assert.equal(generatedBody.boardId, "board-demo");
    assert.deepEqual(await workspaceHandler(generationRequest), generated);

    const selectedElementId = generatedDraft.placement.elementId;
    const boardBeforeSelectionTask = await verificationPool.query(
      `SELECT document FROM board_snapshot
       WHERE board_id = 'board-demo'
       ORDER BY board_sequence DESC
       LIMIT 1`,
    );
    const documentBeforeSelectionTask = structuredClone(boardBeforeSelectionTask.rows[0]?.document) as {
      elements: Record<string, { transform: { x: number; y: number; scaleX: number; scaleY: number; rotation: number } }>;
    };
    const selectedBefore = documentBeforeSelectionTask.elements[selectedElementId];
    assert.ok(selectedBefore);
    const selectionTaskRequest = {
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: {
          goal: "Move only the selected Prototype",
          scope: "prototype",
          artifactRevisionId: generatedDraft.draftId,
        },
        selectionProjection: {
          selectedElementIds: [selectedElementId],
          pinnedContextRevisionId: generatedBody.contextRevisionId,
          allowedOperationTypes: ["transformElements"],
        },
        contextRevisionId: generatedBody.contextRevisionId,
        baseBoardRevision: generatedBody.boardRevision,
        visibility: "private",
        idempotencyKey: "runtime-selection-task",
      },
    };
    const selectionTask = taskAttemptBody(await handler(selectionTaskRequest));
    await waitForReadyTask(handler, selectionTask.task.task.id);
    const selectionCandidates = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${selectionTask.task.task.id}/candidate-sets`,
    });
    const selectionCandidate = (
      objectBody(selectionCandidates)["candidateSets"] as Array<{ id: string; baseBoardSequence: number }>
    )[0];
    assert.ok(selectionCandidate);
    assert.equal(selectionCandidate.baseBoardSequence, generatedBody.boardRevision);
    const selectionPreview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${selectionCandidate.id}/preview`,
    });
    assert.equal(selectionPreview.statusCode, 200);
    const selectionPreviewBody = objectBody(selectionPreview) as {
      preview: { verdict: string };
      revisions: Array<{
        proposedOperations: Array<{
          type: string;
          transforms: Array<{ elementId: string; transform: typeof selectedBefore.transform }>;
        }>;
      }>;
    };
    assert.equal(selectionPreviewBody.preview.verdict, "clean");
    assert.deepEqual(selectionPreviewBody.revisions[0]?.proposedOperations.map((operation) => operation.type), [
      "transformElements",
    ]);
    assert.deepEqual(
      selectionPreviewBody.revisions[0]?.proposedOperations[0]?.transforms.map((transform) => transform.elementId),
      [selectedElementId],
    );
    const selectedTransform = selectionPreviewBody.revisions[0]?.proposedOperations[0]?.transforms[0]?.transform;
    assert.deepEqual(selectedTransform, {
      ...selectedBefore.transform,
      x: selectedBefore.transform.x + 32,
      y: selectedBefore.transform.y + 24,
    });
    const selectionApply = await candidateHandler({
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${selectionCandidate.id}/apply`,
      body: {
        idempotencyKey: "runtime-selection-apply",
        expectedBaseBoardSequence: generatedBody.boardRevision,
      },
    });
    assert.equal(selectionApply.statusCode, 200);

    const boardAfterSelectionApply = await verificationPool.query(
      `SELECT board_sequence::int, document FROM board_snapshot
       WHERE board_id = 'board-demo'
       ORDER BY board_sequence DESC
       LIMIT 1`,
    );
    const documentAfterSelectionApply = boardAfterSelectionApply.rows[0]?.document as typeof documentBeforeSelectionTask;
    assert.equal(boardAfterSelectionApply.rows[0]?.board_sequence, generatedBody.boardRevision + 1);
    assert.deepEqual(documentAfterSelectionApply.elements[selectedElementId]?.transform, selectedTransform);
    for (const [elementId, element] of Object.entries(documentBeforeSelectionTask.elements)) {
      if (elementId !== selectedElementId) assert.deepEqual(documentAfterSelectionApply.elements[elementId], element);
    }
    const workspaceAfterSelectionApply = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(workspaceAfterSelectionApply.statusCode, 200);
    const selectedPlacement = (objectBody(workspaceAfterSelectionApply)["prototypes"] as Array<{
      elementId: string;
      transform: typeof selectedBefore.transform;
    }>).find((prototype) => prototype.elementId === selectedElementId);
    assert.deepEqual(selectedPlacement?.transform, selectedTransform);

    const editedDocument = structuredClone(generatedDraft.revision.document);
    const firstPageId = editedDocument.pageOrder[0];
    assert.ok(firstPageId);
    const editedHeading = Object.values(editedDocument.pages[firstPageId]!.nodes)
      .find((node) => node.type === "text");
    assert.ok(editedHeading);
    editedHeading.text = "Edited and durably kept heading";
    const kept = await workspaceHandler({
      method: "POST",
      path: `/api/projects/project-demo/drafts/${encodeURIComponent(generatedDraft.draftId)}/keep`,
      body: { document: editedDocument },
    });
    assert.equal(kept.statusCode, 200);
    assert.equal((objectBody(kept)["draft"] as { status: string }).status, "kept");

    const prototypeState = await verificationPool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM schema_migrations WHERE version = 7) AS migration_v7,
        (SELECT COUNT(*)::int FROM prototype_artifact WHERE project_id = 'project-demo' AND deleted_at IS NULL) AS artifacts,
        (SELECT COUNT(*)::int FROM prototype_artifact_revision WHERE status = 'kept') AS kept_revisions,
        (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence`,
    );
    assert.deepEqual(prototypeState.rows[0], {
      migration_v7: 1,
      artifacts: 1,
      kept_revisions: 1,
      board_sequence: 5,
    });

    shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    runtime = new ProductRuntime(createPostgresRuntimeComposition(config, httpFactory));
    await runtime.start();
    assert.equal(readiness?.(), true);
    assert.ok(workspaceHandler);
    const recoveredWorkspace = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(recoveredWorkspace.statusCode, 200);
    const recoveredPrototypes = (objectBody(recoveredWorkspace)["prototypes"] as Array<{
      artifactId: string;
      revision: {
        status: string;
        document: {
          kind: string;
          pageOrder: string[];
          pages: Record<string, { nodes: Record<string, { type: string; text?: string }> }>;
        };
      };
    }>);
    assert.equal(recoveredPrototypes.length, 1);
    assert.equal(recoveredPrototypes[0]?.artifactId, generatedDraft.artifact.artifactId);
    assert.equal(recoveredPrototypes[0]?.revision.status, "kept");
    assert.equal(recoveredPrototypes[0]?.revision.document.kind, "ui");
    assert.equal(recoveredPrototypes[0]?.revision.document.pageOrder.length, 3);
    const recoveredFirstPageId = recoveredPrototypes[0]?.revision.document.pageOrder[0];
    assert.ok(recoveredFirstPageId);
    assert.ok(
      Object.values(recoveredPrototypes[0]!.revision.document.pages[recoveredFirstPageId]!.nodes)
        .some((node) => node.type === "text" && node.text === "Edited and durably kept heading"),
    );
    const versionHistory = await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/artifacts/${encodeURIComponent(generatedDraft.artifact.artifactId)}/revisions`,
    });
    assert.equal(versionHistory.statusCode, 200);
    const versions = objectBody(versionHistory)["revisions"] as Array<{
      revisionNumber: number;
      parentRevisionId?: string;
      status: string;
    }>;
    assert.deepEqual(versions.map((version) => version.revisionNumber), [1, 2]);
    assert.equal(versions[0]?.status, "draft");
    assert.equal(versions[1]?.status, "kept");
    assert.ok(versions[1]?.parentRevisionId);

    const diagramGeneration = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-sequence-generation",
        intent: "Sequence diagram for checkout",
        kind: "sequence",
        scope: "project",
        anchor: { x: 760, y: 160 },
      },
    });
    assert.equal(diagramGeneration.statusCode, 201);
    const diagramDraft = (objectBody(diagramGeneration)["drafts"] as Array<{
      artifact: { artifactId: string };
      revision: { revisionId: string; document: { kind: string } };
    }>)[0];
    assert.ok(diagramDraft);
    assert.equal(diagramDraft.revision.document.kind, "diagram");
    const exportBase = `/api/projects/project-demo/artifacts/${encodeURIComponent(diagramDraft.artifact.artifactId)}/revisions/${encodeURIComponent(diagramDraft.revision.revisionId)}`;
    const svgExport = await workspaceHandler({ method: "GET", path: `${exportBase}/export.svg` });
    assert.equal(svgExport.statusCode, 200);
    assert.match(objectBody(svgExport)["content"] as string, /^<svg /);
    const pngExport = await workspaceHandler({ method: "GET", path: `${exportBase}/export.png` });
    assert.equal(pngExport.statusCode, 200);
    assert.match(objectBody(pngExport)["dataUrl"] as string, /^data:image\/png;base64,iVBOR/);

    shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    assert.equal(listening, false);
    assert.equal(readiness?.(), false);
  } finally {
    await runtime?.stop();
    await verificationPool?.end();
    await container.stop();
  }
});
