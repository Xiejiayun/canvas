import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";
import { deterministicPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { generateDemoPrototype } from "@societas/prototype-artifacts";

import {
  createPostgresRuntimeComposition,
  hashProjectApiTokenSecret,
  ProductRuntime,
  verifyProjectWebhookSignature,
  type PostgresRuntimeHttpFactory,
  type PostgresRuntimePool,
  type ProductRuntimeConfig,
  type GoogleAuthStore,
  type ProjectApiTokenAuthenticationPort,
  type ProductRequestIdentity,
} from "../src/index.js";

const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";

type LifecycleHandler = (raw: unknown, identity?: ProductRequestIdentity) => Promise<ApiHandlerResponse>;
interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
}

interface WorkflowRunSnapshotView {
  run: {
    runId: string;
    graphVersion: number;
    createdAt: string;
    branch?: {
      branchId: string;
      baseRunId: string;
      rootBlockId: string;
      rerunMode: string;
      modelRoute?: { providerId: string; modelId: string; displayName: string };
    };
  };
  status: string;
  highWaterSequence: number;
  blocks: Array<{
    blockId: string;
    status: string;
    attempts: Array<{
      status: string;
      outputs?: Array<{ portId: string; context: { kind: string; value: unknown } }>;
    }>;
  }>;
}

interface AgentOrchestrationRunView {
  projectId: string;
  boardId: string;
  taskId: string;
  observationVersion: number;
  run: {
    runId: string;
    phaseDag: Array<{ nodeId: string; role: string }>;
  };
  observation: {
    status: string;
    nodeObservations: Array<{
      nodeId: string;
      status: string;
      attemptIds: string[];
      attemptRoutes: Array<{
        policyId: string;
        selectedModelId: string;
        selectedProviderId: string;
        fallbackModelIds: string[];
      }>;
      outputRefs: string[];
    }>;
    intermediateArtifacts: Array<{
      artifactRef: string;
      nodeId: string;
      attemptId: string;
      contentHash: string;
    }>;
    findings: Array<{
      findingId: string;
      reviewerNodeId: string;
      subjectNodeId: string;
      severity: string;
      status: string;
      repairAttempt: number;
    }>;
  };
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
    task: { task: { id: string; status: string; requestedByActorId?: string }; version: number };
    attempt: { attempt: { id: string; status: string; providerId: string; modelOrAgentId: string } };
  };
}

async function waitForReadyTask(handler: LifecycleHandler, taskId: string) {
  const deadline = Date.now() + 15_000;
  let lastState: unknown;
  while (Date.now() < deadline) {
    const response = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${taskId}`,
    });
    const taskAttempt = taskAttemptBody(response);
    lastState = {
      taskStatus: taskAttempt.task.task.status,
      requestedByActorId: taskAttempt.task.task.requestedByActorId,
      attemptStatus: taskAttempt.attempt.attempt.status,
      providerId: taskAttempt.attempt.attempt.providerId,
      modelOrAgentId: taskAttempt.attempt.attempt.modelOrAgentId,
    };
    if (taskAttempt.task.task.status === "ready") return taskAttempt;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`task ${taskId} did not become ready; last state: ${JSON.stringify(lastState)}`);
}

async function waitForFailedTask(handler: LifecycleHandler, taskId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const taskAttempt = taskAttemptBody(await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${taskId}`,
    }));
    if (taskAttempt.task.task.status === "failed") return taskAttempt;
    if (taskAttempt.task.task.status === "ready") throw new Error(`task ${taskId} unexpectedly became ready`);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`task ${taskId} did not fail`);
}

function workflowRunSnapshot(response: ApiHandlerResponse): WorkflowRunSnapshotView {
  const snapshot = objectBody(response)["snapshot"];
  assert.ok(typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot));
  return snapshot as WorkflowRunSnapshotView;
}

async function waitForSucceededWorkflowRun(handler: LifecycleHandler, runId: string) {
  const path = `/api/projects/project-demo/workflow-runs/${encodeURIComponent(runId)}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await handler({ method: "GET", path });
    assert.equal(response.statusCode, 200);
    const snapshot = workflowRunSnapshot(response);
    if (snapshot.status === "succeeded") return snapshot;
    if (snapshot.status === "failed" || snapshot.status === "cancelled") {
      throw new Error(`workflow run ${runId} finished as ${snapshot.status}: ${JSON.stringify(snapshot.blocks)}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`workflow run ${runId} did not succeed`);
}

test("real PostgreSQL runtime completes the deterministic local lifecycle", { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const webhookSecretDirectory = await mkdtemp(join(tmpdir(), "canvas-webhook-runtime-"));
  const webhookSigningKeyFile = join(webhookSecretDirectory, "signing-key");
  await writeFile(webhookSigningKeyFile, Buffer.alloc(32, 11).toString("base64url"), "utf8");
  const receivedWebhooks: Array<{ body: Buffer; headers: IncomingHttpHeaders }> = [];
  const webhookReceiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      receivedWebhooks.push({ body: Buffer.concat(chunks), headers: request.headers });
      response.writeHead(204);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    webhookReceiver.once("error", reject);
    webhookReceiver.listen(0, "127.0.0.1", () => resolve());
  });
  const webhookReceiverPort = (webhookReceiver.address() as AddressInfo).port;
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
      enabledModelIds: ["deterministic-fake-v1", "deterministic-fake-v2"],
      capabilityContractVersion: "v1",
      workerOwner: "runtime-smoke",
      workerLeaseMs: 5_000,
      workerHeartbeatMs: 500,
      workerIdleBackoffMs: 10,
      workflowSchedulePollMs: 50,
      relayPollMs: 10,
      webhookPollMs: 1_000,
      webhookTimeoutMs: 10_000,
      webhookSigningKeyFile,
      devAuthEnabled: true,
      googleAuthEnabled: false,
      authAllowedEmails: [],
      authAllowedDomains: [],
      workspaceOwnerEmails: ["owner@example.com"],
      authSessionTtlMs: 7 * 24 * 60 * 60 * 1_000,
      authCookieSecure: false,
      providerMode: "fake",
      aerialBaseUrl: "http://127.0.0.1:18181/v1",
      aerialTimeoutMs: 180_000,
      browserRunnerTimeoutMs: 300_000,
      imageGenerationEnabled: true,
      imageModelId: "deterministic-image-v1",
    };
    let handler: LifecycleHandler | undefined;
    let candidateHandler: LifecycleHandler | undefined;
    let workspaceHandler: LifecycleHandler | undefined;
    let workflowGraphHandler: LifecycleHandler | undefined;
    let workflowRunHandler: LifecycleHandler | undefined;
    let workflowScheduleHandler: LifecycleHandler | undefined;
    let presenceHandler: LifecycleHandler | undefined;
    let authStore: GoogleAuthStore | undefined;
    let apiTokenStore: ProjectApiTokenAuthenticationPort | undefined;
    let readiness: (() => boolean) | undefined;
    let listening = false;
    const httpFactory: PostgresRuntimeHttpFactory = {
      async build(input) {
        workspaceHandler = input.workspaceHandler;
        workflowGraphHandler = input.workflowGraphHandler;
        workflowRunHandler = input.workflowRunHandler;
        workflowScheduleHandler = input.workflowScheduleHandler;
        authStore = input.authStore;
        handler = input.handler;
        candidateHandler = input.candidateHandler;
        presenceHandler = input.presenceHandler;
        readiness = input.isReady;
        apiTokenStore = input.apiTokenStore;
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
    const webPageHtml = "<title>Runtime Web guide</title><main>Safe URL provenance survives restart.</main>";
    let accountModelConnected = true;
    let accountRouteLookups = 0;
    let accountProviderLookups = 0;
    // Keep a node-UI fixture for the page/node semantic-edit regressions below.
    // New default Web/Mobile generation is native HTML and has its own acceptance.
    const legacyAccountProvider = {
      id: deterministicPrototypeGenerationProvider.id,
      async generate(input: Parameters<typeof deterministicPrototypeGenerationProvider.generate>[0]) {
        return { document: generateDemoPrototype(input), providerId: deterministicPrototypeGenerationProvider.id };
      },
    };
    const runtimeOptions = {
      // This lifecycle fixture explicitly supplies the caller's deterministic account model.
      // Production routing still requires an actual saved account connection.
      accountModels: {
        async resolveRoute(actorId: string) {
          accountRouteLookups++;
          return accountModelConnected && actorId === config.callerActorId ? { providerId: deterministicPrototypeGenerationProvider.id, modelOrAgentId: config.modelOrAgentId } : undefined;
        },
        providerFor(actorId: string) {
          accountProviderLookups++;
          return accountModelConnected && actorId === config.callerActorId ? legacyAccountProvider : {
            id: "unconfigured-account-fixture",
            async generate() { throw new Error("Connect an account model before generating artifacts."); },
          };
        },
      },
      researchUrlImporter: {
        async importWebPage(url: string) {
          assert.equal(url, "https://docs.example.com/start");
          return {
            requestedUrl: url,
            resolvedUrl: "https://www.example.com/guide",
            title: "Runtime Web guide",
            bytes: new TextEncoder().encode(webPageHtml),
            searchText: "Runtime Web guide\nSafe URL provenance survives restart.",
          };
        },
      },
      youtubeTranscriptImporter: {
        async importTranscript() {
          const text = "[00:00:01] Runtime transcript\n[00:00:04] Restart evidence";
          return { videoId: "abcdefghijk", videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", title: "Runtime video", language: "en", transcriptKind: "manual" as const, bytes: new TextEncoder().encode(text), searchText: "Runtime transcript\nRestart evidence" };
        },
      },
    };
    const composition = createPostgresRuntimeComposition(config, httpFactory, runtimeOptions);
    runtime = new ProductRuntime(composition);
    await runtime.start();
    assert.equal(listening, true);
    assert.equal(readiness?.(), true);
    assert.ok(handler);
    assert.ok(candidateHandler);
    assert.ok(presenceHandler);
    assert.ok(workspaceHandler);
    assert.ok(workflowGraphHandler);
    assert.ok(workflowRunHandler);
    assert.ok(workflowScheduleHandler);
    assert.ok(authStore);
    assert.ok(apiTokenStore);

    const googlePrincipal: ProductRequestIdentity = {
      actorId: "google:runtime-owner",
      email: "owner@example.com",
      displayName: "Runtime Owner",
      authMethod: "google",
    };
    const loginAttempt = {
      stateHash: `sha256:${"1".repeat(64)}`,
      pkceVerifier: "runtime-pkce-verifier",
      nonce: "runtime-nonce",
      returnTo: "/",
      createdAt: "2026-08-01T00:00:00.000Z",
      expiresAt: "2026-08-01T00:10:00.000Z",
    };
    await authStore.createLoginAttempt(loginAttempt);
    assert.deepEqual(
      await authStore.consumeLoginAttempt(loginAttempt.stateHash, "2026-08-01T00:01:00.000Z"),
      loginAttempt,
    );
    assert.equal(
      await authStore.consumeLoginAttempt(loginAttempt.stateHash, "2026-08-01T00:01:00.000Z"),
      undefined,
    );
    const storedGoogleIdentity = await authStore.upsertIdentity({
      actorId: googlePrincipal.actorId,
      googleSubject: "runtime-google-subject",
      email: googlePrincipal.email,
      displayName: googlePrincipal.displayName,
      loginAt: "2026-08-01T00:01:00.000Z",
    });
    assert.equal(storedGoogleIdentity.actorId, googlePrincipal.actorId);
    const sessionHash = `sha256:${"2".repeat(64)}`;
    await authStore.createSession({
      tokenHash: sessionHash,
      actorId: storedGoogleIdentity.actorId,
      createdAt: "2026-08-01T00:01:00.000Z",
      expiresAt: "2026-08-08T00:01:00.000Z",
    });
    assert.deepEqual(
      await authStore.getSession(sessionHash, "2026-08-01T00:02:00.000Z"),
      { ...storedGoogleIdentity, expiresAt: "2026-08-08T00:01:00.000Z" },
    );
    const googleNote = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/research-sources",
      body: {
        kind: "note",
        title: "Google identity audit",
        text: "This source proves request-scoped Google identity attribution.",
        idempotencyKey: "runtime-google-identity-note",
      },
    }, googlePrincipal);
    assert.equal(googleNote.statusCode, 201);
    assert.equal((objectBody(googleNote)["revision"] as { createdBy: string }).createdBy, googlePrincipal.actorId);
    const googleNoteSource = objectBody(googleNote)["source"] as { id: string; currentRevisionId: string };

    const ownerMembership = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/membership",
    }, googlePrincipal);
    assert.equal(ownerMembership.statusCode, 200);
    assert.deepEqual(objectBody(ownerMembership)["membership"], {
      projectId: "project-demo",
      actor: {
        actorId: googlePrincipal.actorId,
        email: googlePrincipal.email,
        displayName: googlePrincipal.displayName,
      },
      role: "owner",
      capabilities: { read: true, edit: true, comment: true, manageMembers: true },
    });

    const webhookCreated = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/webhooks",
      body: {
        name: "Workflow completion",
        endpointUrl: `http://127.0.0.1:${webhookReceiverPort}/canvas`,
        eventTypes: ["workflow.run.succeeded.v1"],
        idempotencyKey: "runtime-webhook-create",
      },
    }, googlePrincipal);
    assert.equal(webhookCreated.statusCode, 201);
    const webhookBody = objectBody(webhookCreated) as {
      webhook: { subscriptionId: string; status: string };
      secret: string;
    };
    assert.match(webhookBody.secret, /^whsec_[A-Za-z0-9_-]{43}$/u);
    assert.equal(webhookBody.webhook.status, "active");

    const tokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1_000).toISOString();
    const tokenCreated = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/api-tokens",
      body: { name: "Runtime read client", scope: "read", expiresAt: tokenExpiresAt },
    }, googlePrincipal);
    assert.equal(tokenCreated.statusCode, 201);
    const tokenBody = objectBody(tokenCreated) as {
      apiToken: { tokenId: string; scope: "read"; status: "active" };
      secret: string;
    };
    assert.match(tokenBody.secret, /^canvas_pat_[A-Za-z0-9_-]{43}$/u);
    assert.equal(JSON.stringify(tokenBody.apiToken).includes(tokenBody.secret), false);
    const tokenPrincipal = await apiTokenStore.authenticateToken(
      hashProjectApiTokenSecret(tokenBody.secret),
      new Date().toISOString(),
    );
    assert.ok(tokenPrincipal);
    const tokenIdentity: ProductRequestIdentity = {
      actorId: tokenPrincipal.actorId,
      email: tokenPrincipal.email,
      displayName: tokenPrincipal.displayName,
      authMethod: "api_token",
      apiTokenId: tokenPrincipal.tokenId,
      apiTokenProjectId: tokenPrincipal.projectId,
      apiTokenScope: tokenPrincipal.scope,
    };
    assert.equal((await workflowGraphHandler({
      method: "GET",
      path: "/api/projects/project-demo/workflows",
    }, tokenIdentity)).statusCode, 200);
    const readWriteDenied = await workflowGraphHandler({
      method: "POST",
      path: "/api/projects/project-demo/workflows",
      body: {},
    }, tokenIdentity);
    assert.equal(readWriteDenied.statusCode, 403);
    assert.equal((objectBody(readWriteDenied)["rejection"] as { code: string }).code, "insufficient_api_token_scope");
    const readWebhookWriteDenied = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/webhooks",
      body: {
        name: "Read token cannot create",
        endpointUrl: "https://hooks.example.test/denied",
        eventTypes: ["workflow.run.failed.v1"],
        idempotencyKey: "read-token-webhook-denied",
      },
    }, tokenIdentity);
    assert.equal(readWebhookWriteDenied.statusCode, 403);
    assert.equal((objectBody(readWebhookWriteDenied)["rejection"] as { code: string }).code, "insufficient_api_token_scope");
    const tokenRevoked = await workspaceHandler({
      method: "POST",
      path: `/api/projects/project-demo/api-tokens/${encodeURIComponent(tokenBody.apiToken.tokenId)}/revoke`,
      body: { expectedStatus: "active" },
    }, googlePrincipal);
    assert.equal(tokenRevoked.statusCode, 200);
    assert.equal(await apiTokenStore.authenticateToken(hashProjectApiTokenSecret(tokenBody.secret), new Date().toISOString()), undefined);
    assert.equal(await apiTokenStore.authenticateToken(`sha256:${"f".repeat(64)}`, new Date().toISOString()), undefined);

    const expiringToken = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/api-tokens",
      body: { name: "Runtime expiring client", scope: "write", expiresAt: tokenExpiresAt },
    }, googlePrincipal);
    assert.equal(expiringToken.statusCode, 201);
    const expiringSecret = (objectBody(expiringToken) as { secret: string }).secret;
    assert.equal(
      await apiTokenStore.authenticateToken(
        hashProjectApiTokenSecret(expiringSecret),
        new Date(Date.parse(tokenExpiresAt) + 1).toISOString(),
      ),
      undefined,
    );

    const accessPool = new Pool({ connectionString: config.databaseUrl });
    const seedMembership = async (principal: ProductRequestIdentity, role: "editor" | "commenter" | "viewer") => {
      await accessPool.query(
        `INSERT INTO project_membership
           (tenant_id, project_id, actor_id, email, normalized_email, display_name, role,
            created_by, created_at, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$8,$9)`,
        [
          config.tenantId,
          config.projectId,
          principal.actorId,
          principal.email,
          principal.email.toLowerCase(),
          principal.displayName,
          role,
          googlePrincipal.actorId,
          "2026-08-01T00:02:00.000Z",
        ],
      );
    };
    try {
      const viewer: ProductRequestIdentity = {
        actorId: "google:runtime-viewer",
        email: "viewer@example.com",
        displayName: "Runtime Viewer",
        authMethod: "google",
      };
      const editor: ProductRequestIdentity = {
        actorId: "google:runtime-editor",
        email: "editor@example.com",
        displayName: "Runtime Editor",
        authMethod: "google",
      };
      const commenter: ProductRequestIdentity = {
        actorId: "google:runtime-commenter",
        email: "commenter@example.com",
        displayName: "Runtime Commenter",
        authMethod: "google",
      };
      const outsider: ProductRequestIdentity = {
        actorId: "google:runtime-outsider",
        email: "outsider@example.com",
        displayName: "Runtime Outsider",
        authMethod: "google",
      };
      await seedMembership(viewer, "viewer");
      await seedMembership(editor, "editor");
      await seedMembership(commenter, "commenter");

      const viewerAccess = objectBody(await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/membership",
      }, viewer))["membership"] as { role: string; capabilities: { edit: boolean } };
      assert.deepEqual(viewerAccess, {
        projectId: "project-demo",
        actor: { actorId: viewer.actorId, email: viewer.email, displayName: viewer.displayName },
        role: "viewer",
        capabilities: { read: true, edit: false, comment: false, manageMembers: false },
      });
      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" }, viewer)).statusCode, 200);
      for (const denied of [
        await workspaceHandler({ method: "POST", path: "/api/projects/project-demo/research-sources", body: {} }, viewer),
        await workflowGraphHandler({ method: "POST", path: "/api/projects/project-demo/workflows", body: {} }, viewer),
        await workflowRunHandler({ method: "POST", path: "/api/projects/project-demo/workflows/graph-1/runs", body: {} }, viewer),
        await handler({ method: "POST", path: "/api/boards/board-demo/agent-tasks", body: {} }, viewer),
        await candidateHandler({ method: "POST", path: "/api/boards/board-demo/candidate-sets/set-1/apply", body: {} }, viewer),
      ]) {
        assert.equal(denied.statusCode, 403);
        assert.equal((objectBody(denied)["rejection"] as { code: string }).code, "insufficient_project_role");
      }
      const emptyComments = await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/comments" }, viewer);
      assert.equal(emptyComments.statusCode, 200);
      assert.deepEqual(objectBody(emptyComments)["comments"], []);
      const viewerCommentDenied = await workspaceHandler({
        method: "POST",
        path: "/api/projects/project-demo/comments",
        body: { anchor: { kind: "coordinate", x: 240, y: 180 }, body: "Viewer cannot post", idempotencyKey: "runtime-viewer-comment" },
      }, viewer);
      assert.equal(viewerCommentDenied.statusCode, 403);

      const ownerPresence = await workspaceHandler({
        method: "POST",
        path: "/api/projects/project-demo/presence/sessions",
        body: { boardId: "board-demo", sessionId: "presence-owner", sequence: 1, activity: "active", cursor: { x: 120, y: 180 }, selection: { prototypeId: "prototype-1", nodeIds: [] }, viewport: { x: 10, y: 20, zoom: 0.8 } },
      }, googlePrincipal);
      assert.equal(ownerPresence.statusCode, 200);
      const viewerPresence = await workspaceHandler({
        method: "POST",
        path: "/api/projects/project-demo/presence/sessions",
        body: { boardId: "board-demo", sessionId: "presence-viewer", sequence: 1, activity: "idle", cursor: null, selection: { nodeIds: [] }, viewport: { x: 0, y: 0, zoom: 1 } },
      }, viewer);
      assert.equal(viewerPresence.statusCode, 200);
      const livePresence = await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/presence?boardId=board-demo&after=0&waitMs=0",
      }, viewer);
      assert.equal(livePresence.statusCode, 200);
      const livePresenceBody = objectBody(livePresence)["presence"] as { selfActorId: string; members: Array<{ actorId: string; role: string; cursor?: unknown }> };
      assert.equal(livePresenceBody.selfActorId, viewer.actorId);
      assert.deepEqual(livePresenceBody.members.map(({ actorId, role }) => ({ actorId, role })), [
        { actorId: googlePrincipal.actorId, role: "owner" },
        { actorId: viewer.actorId, role: "viewer" },
      ]);
      assert.equal(JSON.stringify(livePresenceBody).includes("@example.com"), false);

      const commentRequest = {
        method: "POST",
        path: "/api/projects/project-demo/comments",
        body: { anchor: { kind: "coordinate", x: 240, y: 180 }, body: "Review the hierarchy at this point.", idempotencyKey: "runtime-comment-create" },
      };
      const commentCreated = await workspaceHandler(commentRequest, commenter);
      assert.equal(commentCreated.statusCode, 201);
      const createdComment = objectBody(commentCreated)["comment"] as {
        threadId: string;
        status: string;
        messages: Array<{ author: { actorId: string }; body: string }>;
        tenantId?: string;
      };
      assert.equal(createdComment.status, "open");
      assert.equal(createdComment.messages[0]?.author.actorId, commenter.actorId);
      assert.equal(createdComment.messages[0]?.body, "Review the hierarchy at this point.");
      assert.equal(createdComment.tenantId, undefined);
      const commentReplay = await workspaceHandler(commentRequest, commenter);
      assert.equal(commentReplay.statusCode, 200);
      assert.equal(objectBody(commentReplay)["replayed"], true);
      assert.deepEqual(objectBody(commentReplay)["comment"], createdComment);

      const replyResponse = await workspaceHandler({
        method: "POST",
        path: `/api/projects/project-demo/comments/${encodeURIComponent(createdComment.threadId)}/replies`,
        body: { body: "I agree with this review point.", expectedStatus: "open", idempotencyKey: "runtime-comment-reply" },
      }, editor);
      assert.equal(replyResponse.statusCode, 200);
      assert.equal((objectBody(replyResponse)["comment"] as { messages: unknown[] }).messages.length, 2);
      const resolvedComment = await workspaceHandler({
        method: "POST",
        path: `/api/projects/project-demo/comments/${encodeURIComponent(createdComment.threadId)}/status`,
        body: { expectedStatus: "open", status: "resolved", idempotencyKey: "runtime-comment-resolve" },
      }, commenter);
      assert.equal((objectBody(resolvedComment)["comment"] as { status: string }).status, "resolved");
      const staleResolve = await workspaceHandler({
        method: "POST",
        path: `/api/projects/project-demo/comments/${encodeURIComponent(createdComment.threadId)}/status`,
        body: { expectedStatus: "open", status: "resolved", idempotencyKey: "runtime-comment-stale" },
      }, commenter);
      assert.equal(staleResolve.statusCode, 409);
      assert.equal((objectBody(staleResolve)["rejection"] as { code: string }).code, "comment_status_conflict");
      const viewerComments = objectBody(await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/comments" }, viewer))["comments"] as Array<{ threadId: string; status: string }>;
      assert.deepEqual(viewerComments.map(({ threadId, status }) => ({ threadId, status })), [{ threadId: createdComment.threadId, status: "resolved" }]);

      const emptyShareLinks = await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/share-links" }, viewer);
      assert.equal(emptyShareLinks.statusCode, 200);
      assert.deepEqual(objectBody(emptyShareLinks)["shareLinks"], []);
      const viewerShareDenied = await workspaceHandler({
        method: "POST",
        path: "/api/projects/project-demo/share-links",
        body: {
          target: { kind: "board_snapshot", boardId: config.boardId, boardSequence: 0 },
          audience: "project_members",
          capabilities: ["view"],
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
          idempotencyKey: "runtime-viewer-share",
        },
      }, viewer);
      assert.equal(viewerShareDenied.statusCode, 403);
      const shareRequest = {
        method: "POST",
        path: "/api/projects/project-demo/share-links",
        body: {
          target: { kind: "board_snapshot", boardId: config.boardId, boardSequence: 0 },
          audience: "project_members",
          capabilities: ["view"],
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000).toISOString(),
          idempotencyKey: "runtime-editor-share",
        },
      };
      const shareCreated = await workspaceHandler(shareRequest, editor);
      assert.equal(shareCreated.statusCode, 201);
      const createdShare = objectBody(shareCreated)["shareLink"] as { linkId: string; status: string; target: { snapshotId: string }; tenantId?: string };
      assert.equal(createdShare.status, "active");
      assert.equal(createdShare.tenantId, undefined);
      assert.equal(objectBody(await workspaceHandler(shareRequest, editor))["replayed"], true);
      const viewerSharedView = await workspaceHandler({ method: "GET", path: `/api/share-links/${encodeURIComponent(createdShare.linkId)}` }, viewer);
      assert.equal(viewerSharedView.statusCode, 200);
      const sharedPreview = objectBody(viewerSharedView)["preview"] as { kind: string; workspace: { board: { boardRevision: number } } };
      assert.equal(sharedPreview.kind, "board_snapshot");
      assert.equal(sharedPreview.workspace.board.boardRevision, 0);
      assert.equal((await workspaceHandler({ method: "GET", path: `/api/share-links/${encodeURIComponent(createdShare.linkId)}` }, outsider)).statusCode, 404);
      const shareRevoked = await workspaceHandler({
        method: "POST",
        path: `/api/projects/project-demo/share-links/${encodeURIComponent(createdShare.linkId)}/revoke`,
        body: { expectedStatus: "active", idempotencyKey: "runtime-editor-revoke-share" },
      }, editor);
      assert.equal((objectBody(shareRevoked)["shareLink"] as { status: string }).status, "revoked");
      const revokedView = objectBody(await workspaceHandler({ method: "GET", path: `/api/share-links/${encodeURIComponent(createdShare.linkId)}` }, viewer));
      assert.equal((revokedView["shareLink"] as { status: string }).status, "revoked");
      assert.equal(Object.hasOwn(revokedView, "preview"), false);

      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" }, outsider)).statusCode, 404);
      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/comments" }, outsider)).statusCode, 404);
      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/share-links" }, outsider)).statusCode, 404);
      assert.equal((await handler({ method: "GET", path: "/api/boards/board-demo/agent-tasks/task-1" }, outsider)).statusCode, 404);

      const initialWorkspaceAccess = objectBody(await workspaceHandler({
        method: "GET",
        path: "/api/workspace-access",
      }, outsider));
      const outsiderProjectId = initialWorkspaceAccess["projectId"];
      assert.equal(typeof outsiderProjectId, "string");
      assert.notEqual(outsiderProjectId, config.projectId);
      const outsiderMembership = initialWorkspaceAccess["membership"] as { projectId: string; role: string; actor: { actorId: string } };
      assert.equal(outsiderMembership.projectId, outsiderProjectId);
      assert.equal(outsiderMembership.role, "owner");
      assert.equal(outsiderMembership.actor.actorId, outsider.actorId);
      assert.deepEqual(initialWorkspaceAccess["accessRequests"], []);
      assert.equal((await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/access-requests",
      }, outsider)).statusCode, 404);
      assert.equal((await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/access-requests",
      }, viewer)).statusCode, 403);

      const accessRequestInput = {
        method: "POST",
        path: "/api/projects/project-demo/access-requests",
        body: { requestedRole: "editor", idempotencyKey: "runtime-outsider-access" },
      };
      const accessRequested = await workspaceHandler(accessRequestInput, outsider);
      assert.equal(accessRequested.statusCode, 201);
      const accessRequest = objectBody(accessRequested)["accessRequest"] as {
        requestId: string;
        requesterActorId: string;
        status: string;
      };
      assert.equal(accessRequest.requesterActorId, outsider.actorId);
      assert.equal(accessRequest.status, "pending");
      const accessRequestReplay = await workspaceHandler(accessRequestInput, outsider);
      assert.equal(accessRequestReplay.statusCode, 200);
      assert.deepEqual(objectBody(accessRequestReplay)["accessRequest"], accessRequest);

      const ownerRequests = objectBody(await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/access-requests",
      }, googlePrincipal))["accessRequests"] as Array<{ requestId: string }>;
      assert.deepEqual(ownerRequests.map(({ requestId }) => requestId), [accessRequest.requestId]);
      const approvalRequest = {
        method: "POST",
        path: `/api/projects/project-demo/access-requests/${encodeURIComponent(accessRequest.requestId)}/resolve`,
        body: { decision: "approve", role: "viewer", idempotencyKey: "runtime-outsider-approval" },
      };
      const approved = await workspaceHandler(approvalRequest, googlePrincipal);
      assert.equal(approved.statusCode, 200);
      assert.equal((objectBody(approved)["accessRequest"] as { status: string }).status, "approved");
      const approvalReplay = await workspaceHandler(approvalRequest, googlePrincipal);
      assert.deepEqual(objectBody(approvalReplay)["accessRequest"], objectBody(approved)["accessRequest"]);
      assert.equal(objectBody(approvalReplay)["replayed"], true);
      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" }, outsider)).statusCode, 200);

      const roleChanged = await workspaceHandler({
        method: "POST",
        path: `/api/projects/project-demo/members/${encodeURIComponent(outsider.actorId)}/role`,
        body: { expectedRole: "viewer", role: "editor", idempotencyKey: "runtime-outsider-editor" },
      }, googlePrincipal);
      assert.equal((objectBody(roleChanged)["change"] as { membership: { role: string } }).membership.role, "editor");
      const ownerMembers = objectBody(await workspaceHandler({
        method: "GET",
        path: "/api/projects/project-demo/members",
      }, googlePrincipal))["members"] as Array<{ actorId: string; role: string }>;
      assert.equal(ownerMembers.find(({ actorId }) => actorId === outsider.actorId)?.role, "editor");

      const removalRequest = {
        method: "POST",
        path: `/api/projects/project-demo/members/${encodeURIComponent(outsider.actorId)}/remove`,
        body: { expectedRole: "editor", idempotencyKey: "runtime-outsider-remove" },
      };
      const removed = await workspaceHandler(removalRequest, googlePrincipal);
      assert.equal(removed.statusCode, 200);
      const removalReplay = await workspaceHandler(removalRequest, googlePrincipal);
      assert.deepEqual(objectBody(removalReplay)["change"], objectBody(removed)["change"]);
      assert.equal(objectBody(removalReplay)["replayed"], true);
      assert.equal((await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" }, outsider)).statusCode, 404);
      const removedWorkspaceAccess = objectBody(await workspaceHandler({ method: "GET", path: "/api/workspace-access" }, outsider));
      assert.equal(removedWorkspaceAccess["projectId"], outsiderProjectId);
      assert.deepEqual(removedWorkspaceAccess["membership"], outsiderMembership);
      assert.deepEqual(removedWorkspaceAccess["accessRequests"], []);
      assert.equal((await workspaceHandler({ method: "GET", path: `/api/projects/${encodeURIComponent(String(outsiderProjectId))}/workspace` }, outsider)).statusCode, 200);
      const formerSharedRequests = objectBody(await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/access-requests/me" }, outsider));
      assert.equal((formerSharedRequests["accessRequests"] as Array<{ status: string }>)[0]?.status, "approved");

      const editorMutation = await workspaceHandler({
        method: "POST",
        path: "/api/projects/project-demo/research-sources",
        body: {},
      }, editor);
      assert.equal(editorMutation.statusCode, 422);
      assert.notEqual((objectBody(editorMutation)["rejection"] as { code: string }).code, "insufficient_project_role");
    } finally {
      await accessPool.end();
    }

    const workspace = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(workspace.statusCode, 200);
    assert.deepEqual((workspace.body as { prototypes: unknown[] }).prototypes, []);
    const contextPath = "/api/projects/project-demo/context";
    const initialContextResponse = await workspaceHandler({ method: "GET", path: contextPath });
    assert.equal(initialContextResponse.statusCode, 200);
    const initialContext = objectBody(initialContextResponse)["context"] as {
      id: string;
      projectId: string;
      revisionNumber: number;
      parentRevisionId?: string;
      createdAt: string;
    };
    assert.deepEqual(initialContext, {
      id: "context-demo",
      projectId: "project-demo",
      revisionNumber: 1,
      projectGoals: ["Create a clear, editable spatial workspace"],
      targetAudiences: ["Product teams"],
      brandVoice: ["Clear", "Direct"],
      semanticRationale: [],
      accessibilityPolicy: {
        minimumContrastRatio: 4.5,
        requireKeyboardNavigation: true,
        respectReducedMotion: true,
        minimumTargetSizePx: 44,
        requireAltText: true,
      },
      forbiddenPatterns: ["Dark patterns"],
      createdBy: "human-demo",
      createdAt: initialContext.createdAt,
    });

    const workflowCreateRequest = {
      method: "POST",
      path: "/api/projects/project-demo/workflows",
      body: {
        blocks: [{
          blockId: "brief",
          kind: "input",
          label: "Brief",
          position: { x: 80, y: 80 },
          config: { text: "Operations dashboard\nAlert triage" },
        }],
        edges: [],
        idempotencyKey: "runtime-workflow-create",
      },
    };
    const workflowCreated = await workflowGraphHandler(workflowCreateRequest);
    assert.equal(workflowCreated.statusCode, 201);
    assert.deepEqual(await workflowGraphHandler(workflowCreateRequest), {
      ...workflowCreated,
      statusCode: 200,
    });
    const workflowGraph = objectBody(workflowCreated)["graph"] as {
      graphId: string;
      version: number;
      blocks: Array<{ label: string }>;
    };
    assert.equal(workflowGraph.version, 1);
    const workflowPath = `/api/projects/project-demo/workflows/${encodeURIComponent(workflowGraph.graphId)}`;
    const workflowSaved = await workflowGraphHandler({
      method: "POST",
      path: `${workflowPath}/save`,
      body: {
        expectedVersion: 1,
        blocks: [
          {
            ...workflowCreateRequest.body.blocks[0],
            label: "Updated brief",
          },
          {
            blockId: "priorities",
            kind: "list",
            label: "Priorities",
            position: { x: 380, y: 80 },
            config: { prompt: "Turn the context into priorities", items: [], maxItems: 2 },
          },
          {
            blockId: "prompt",
            kind: "prompt",
            label: "Implementation briefs",
            position: { x: 680, y: 80 },
            config: { template: "Create implementation brief" },
          },
          {
            blockId: "table",
            kind: "table",
            label: "Priority table",
            position: { x: 680, y: 300 },
            config: {
              prompt: "Create one row per priority",
              columns: ["Priority"],
              rows: [],
              maxRows: 10,
              webSearch: false,
            },
          },
          {
            blockId: "deep-research",
            kind: "deep-research",
            label: "Deep research report",
            position: { x: 380, y: 520 },
            config: {
              instructions: "Ground the report in exact Project evidence and state limitations.",
              webSearch: false,
              documentSearch: true,
              allowedDomains: [],
              blockedDomains: [],
              categories: ["operations"],
              startDate: "",
              endDate: "",
              documentSourceIds: [],
              maxSteps: 2,
              plannerModelId: "",
              writerModelId: "",
            },
          },
          {
            blockId: "browser",
            kind: "browser",
            label: "Controlled browser",
            position: { x: 680, y: 520 },
            config: {
              instructions: "Inspect the configured page without claiming live work in deterministic mode.",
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
          },
        ],
        edges: [
          {
            edgeId: "brief-to-priorities",
            sourceBlockId: "brief",
            sourcePortId: "value",
            targetBlockId: "priorities",
            targetPortId: "context",
          },
          {
            edgeId: "priorities-to-prompt",
            sourceBlockId: "priorities",
            sourcePortId: "items",
            targetBlockId: "prompt",
            targetPortId: "context",
          },
          {
            edgeId: "priorities-to-table",
            sourceBlockId: "priorities",
            sourcePortId: "items",
            targetBlockId: "table",
            targetPortId: "context",
          },
          {
            edgeId: "brief-to-deep-research",
            sourceBlockId: "brief",
            sourcePortId: "value",
            targetBlockId: "deep-research",
            targetPortId: "topic",
          },
          {
            edgeId: "brief-to-browser",
            sourceBlockId: "brief",
            sourcePortId: "value",
            targetBlockId: "browser",
            targetPortId: "task",
          },
        ],
        idempotencyKey: "runtime-workflow-save",
      },
    });
    assert.equal(workflowSaved.statusCode, 200);
    assert.equal((objectBody(workflowSaved)["graph"] as { version: number }).version, 2);
    const workflowList = await workflowGraphHandler({
      method: "GET",
      path: "/api/projects/project-demo/workflows",
    });
    assert.deepEqual(
      (objectBody(workflowList)["graphs"] as Array<{ graphId: string; version: number }>).map(
        (graph) => [graph.graphId, graph.version],
      ),
      [[workflowGraph.graphId, 2]],
    );

    const workflowRunCreated = await workflowRunHandler({
      method: "POST",
      path: `${workflowPath}/runs`,
      body: {
        idempotencyKey: "runtime-workflow-run",
        maxParallelism: 2,
        maxAttemptsPerBlock: 2,
      },
    });
    assert.equal(workflowRunCreated.statusCode, 202);
    const workflowRunId = workflowRunSnapshot(workflowRunCreated).run.runId;
    const workflowRunPath = `/api/projects/project-demo/workflow-runs/${encodeURIComponent(workflowRunId)}`;
    const completedWorkflowRun = await waitForSucceededWorkflowRun(workflowRunHandler, workflowRunId);
    assert.equal(completedWorkflowRun.run.graphVersion, 2);
    assert.equal(completedWorkflowRun.highWaterSequence, 14);
    const webhookDeadline = Date.now() + 10_000;
    while (receivedWebhooks.length === 0 && Date.now() < webhookDeadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    const deliveredWebhook = receivedWebhooks[0];
    assert.ok(deliveredWebhook);
    const signedAt = Number(deliveredWebhook.headers["x-canvas-webhook-timestamp"]);
    const signature = String(deliveredWebhook.headers["x-canvas-webhook-signature"]);
    assert.equal(verifyProjectWebhookSignature(webhookBody.secret, signedAt, deliveredWebhook.body, signature), true);
    const deliveredPayload = JSON.parse(deliveredWebhook.body.toString("utf8")) as { type: string; data: { runId: string } };
    assert.equal(deliveredPayload.type, "workflow.run.succeeded.v1");
    assert.equal(deliveredPayload.data.runId, workflowRunId);
    const deliveryAuditDeadline = Date.now() + 5_000;
    let auditedDelivery: { status: string; attemptCount: number } | undefined;
    while (auditedDelivery === undefined && Date.now() < deliveryAuditDeadline) {
      const webhookDeliveries = await workspaceHandler({
        method: "GET",
        path: `/api/projects/project-demo/webhooks/${encodeURIComponent(webhookBody.webhook.subscriptionId)}/deliveries`,
      }, googlePrincipal);
      assert.equal(webhookDeliveries.statusCode, 200);
      auditedDelivery = (objectBody(webhookDeliveries)["deliveries"] as Array<{ status: string; attemptCount: number }>).find(
        (delivery) => delivery.status === "delivered" && delivery.attemptCount === 1,
      );
      if (auditedDelivery === undefined) await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(auditedDelivery);
    const webhookDisabled = await workspaceHandler({
      method: "POST",
      path: `/api/projects/project-demo/webhooks/${encodeURIComponent(webhookBody.webhook.subscriptionId)}/disable`,
      body: { expectedStatus: "active" },
    }, googlePrincipal);
    assert.equal(webhookDisabled.statusCode, 200);
    assert.equal((objectBody(webhookDisabled)["webhook"] as { status: string }).status, "disabled");

    const scheduleStartsAt = new Date(Date.now() + 3_000).toISOString();
    const scheduleCreated = await workflowScheduleHandler({
      method: "POST",
      path: `${workflowPath}/schedules`,
      body: {
        name: "Runtime scheduled refresh",
        cadence: { kind: "custom", intervalMinutes: 60, startsAt: scheduleStartsAt },
        policy: { maxParallelism: 2, maxAttemptsPerBlock: 2 },
        idempotencyKey: "runtime-workflow-schedule",
      },
    });
    assert.equal(scheduleCreated.statusCode, 201);
    const scheduledWorkflow = objectBody(scheduleCreated)["schedule"] as { scheduleId: string; nextRunAt: string };
    assert.equal(scheduledWorkflow.nextRunAt, scheduleStartsAt);
    const scheduleHistoryPath = `/api/projects/project-demo/workflow-schedules/${encodeURIComponent(scheduledWorkflow.scheduleId)}/triggers`;
    const scheduleDeadline = Date.now() + 20_000;
    let scheduleHistory: ApiHandlerResponse | undefined;
    let scheduledTrigger: { status: string; runId?: string; graphVersion?: number; scheduledFor: string; triggeredAt: string } | undefined;
    while (scheduledTrigger === undefined && Date.now() < scheduleDeadline) {
      scheduleHistory = await workflowScheduleHandler({ method: "GET", path: scheduleHistoryPath });
      assert.equal(scheduleHistory.statusCode, 200);
      scheduledTrigger = (objectBody(scheduleHistory)["triggers"] as Array<typeof scheduledTrigger>)[0];
      if (scheduledTrigger === undefined) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(scheduledTrigger?.status, "run_created");
    assert.equal(scheduledTrigger?.graphVersion, 2);
    assert.ok(scheduledTrigger?.runId);
    assert.equal(scheduledTrigger.scheduledFor, scheduleStartsAt);
    assert.ok(Date.parse(scheduledTrigger.triggeredAt) >= Date.parse(scheduleStartsAt));
    const completedScheduledRun = await waitForSucceededWorkflowRun(workflowRunHandler, scheduledTrigger.runId);
    assert.equal(completedScheduledRun.run.graphVersion, 2);
    assert.equal(completedScheduledRun.run.createdAt, scheduleStartsAt);
    const pausedSchedule = await workflowScheduleHandler({
      method: "POST",
      path: `/api/projects/project-demo/workflow-schedules/${encodeURIComponent(scheduledWorkflow.scheduleId)}/pause`,
      body: {},
    });
    assert.equal(pausedSchedule.statusCode, 200);
    assert.equal((objectBody(pausedSchedule)["schedule"] as { status: string }).status, "paused");
    const completedBlock = (blockId: string) => {
      const block = completedWorkflowRun.blocks.find((candidate) => candidate.blockId === blockId);
      assert.ok(block, `missing completed workflow block ${blockId}`);
      return block;
    };
    assert.deepEqual(
      completedWorkflowRun.blocks.map((block) => [block.blockId, block.status]).sort(),
      [
        ["brief", "succeeded"],
        ["browser", "succeeded"],
        ["deep-research", "succeeded"],
        ["priorities", "succeeded"],
        ["prompt", "succeeded"],
        ["table", "succeeded"],
      ].sort(),
    );
    assert.deepEqual(completedBlock("brief").attempts.map((attempt) => attempt.status), ["succeeded"]);
    assert.deepEqual(completedBlock("brief").attempts[0]?.outputs, [{
      portId: "value",
      context: { kind: "text", value: "Operations dashboard\nAlert triage" },
    }]);
    const expectedListBatch = {
      batchId: `${workflowRunId}:priorities:1`,
      providerId: "deterministic-list-v1",
      mode: "deterministic",
      items: [
        { itemId: "item-1", context: { kind: "text", value: "Operations dashboard" } },
        { itemId: "item-2", context: { kind: "text", value: "Alert triage" } },
      ],
    };
    assert.deepEqual(completedBlock("priorities").attempts[0]?.outputs, [{
      portId: "items",
      context: { kind: "item-list", value: expectedListBatch },
    }]);
    assert.deepEqual(completedBlock("prompt").attempts[0]?.outputs, [{
      portId: "prompt",
      context: {
        kind: "text",
        value: {
          ...expectedListBatch,
          items: [
            { itemId: "item-1", context: { kind: "text", value: "Create implementation brief\n\nOperations dashboard" } },
            { itemId: "item-2", context: { kind: "text", value: "Create implementation brief\n\nAlert triage" } },
          ],
        },
      },
    }]);
    assert.deepEqual(completedBlock("table").attempts[0]?.outputs, [{
      portId: "table",
      context: {
        kind: "table-data",
        value: {
          tableId: `${workflowRunId}:table:1`,
          providerId: "deterministic-table-v1",
          mode: "deterministic",
          webSearchUsed: false,
          columns: [{ columnId: "column-1", label: "Priority" }],
          rows: [
            {
              rowId: "row-1",
              cells: [{ columnId: "column-1", value: "Operations dashboard" }],
              sourceUrls: [],
            },
            {
              rowId: "row-2",
              cells: [{ columnId: "column-1", value: "Alert triage" }],
              sourceUrls: [],
            },
          ],
          sources: [],
        },
      },
    }]);
    const deepResearchOutput = completedBlock("deep-research").attempts[0]?.outputs?.[0];
    assert.equal(deepResearchOutput?.portId, "research");
    assert.equal(deepResearchOutput?.context.kind, "research-result");
    const deepResearch = deepResearchOutput?.context.value as {
      providerId: string;
      mode: string;
      plannerModelId: string;
      writerModelId: string;
      documentSearchUsed: boolean;
      report: { sections: Array<{ sourceRefs: string[] }> };
      sources: { documents: Array<{ sourceId: string; revisionId: string; contentHash: string }> };
    };
    assert.equal(deepResearch.providerId, "deterministic-deep-research-v1");
    assert.equal(deepResearch.mode, "simulated");
    assert.equal(deepResearch.plannerModelId, "deterministic-fake-v1");
    assert.equal(deepResearch.writerModelId, "deterministic-fake-v1");
    assert.equal(deepResearch.documentSearchUsed, true);
    assert.deepEqual(deepResearch.report.sections[0]?.sourceRefs, [googleNoteSource.id]);
    assert.deepEqual(deepResearch.sources.documents.map((source) => [source.sourceId, source.revisionId]), [
      [googleNoteSource.id, googleNoteSource.currentRevisionId],
    ]);
    assert.match(deepResearch.sources.documents[0]!.contentHash, /^sha256:[a-f0-9]{64}$/u);
    const browserOutput = completedBlock("browser").attempts[0]?.outputs?.[0];
    assert.equal(browserOutput?.portId, "browser");
    assert.equal(browserOutput?.context.kind, "browser-result");
    const browser = browserOutput?.context.value as {
      providerId: string;
      mode: string;
      status: string;
      modelId: string;
      summary: string;
      audit: unknown[];
      visitedUrls: unknown[];
    };
    assert.equal(browser.providerId, "deterministic-browser-v1");
    assert.equal(browser.mode, "simulated");
    assert.equal(browser.status, "simulated");
    assert.equal(browser.modelId, "deterministic-fake-v1");
    assert.match(browser.summary, /did not open a browser/u);
    assert.deepEqual(browser.audit, []);
    assert.deepEqual(browser.visitedUrls, []);
    const completedWorkflowEvents = await workflowRunHandler({
      method: "GET",
      path: `${workflowRunPath}/events`,
    });
    assert.equal(completedWorkflowEvents.statusCode, 200);
    const workflowEvents = objectBody(completedWorkflowEvents)["events"] as Array<{
      sequence: number;
      type: string;
      blockId?: string;
    }>;
    assert.deepEqual(workflowEvents.map((event) => event.sequence), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    assert.equal(workflowEvents[0]?.type, "run_started");
    assert.equal(workflowEvents.at(-1)?.type, "run_succeeded");
    assert.deepEqual(
      workflowEvents.filter((event) => event.type === "block_started").map((event) => event.blockId).sort(),
      ["brief", "priorities", "prompt", "table", "deep-research", "browser"].sort(),
    );
    assert.deepEqual(
      workflowEvents.filter((event) => event.type === "block_succeeded").map((event) => event.blockId).sort(),
      ["brief", "priorities", "prompt", "table", "deep-research", "browser"].sort(),
    );

    const workflowModels = await workflowRunHandler({
      method: "GET",
      path: "/api/projects/project-demo/workflow-models",
    });
    assert.deepEqual((objectBody(workflowModels)["models"] as Array<{ modelId: string }>).map((model) => model.modelId), [
      "deterministic-fake-v1",
      "deterministic-fake-v2",
    ]);
    assert.deepEqual(objectBody(workflowModels)["capabilities"], {
      imageGeneration: { enabled: true, modelId: "deterministic-image-v1" },
    });
    const workflowBranchCreated = await workflowRunHandler({
      method: "POST",
      path: `${workflowRunPath}/rerun`,
      body: {
        idempotencyKey: "runtime-workflow-model-variant",
        rootBlockId: "brief",
        rerunMode: "local",
        modelId: "deterministic-fake-v2",
      },
    });
    assert.equal(workflowBranchCreated.statusCode, 202);
    const workflowBranchId = workflowRunSnapshot(workflowBranchCreated).run.runId;
    const workflowBranchPath = `/api/projects/project-demo/workflow-runs/${encodeURIComponent(workflowBranchId)}`;
    const completedWorkflowBranch = await waitForSucceededWorkflowRun(workflowRunHandler, workflowBranchId);
    assert.equal(completedWorkflowBranch.run.branch?.baseRunId, workflowRunId);
    assert.equal(completedWorkflowBranch.run.branch?.modelRoute?.modelId, "deterministic-fake-v2");
    const workflowBranchComparison = await workflowRunHandler({ method: "GET", path: `${workflowBranchPath}/compare` });
    assert.equal(workflowBranchComparison.statusCode, 200);
    assert.equal((objectBody(workflowBranchComparison)["blocks"] as Array<{ outcome: string }>)[0]?.outcome, "unchanged");
    const workflowBranchPromotion = await workflowRunHandler({
      method: "POST",
      path: `${workflowBranchPath}/promote`,
      body: { idempotencyKey: "runtime-workflow-promote" },
    });
    assert.equal((objectBody(workflowBranchPromotion)["decision"] as { decision: string }).decision, "promoted");

    const createRequest = {
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: { goal: "align" },
        selectionProjection: {
          selectedElementIds: [],
          pinnedContextRevisionId: initialContext.id,
          allowedOperationTypes: ["createElement"],
        },
        contextRevisionId: initialContext.id,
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
    const orchestrationListPath = `/api/boards/board-demo/agent-tasks/${created.task.task.id}/orchestration-runs`;
    const orchestrationList = await handler({ method: "GET", path: orchestrationListPath });
    assert.equal(orchestrationList.statusCode, 200);
    const orchestrationRuns = objectBody(orchestrationList)["runs"] as AgentOrchestrationRunView[];
    assert.equal(orchestrationRuns.length, 1);
    const agentRun = orchestrationRuns[0]!;
    const orchestrationRunPath = `${orchestrationListPath}/${encodeURIComponent(agentRun.run.runId)}`;
    assert.deepEqual(
      agentRun.run.phaseDag.map((node) => [node.nodeId, node.role]),
      [
        ["planner", "planner"],
        ["strategist", "strategist"],
        ["research", "specialist"],
        ["build", "specialist"],
        ["operate", "operator"],
        ["review", "reviewer"],
        ["repair", "specialist"],
        ["verify-repair", "reviewer"],
        ["package", "operator"],
      ],
    );
    assert.equal(agentRun.observation.status, "succeeded");
    assert.equal(agentRun.observation.intermediateArtifacts.length, 9);
    for (const node of agentRun.observation.nodeObservations) {
      assert.equal(node.status, "succeeded", node.nodeId);
      assert.equal(node.attemptIds.length, 1, node.nodeId);
      assert.deepEqual(node.attemptRoutes, [{
        policyId: "product-default",
        selectedModelId: config.modelOrAgentId,
        selectedProviderId: config.providerId,
        fallbackModelIds: [],
      }], node.nodeId);
      const artifact = agentRun.observation.intermediateArtifacts.find(
        (candidate) => candidate.nodeId === node.nodeId,
      );
      assert.ok(artifact, node.nodeId);
      assert.equal(artifact.attemptId, node.attemptIds[0], node.nodeId);
      assert.deepEqual(node.outputRefs, [artifact.artifactRef], node.nodeId);
    }
    assert.deepEqual(
      agentRun.observation.findings.map((finding) => ({
        reviewerNodeId: finding.reviewerNodeId,
        subjectNodeId: finding.subjectNodeId,
        severity: finding.severity,
        status: finding.status,
        repairAttempt: finding.repairAttempt,
      })),
      [{
        reviewerNodeId: "review",
        subjectNodeId: "operate",
        severity: "blocker",
        status: "resolved",
        repairAttempt: 0,
      }],
    );
    const repairObservation = agentRun.observation.nodeObservations.find((node) => node.nodeId === "repair")!;
    const repairArtifact = agentRun.observation.intermediateArtifacts.find((artifact) => artifact.nodeId === "repair")!;
    assert.equal(repairArtifact.attemptId, repairObservation.attemptIds[0]);
    const repairArtifactPath = `${orchestrationRunPath}/artifacts/${encodeURIComponent(repairArtifact.artifactRef)}`;
    const repairArtifactResponse = await handler({ method: "GET", path: repairArtifactPath });
    assert.equal(repairArtifactResponse.statusCode, 200);
    const repairArtifactBody = objectBody(repairArtifactResponse);
    assert.deepEqual(repairArtifactBody["artifact"], repairArtifact);
    const repairPayload = repairArtifactBody["payload"] as {
      nodeId: string;
      attemptId: string;
      resolvedFindingIds: string[];
    };
    assert.equal(repairPayload.nodeId, "repair");
    assert.equal(repairPayload.attemptId, repairObservation.attemptIds[0]);
    assert.deepEqual(repairPayload.resolvedFindingIds, [agentRun.observation.findings[0]!.findingId]);
    const orchestrationSnapshot = await handler({ method: "GET", path: orchestrationRunPath });
    assert.equal(orchestrationSnapshot.statusCode, 200);
    assert.deepEqual(objectBody(orchestrationSnapshot)["run"], agentRun);
    const events = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${created.task.task.id}/events?afterSequence=0`,
    });
    assert.equal(events.statusCode, 200);
    const eventsBody = objectBody(events);
    assert.ok(Array.isArray(eventsBody["events"]));
    const eventRecords = eventsBody["events"] as Array<{ eventType: string; sequence: number; payload: Record<string, unknown>; createdAt: string }>;
    assert.deepEqual(eventRecords.map((event) => event.eventType), [
      "agent.task.queued.v1",
      "agent.job.presence.changed",
      "agent.attempt.running.v1",
      "agent.job.presence.changed",
      "agent.attempt.completed.v1",
      "agent.job.presence.changed",
    ]);
    assert.deepEqual(
      eventRecords.map((event) => event.sequence),
      [...eventRecords].map((event) => event.sequence).sort((left, right) => left - right),
    );
    const donePresence = eventRecords.filter((event) => event.eventType === "agent.job.presence.changed").at(-1)!;
    const donePayload = donePresence.payload as { jobId: string; memberId: string; type: string; status: string };
    const projectedJob = await presenceHandler({
      method: "GET",
      path: `/api/boards/board-demo/presence/members/${encodeURIComponent(donePayload.memberId)}`,
    });
    assert.equal(projectedJob.statusCode, 200);
    const projectedJobs = objectBody(projectedJob)["jobs"] as Array<{ jobId: string; memberId: string; type: string; status: string; updatedAt: string }>;
    assert.deepEqual(projectedJobs.find((job) => job.jobId === created.task.task.id), {
      ...donePayload,
      updatedAt: donePresence.createdAt,
    });
    assert.ok(projectedJobs.every((job) => Object.keys(job).sort().join(",") === "jobId,memberId,status,type,updatedAt"));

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

    const staleBoardPreview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${secondCandidateSet.id}/preview`,
    });
    assert.equal(staleBoardPreview.statusCode, 200);
    assert.equal((objectBody(staleBoardPreview)["preview"] as { verdict: string }).verdict, "stale");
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
      events: 6,
      board_zero: 1,
      proposed_operations: 1,
      board_sequence: 1,
      board_transactions: 1,
      apply_records: 1,
    });
    const orchestrationPersistence = await verificationPool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM agent_orchestration_run
         WHERE project_id = 'project-demo' AND task_id = $1 AND run_id = $2) AS runs,
        (SELECT COUNT(*)::int FROM agent_orchestration_observation_revision
         WHERE project_id = 'project-demo' AND run_id = $2) AS observation_revisions,
        (SELECT COUNT(*)::int FROM content_blob_descriptor d
         WHERE d.project_id = 'project-demo'
           AND d.blob_class = 'derived'
           AND d.scope->>'outputKind' = 'agent_node_output'
           AND d.scope->>'revisionId' LIKE $3) AS node_output_descriptors,
        (SELECT COUNT(DISTINCT b.content_hash)::int
         FROM content_blob b
         JOIN content_blob_descriptor d
           ON d.project_id = b.project_id
          AND d.content_hash = b.content_hash
          AND d.blob_class = b.blob_class
         WHERE b.project_id = 'project-demo'
           AND b.blob_class = 'derived'
           AND d.scope->>'outputKind' = 'agent_node_output'
           AND d.scope->>'revisionId' LIKE $3) AS node_output_blobs`,
      [created.task.task.id, agentRun.run.runId, `agent-node-output:${agentRun.run.runId}:%`],
    );
    assert.deepEqual(orchestrationPersistence.rows[0], {
      runs: 1,
      observation_revisions: 19,
      node_output_descriptors: 9,
      node_output_blobs: 9,
    });

    const imageGraphCreated = await workflowGraphHandler({
      method: "POST",
      path: "/api/projects/project-demo/workflows",
      body: {
        blocks: [{
          blockId: "image-generate",
          kind: "image",
          label: "Editorial image",
          position: { x: 80, y: 80 },
          config: {
            mode: "generate",
            prompt: "A polished editorial AI workspace with calm blue lighting",
            sourceRevisionId: "",
            maskRevisionId: "",
            size: "1024x1024",
            quality: "medium",
            format: "png",
            crop: { enabled: false, x: 0, y: 0, width: 1024, height: 1024 },
            adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
            expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "edge", prompt: "" },
          },
        }],
        edges: [],
        idempotencyKey: "runtime-image-workflow-create",
      },
    });
    assert.equal(imageGraphCreated.statusCode, 201);
    const imageGraphId = (objectBody(imageGraphCreated)["graph"] as { graphId: string }).graphId;
    const imageRunCreated = await workflowRunHandler({
      method: "POST",
      path: `/api/projects/project-demo/workflows/${encodeURIComponent(imageGraphId)}/runs`,
      body: { idempotencyKey: "runtime-image-run" },
    });
    const completedImageRun = await waitForSucceededWorkflowRun(workflowRunHandler, workflowRunSnapshot(imageRunCreated).run.runId);
    const imageRunOutput = completedImageRun.blocks[0]?.attempts[0]?.outputs?.[0];
    assert.equal(imageRunOutput?.context.kind, "image-result");
    const durableImage = imageRunOutput?.context.value as { revisionId: string; contentUrl: string; mediaType: string; width: number; height: number };
    assert.equal(durableImage.mediaType, "image/svg+xml");
    assert.equal(durableImage.width, 1024);
    assert.equal(durableImage.height, 1024);
    const imageMetadataPath = `/api/projects/project-demo/image-assets/${encodeURIComponent(durableImage.revisionId)}`;
    const imageMetadataBeforeRestart = await workspaceHandler({ method: "GET", path: imageMetadataPath });
    const imageContentBeforeRestart = await workspaceHandler({ method: "GET", path: durableImage.contentUrl });
    assert.equal(imageMetadataBeforeRestart.statusCode, 200);
    assert.equal(imageContentBeforeRestart.statusCode, 200);
    assert.ok(Buffer.isBuffer(imageContentBeforeRestart.body));

    let shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    assert.equal(listening, false);
    assert.equal(readiness?.(), false);

    runtime = new ProductRuntime(createPostgresRuntimeComposition(config, httpFactory, runtimeOptions));
    await runtime.start();
    assert.equal(listening, true);
    assert.equal(readiness?.(), true);
    assert.ok(handler);
    assert.ok(candidateHandler);
    assert.ok(workflowGraphHandler);
    assert.ok(workflowRunHandler);
    assert.ok(workflowScheduleHandler);

    const recoveredWorkflow = await workflowGraphHandler({ method: "GET", path: workflowPath });
    assert.equal(recoveredWorkflow.statusCode, 200);
    assert.deepEqual(
      objectBody(recoveredWorkflow)["graph"],
      objectBody(workflowSaved)["graph"],
    );
    const recoveredWorkflowRun = await workflowRunHandler({ method: "GET", path: workflowRunPath });
    assert.equal(recoveredWorkflowRun.statusCode, 200);
    assert.deepEqual(workflowRunSnapshot(recoveredWorkflowRun), completedWorkflowRun);
    assert.deepEqual(
      await workflowRunHandler({ method: "GET", path: `${workflowRunPath}/events` }),
      completedWorkflowEvents,
    );
    assert.deepEqual(
      workflowRunSnapshot(await workflowRunHandler({ method: "GET", path: workflowBranchPath })),
      completedWorkflowBranch,
    );
    assert.deepEqual(await workflowRunHandler({ method: "GET", path: `${workflowBranchPath}/compare` }), {
      ...workflowBranchComparison,
      body: { ...objectBody(workflowBranchComparison), decision: objectBody(workflowBranchPromotion)["decision"] },
    });
    const recoveredScheduleHistory = await workflowScheduleHandler({ method: "GET", path: scheduleHistoryPath });
    assert.equal((objectBody(recoveredScheduleHistory)["schedule"] as { status: string }).status, "paused");
    assert.deepEqual(
      objectBody(recoveredScheduleHistory)["triggers"],
      objectBody(scheduleHistory!)["triggers"],
    );
    assert.deepEqual(await workspaceHandler({ method: "GET", path: imageMetadataPath }), imageMetadataBeforeRestart);
    assert.deepEqual(await workspaceHandler({ method: "GET", path: durableImage.contentUrl }), imageContentBeforeRestart);
    assert.deepEqual(await handler({ method: "GET", path: orchestrationListPath }), orchestrationList);
    assert.deepEqual(await handler({ method: "GET", path: orchestrationRunPath }), orchestrationSnapshot);
    assert.deepEqual(await handler({ method: "GET", path: repairArtifactPath }), repairArtifactResponse);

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
    const generateWorkspace = (request: unknown) => workspaceHandler!(request);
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
    // Human generation still requires its configured account provider, including this explicit legacy fixture.
    accountModelConnected = false;
    try { assert.equal((await workspaceHandler(generationRequest)).statusCode, 502); }
    finally { accountModelConnected = true; }
    const generated = await generateWorkspace(generationRequest);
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
    assert.deepEqual(await generateWorkspace(generationRequest), generated);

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
    const keptRevision = objectBody(kept)["draft"] as {
      revisionId: string;
      artifactId: string;
      contentHash: string;
      status: string;
      document: typeof editedDocument;
    };
    assert.equal(keptRevision.status, "kept");
    const directSaveTransaction = await verificationPool.query(
      `SELECT payload->'createdArtifactRevisionIds' AS created_artifact_revision_ids
       FROM board_transaction
       WHERE board_id = 'board-demo'
       ORDER BY board_sequence DESC
       LIMIT 1`,
    );
    assert.deepEqual(
      directSaveTransaction.rows[0]?.created_artifact_revision_ids,
      [keptRevision.revisionId],
    );

    const semanticPageId = keptRevision.document.pageOrder[0];
    assert.ok(semanticPageId);
    const semanticNode = Object.values(keptRevision.document.pages[semanticPageId]!.nodes)
      .find((node) => node.type === "text") as (typeof editedHeading & {
        id: string;
        x: number;
        y: number;
      }) | undefined;
    assert.ok(semanticNode);
    const semanticBaseNodes = structuredClone(keptRevision.document.pages[semanticPageId]!.nodes) as Record<
      string,
      { id: string; x: number; y: number; type: string; text?: string }
    >;
    const semanticBoardHead = await verificationPool.query(
      "SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo'",
    );
    const semanticBaseBoardSequence = semanticBoardHead.rows[0]?.current_sequence as number;
    const semanticTask = taskAttemptBody(await handler({
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "prototype-edit",
        structuredIntent: {
          goal: "Move only the selected semantic heading",
          scope: "selection",
          artifactRevisionId: keptRevision.revisionId,
          pageId: semanticPageId,
          semanticObjectIds: [semanticNode.id],
        },
        selectionProjection: {
          selectedElementIds: [selectedElementId],
          selectedArtifactRevisionId: keptRevision.revisionId,
          selectedPageId: semanticPageId,
          selectedSemanticObjectIds: [semanticNode.id],
          pinnedContextRevisionId: generatedBody.contextRevisionId,
          allowedOperationTypes: ["replaceArtifactRevision"],
        },
        contextRevisionId: generatedBody.contextRevisionId,
        baseBoardRevision: semanticBaseBoardSequence,
        visibility: "private",
        idempotencyKey: "runtime-semantic-selection-task",
      },
    }));
    await waitForReadyTask(handler, semanticTask.task.task.id);
    const semanticCandidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${semanticTask.task.task.id}/candidate-sets`,
    });
    const semanticCandidate = (
      objectBody(semanticCandidateSets)["candidateSets"] as Array<{ id: string; baseBoardSequence: number }>
    )[0];
    assert.ok(semanticCandidate);
    const semanticPreview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${semanticCandidate.id}/preview`,
    });
    assert.equal(semanticPreview.statusCode, 200);
    const semanticPreviewBody = objectBody(semanticPreview) as {
      preview: { verdict: string };
      artifactDiffs: Array<{
        artifactId: string;
        baseRevisionId: string;
        proposedRevisionId: string;
        changedPageIds: string[];
        changes: Array<{
          objectId: string;
          pageId?: string;
          objectType: string;
          change: string;
          changedFields: string[];
        }>;
      }>;
      revisions: Array<{
        proposedOperations: Array<{
          type: string;
          elementId: string;
          artifactId: string;
          artifactRevisionId: string;
        }>;
        proposedArtifactRevisions: Array<{
          proposedRevisionId: string;
          artifactId: string;
          baseArtifactRevisionId: string;
          recipeKind: string;
          contentHash: string;
        }>;
        previewRefs: string[];
      }>;
    };
    assert.equal(semanticPreviewBody.preview.verdict, "clean");
    assert.deepEqual(semanticPreviewBody.revisions[0]?.previewRefs, [semanticNode.id]);
    assert.deepEqual(
      semanticPreviewBody.revisions[0]?.proposedOperations.map((operation) => operation.type),
      ["replaceArtifactRevision"],
    );
    const semanticProposal = semanticPreviewBody.revisions[0]?.proposedArtifactRevisions[0];
    assert.ok(semanticProposal);
    assert.equal(semanticProposal.baseArtifactRevisionId, keptRevision.revisionId);
    assert.equal(semanticProposal.recipeKind, "prototype_document");
    assert.deepEqual(semanticPreviewBody.artifactDiffs, [{
      artifactId: keptRevision.artifactId,
      baseRevisionId: keptRevision.revisionId,
      proposedRevisionId: semanticProposal.proposedRevisionId,
      changedPageIds: [semanticPageId],
      changes: [{
        objectId: semanticNode.id,
        pageId: semanticPageId,
        objectType: "node",
        change: "modified",
        changedFields: ["x", "y"],
      }],
    }]);
    const semanticApply = await candidateHandler({
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${semanticCandidate.id}/apply`,
      body: {
        idempotencyKey: "runtime-semantic-selection-apply",
        expectedBaseBoardSequence: semanticBaseBoardSequence,
      },
    });
    assert.equal(semanticApply.statusCode, 200);
    const semanticDurable = await verificationPool.query(
      `SELECT
         a.current_revision_id,
         r.status,
         r.document,
         b.document->'elements'->$2->>'artifactRevisionId' AS pinned_revision_id,
         t.created_artifact_revision_ids,
         d.retention->>'kind' AS retention_kind
       FROM prototype_artifact a
       JOIN prototype_artifact_revision r ON r.revision_id = a.current_revision_id
       JOIN LATERAL (
         SELECT document FROM board_snapshot WHERE board_id = $1 ORDER BY board_sequence DESC LIMIT 1
       ) b ON true
       JOIN LATERAL (
         SELECT payload->'createdArtifactRevisionIds' AS created_artifact_revision_ids
         FROM board_transaction WHERE board_id = $1 ORDER BY board_sequence DESC LIMIT 1
       ) t ON true
       JOIN content_blob_descriptor d
         ON d.project_id = a.project_id
        AND d.content_hash = r.content_hash
        AND d.blob_class = 'derived'
       WHERE a.artifact_id = $3`,
      ["board-demo", selectedElementId, keptRevision.artifactId],
    );
    assert.equal(semanticDurable.rows[0]?.current_revision_id, semanticProposal.proposedRevisionId);
    assert.equal(semanticDurable.rows[0]?.status, "kept");
    assert.equal(semanticDurable.rows[0]?.pinned_revision_id, semanticProposal.proposedRevisionId);
    assert.deepEqual(semanticDurable.rows[0]?.created_artifact_revision_ids, [semanticProposal.proposedRevisionId]);
    assert.equal(semanticDurable.rows[0]?.retention_kind, "referenced");
    const semanticDocument = semanticDurable.rows[0]?.document as typeof keptRevision.document;
    const semanticNodes = semanticDocument.pages[semanticPageId]!.nodes as typeof semanticBaseNodes;
    assert.equal(semanticNodes[semanticNode.id]?.x, semanticNode.x + 24);
    assert.equal(semanticNodes[semanticNode.id]?.y, semanticNode.y + 16);
    for (const [nodeId, node] of Object.entries(semanticBaseNodes)) {
      if (nodeId !== semanticNode.id) assert.deepEqual(semanticNodes[nodeId], node);
    }

    const pageTask = taskAttemptBody(await handler({
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "prototype-edit",
        structuredIntent: { goal: "Refine only the selected page", scope: "page" },
        selectionProjection: {
          selectedElementIds: [selectedElementId],
          selectedArtifactRevisionId: semanticProposal.proposedRevisionId,
          selectedPageId: semanticPageId,
          selectedSemanticObjectIds: [],
          pinnedContextRevisionId: generatedBody.contextRevisionId,
          allowedOperationTypes: ["replaceArtifactRevision"],
        },
        contextRevisionId: generatedBody.contextRevisionId,
        baseBoardRevision: semanticBaseBoardSequence + 1,
        visibility: "private",
        idempotencyKey: "runtime-semantic-page-task",
      },
    }));
    await waitForReadyTask(handler, pageTask.task.task.id);
    const pageCandidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${pageTask.task.task.id}/candidate-sets`,
    });
    const pageCandidate = (objectBody(pageCandidateSets)["candidateSets"] as Array<{ id: string }>)[0];
    assert.ok(pageCandidate);
    const pagePreview = objectBody(await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${pageCandidate.id}/preview`,
    })) as { preview: { verdict: string }; revisions: Array<{ previewRefs: string[] }> };
    assert.equal(pagePreview.preview.verdict, "clean");
    assert.deepEqual(pagePreview.revisions[0]?.previewRefs, [semanticPageId]);

    const staleTask = taskAttemptBody(await handler({
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "prototype-edit",
        structuredIntent: { goal: "Prepare a stale semantic edit", scope: "selection" },
        selectionProjection: {
          selectedElementIds: [selectedElementId],
          selectedArtifactRevisionId: semanticProposal.proposedRevisionId,
          selectedPageId: semanticPageId,
          selectedSemanticObjectIds: [semanticNode.id],
          pinnedContextRevisionId: generatedBody.contextRevisionId,
          allowedOperationTypes: ["replaceArtifactRevision"],
        },
        contextRevisionId: generatedBody.contextRevisionId,
        baseBoardRevision: semanticBaseBoardSequence + 1,
        visibility: "private",
        idempotencyKey: "runtime-stale-semantic-task",
      },
    }));
    await waitForReadyTask(handler, staleTask.task.task.id);
    const staleCandidateSets = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${staleTask.task.task.id}/candidate-sets`,
    });
    const staleCandidate = (objectBody(staleCandidateSets)["candidateSets"] as Array<{ id: string }>)[0];
    assert.ok(staleCandidate);
    const stalePreparedPreview = objectBody(await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${staleCandidate.id}/preview`,
    })) as { revisions: Array<{ proposedArtifactRevisions: Array<{ proposedRevisionId: string }> }> };
    const staleProposedRevisionId = stalePreparedPreview.revisions[0]!.proposedArtifactRevisions[0]!.proposedRevisionId;
    const driftRevisionId = "artifact-drift-revision";
    const driftDocument = structuredClone(semanticDocument);
    const driftDocumentRecord = driftDocument as typeof driftDocument & { name: string };
    driftDocumentRecord.name = `${driftDocumentRecord.name} drift`;
    await verificationPool.query("BEGIN");
    try {
      await verificationPool.query(
        `INSERT INTO prototype_artifact_revision
           (revision_id, artifact_id, project_id, revision_number, parent_revision_id, status, document, content_hash, created_by, created_at)
         VALUES ($1, $2, 'project-demo', 4, $3, 'draft', $4::jsonb, 'artifact-drift-hash', 'human-demo', NOW())`,
        [driftRevisionId, keptRevision.artifactId, semanticProposal.proposedRevisionId, JSON.stringify(driftDocument)],
      );
      await verificationPool.query(
        "UPDATE prototype_artifact SET current_revision_id = $2 WHERE artifact_id = $1",
        [keptRevision.artifactId, driftRevisionId],
      );
      await verificationPool.query("COMMIT");
    } catch (error) {
      await verificationPool.query("ROLLBACK");
      throw error;
    }
    const staleArtifactPreview = await candidateHandler({
      method: "GET",
      path: `/api/boards/board-demo/candidate-sets/${staleCandidate.id}/preview`,
    });
    assert.equal(staleArtifactPreview.statusCode, 200);
    assert.equal((objectBody(staleArtifactPreview)["preview"] as { verdict: string }).verdict, "stale");
    const staleApply = await candidateHandler({
      method: "POST",
      path: `/api/boards/board-demo/candidate-sets/${staleCandidate.id}/apply`,
      body: {
        idempotencyKey: "runtime-stale-semantic-apply",
        expectedBaseBoardSequence: semanticBaseBoardSequence + 1,
      },
    });
    assert.equal(staleApply.statusCode, 409);
    const absentMaterialization = await verificationPool.query(
      "SELECT COUNT(*)::int AS count FROM prototype_artifact_revision WHERE revision_id = $1",
      [staleProposedRevisionId],
    );
    assert.equal(absentMaterialization.rows[0]?.count, 0);
    await verificationPool.query("BEGIN");
    try {
      await verificationPool.query(
        "UPDATE prototype_artifact SET current_revision_id = $2 WHERE artifact_id = $1",
        [keptRevision.artifactId, semanticProposal.proposedRevisionId],
      );
      await verificationPool.query(
        "DELETE FROM prototype_artifact_revision WHERE revision_id = $1",
        [driftRevisionId],
      );
      await verificationPool.query("COMMIT");
    } catch (error) {
      await verificationPool.query("ROLLBACK");
      throw error;
    }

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
      kept_revisions: 2,
      board_sequence: 6,
    });

    shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    runtime = new ProductRuntime(createPostgresRuntimeComposition(config, httpFactory, runtimeOptions));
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
    assert.deepEqual(versions.map((version) => version.revisionNumber), [1, 2, 3]);
    assert.equal(versions[0]?.status, "draft");
    assert.equal(versions[1]?.status, "kept");
    assert.equal(versions[2]?.status, "kept");
    assert.ok(versions[1]?.parentRevisionId);
    assert.equal(versions[2]?.parentRevisionId, keptRevision.revisionId);

    const diagramGeneration = await generateWorkspace({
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
      revision: { revisionId: string; document: { kind: string; name: string } };
    }>)[0];
    assert.ok(diagramDraft);
    assert.equal(diagramDraft.revision.document.kind, "diagram");
    const exportBase = `/api/projects/project-demo/artifacts/${encodeURIComponent(diagramDraft.artifact.artifactId)}/revisions/${encodeURIComponent(diagramDraft.revision.revisionId)}`;
    const svgExport = await workspaceHandler({ method: "GET", path: `${exportBase}/export.svg` });
    assert.equal(svgExport.statusCode, 200);
    assert.match(objectBody(svgExport)["content"] as string, /^<svg /);
    const pngExport = await workspaceHandler({ method: "GET", path: `${exportBase}/export.png` });
    // This database-only fixture has no Browser runner. Pixel exports fail visibly
    // instead of returning the old rectangle-only PNG that omitted all text.
    assert.equal(pngExport.statusCode, 503);
    assert.equal((objectBody(pngExport)["rejection"] as { code: string }).code, "diagram_renderer_unavailable");

    const editedDiagram = await workspaceHandler({
      method: "POST",
      path: `/api/projects/project-demo/drafts/${encodeURIComponent(diagramDraft.revision.revisionId)}/save`,
      body: { document: { ...diagramDraft.revision.document, name: "Edited checkout sequence" } },
    });
    assert.equal(editedDiagram.statusCode, 200);
    const editedDiagramRevisionId = (objectBody(editedDiagram)["draft"] as { revisionId: string }).revisionId;
    const restoreDiagramRequest = {
      method: "POST",
      path: `/api/projects/project-demo/artifacts/${encodeURIComponent(diagramDraft.artifact.artifactId)}/revisions/${encodeURIComponent(diagramDraft.revision.revisionId)}/restore`,
      body: { expectedCurrentRevisionId: editedDiagramRevisionId },
    };
    const restoredDiagram = await workspaceHandler(restoreDiagramRequest);
    assert.equal(restoredDiagram.statusCode, 200);
    const restoredDiagramRevision = objectBody(restoredDiagram)["revision"] as {
      revisionId: string;
      revisionNumber: number;
      parentRevisionId: string;
      restoredFromRevisionId: string;
      status: string;
      document: { name: string };
    };
    const restoredDiagramRevisionId = restoredDiagramRevision.revisionId;
    assert.equal(restoredDiagramRevision.revisionNumber, 3);
    assert.equal(restoredDiagramRevision.parentRevisionId, editedDiagramRevisionId);
    assert.equal(restoredDiagramRevision.restoredFromRevisionId, diagramDraft.revision.revisionId);
    assert.equal(restoredDiagramRevision.status, "kept");
    assert.deepEqual(restoredDiagramRevision.document, diagramDraft.revision.document);
    const restoreCounts = await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM prototype_artifact_revision WHERE artifact_id = $1) AS revisions,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions`,
      [diagramDraft.artifact.artifactId],
    );
    const replayedDiagramRestore = await workspaceHandler(restoreDiagramRequest);
    assert.equal(replayedDiagramRestore.statusCode, 200);
    assert.equal(objectBody(replayedDiagramRestore)["replayed"], true);
    assert.deepEqual((await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM prototype_artifact_revision WHERE artifact_id = $1) AS revisions,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions`,
      [diagramDraft.artifact.artifactId],
    )).rows[0], restoreCounts.rows[0]);
    const durableRestore = await verificationPool.query(
      `SELECT revision_number::int, parent_revision_id, restored_from_revision_id, content_hash
         FROM prototype_artifact_revision WHERE artifact_id = $1 ORDER BY revision_number`,
      [diagramDraft.artifact.artifactId],
    );
    assert.deepEqual(durableRestore.rows.map((row) => ({
      revisionNumber: row.revision_number,
      parentRevisionId: row.parent_revision_id ?? undefined,
      restoredFromRevisionId: row.restored_from_revision_id ?? undefined,
    })), [
      { revisionNumber: 1, parentRevisionId: undefined, restoredFromRevisionId: undefined },
      { revisionNumber: 2, parentRevisionId: diagramDraft.revision.revisionId, restoredFromRevisionId: undefined },
      { revisionNumber: 3, parentRevisionId: editedDiagramRevisionId, restoredFromRevisionId: diagramDraft.revision.revisionId },
    ]);
    assert.equal(durableRestore.rows[0]?.content_hash, durableRestore.rows[2]?.content_hash);
    assert.notEqual(durableRestore.rows[1]?.content_hash, durableRestore.rows[2]?.content_hash);

    const workspaceBeforeContextSave = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(workspaceBeforeContextSave.statusCode, 200);
    const boardBeforeContextSave = objectBody(workspaceBeforeContextSave)["board"] as {
      boardRevision: number;
      contextRevisionId: string;
    };
    assert.equal(boardBeforeContextSave.contextRevisionId, initialContext.id);
    const contextCountsBefore = await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM project_context_revision WHERE project_id = 'project-demo') AS revisions,
         (SELECT COUNT(*)::int FROM project_context_save_idempotency WHERE project_id = 'project-demo') AS saves,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions`,
    );
    const contextSaveRequest = {
      method: "POST",
      path: contextPath,
      body: {
        expectedRevisionNumber: initialContext.revisionNumber,
        expectedBoardRevision: boardBeforeContextSave.boardRevision,
        idempotencyKey: "runtime-project-context-save",
        projectGoals: ["Build a trustworthy AI-native spatial workspace"],
        targetAudiences: ["Product teams", "Research teams"],
        brandVoice: ["Clear", "Direct", "Evidence-led"],
        semanticRationale: [{
          id: "context-rationale-workflow",
          topic: "Workflow",
          rationale: "Keep dependencies and review state visible",
          sourceRefs: ["runtime-contract"],
        }],
        accessibilityPolicy: {
          minimumContrastRatio: 4.5,
          requireKeyboardNavigation: true,
          respectReducedMotion: true,
          minimumTargetSizePx: 44,
          requireAltText: true,
        },
        forbiddenPatterns: ["Dark patterns", "Unreviewed Agent writes"],
      },
    };
    const contextSaved = await workspaceHandler(contextSaveRequest);
    assert.equal(contextSaved.statusCode, 200);
    const savedContext = objectBody(contextSaved)["context"] as {
      id: string;
      projectId: string;
      revisionNumber: number;
      parentRevisionId?: string;
    };
    const contextBoardTransaction = objectBody(contextSaved)["boardTransaction"] as {
      transactionId: string;
      beforeBoardRevision: number;
      afterBoardRevision: number;
      operations: Array<{ type: string; contextRevisionId: string }>;
    };
    assert.equal(savedContext.projectId, "project-demo");
    assert.equal(savedContext.revisionNumber, 2);
    assert.equal(savedContext.parentRevisionId, initialContext.id);
    assert.equal(contextBoardTransaction.beforeBoardRevision, boardBeforeContextSave.boardRevision);
    assert.equal(contextBoardTransaction.afterBoardRevision, boardBeforeContextSave.boardRevision + 1);
    assert.deepEqual(contextBoardTransaction.operations, [{
      operationId: `set-board-context:${savedContext.id}`,
      schemaVersion: 1,
      type: "setBoardContext",
      contextRevisionId: savedContext.id,
    }]);
    assert.deepEqual(await workspaceHandler(contextSaveRequest), contextSaved);
    const contextCountsAfter = await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM project_context_revision WHERE project_id = 'project-demo') AS revisions,
         (SELECT COUNT(*)::int FROM project_context_save_idempotency WHERE project_id = 'project-demo') AS saves,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions,
         (SELECT current_revision_id FROM project_context_head WHERE project_id = 'project-demo') AS context_head,
         (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence,
         (SELECT document->>'contextRevisionId' FROM board_snapshot
          WHERE board_id = 'board-demo' ORDER BY board_sequence DESC LIMIT 1) AS board_context`,
    );
    assert.deepEqual(contextCountsAfter.rows[0], {
      revisions: Number(contextCountsBefore.rows[0]?.revisions) + 1,
      saves: Number(contextCountsBefore.rows[0]?.saves) + 1,
      transactions: Number(contextCountsBefore.rows[0]?.transactions) + 1,
      context_head: savedContext.id,
      board_sequence: contextBoardTransaction.afterBoardRevision,
      board_context: savedContext.id,
    });

    const staleBoardSave = structuredClone(contextSaveRequest);
    staleBoardSave.body.expectedRevisionNumber = savedContext.revisionNumber;
    staleBoardSave.body.idempotencyKey = "runtime-project-context-stale-board";
    staleBoardSave.body.projectGoals = ["This successor must roll back"];
    const staleBoardResponse = await workspaceHandler(staleBoardSave);
    assert.equal(staleBoardResponse.statusCode, 409);
    assert.equal(
      (objectBody(staleBoardResponse)["rejection"] as { code: string }).code,
      "project_context_board_conflict",
    );
    const staleContextSave = structuredClone(contextSaveRequest);
    staleContextSave.body.expectedRevisionNumber = 0;
    staleContextSave.body.expectedBoardRevision = contextBoardTransaction.afterBoardRevision;
    staleContextSave.body.idempotencyKey = "runtime-project-context-stale-context";
    const staleContextResponse = await workspaceHandler(staleContextSave);
    assert.equal(staleContextResponse.statusCode, 409);
    assert.equal(
      (objectBody(staleContextResponse)["rejection"] as { code: string }).code,
      "project_context_changed",
    );
    const contextCountsAfterConflicts = await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM project_context_revision WHERE project_id = 'project-demo') AS revisions,
         (SELECT COUNT(*)::int FROM project_context_save_idempotency WHERE project_id = 'project-demo') AS saves,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions,
         (SELECT current_revision_id FROM project_context_head WHERE project_id = 'project-demo') AS context_head,
         (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence`,
    );
    assert.deepEqual(contextCountsAfterConflicts.rows[0], {
      revisions: contextCountsAfter.rows[0]?.revisions,
      saves: contextCountsAfter.rows[0]?.saves,
      transactions: contextCountsAfter.rows[0]?.transactions,
      context_head: savedContext.id,
      board_sequence: contextBoardTransaction.afterBoardRevision,
    });

    const contextBoundWorkspace = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    const contextBoundBoard = objectBody(contextBoundWorkspace)["board"] as {
      boardRevision: number;
      contextRevisionId: string;
    };
    const referencePrototype = (objectBody(contextBoundWorkspace)["prototypes"] as Array<{
      elementId: string;
      artifactRevisionId: string;
      revision: { artifactId: string; revisionId: string };
    }>).find((prototype) => prototype.revision.artifactId === generatedDraft.artifact.artifactId);
    assert.ok(referencePrototype);
    assert.equal(contextBoundBoard.contextRevisionId, savedContext.id);
    const referencedGeneration = await generateWorkspace({
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-context-bound-generation",
        intent: "Create a companion informed by the pinned workspace",
        kind: "web",
        scope: "project",
        anchor: { x: 1_120, y: 180 },
        contextRevisionId: savedContext.id,
        artifactReferences: [{
          label: "Operations workspace",
          boardElementId: referencePrototype.elementId,
          artifactRevisionId: referencePrototype.artifactRevisionId,
        }],
      },
    });
    assert.equal(referencedGeneration.statusCode, 201);
    assert.equal(
      (objectBody(referencedGeneration) as { contextRevisionId: string }).contextRevisionId,
      savedContext.id,
    );
    const noOrphanCounts = await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM prototype_artifact_revision WHERE project_id = 'project-demo') AS artifact_revisions,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions,
         (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence`,
    );
    const staleReferenceGeneration = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-stale-reference-generation",
        intent: "This must fail before provider execution",
        kind: "web",
        scope: "project",
        anchor: { x: 1_420, y: 180 },
        contextRevisionId: savedContext.id,
        artifactReferences: [{
          label: "Stale workspace",
          boardElementId: referencePrototype.elementId,
          artifactRevisionId: generatedDraft.draftId,
        }],
      },
    });
    assert.equal(staleReferenceGeneration.statusCode, 409);
    assert.equal(
      (objectBody(staleReferenceGeneration)["rejection"] as { code: string }).code,
      "generation_reference_changed",
    );
    const staleMemoryGeneration = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-stale-memory-generation",
        intent: "This stale Memory pin must fail",
        kind: "web",
        scope: "project",
        anchor: { x: 1_420, y: 480 },
        contextRevisionId: initialContext.id,
        artifactReferences: [],
      },
    });
    assert.equal(staleMemoryGeneration.statusCode, 409);
    assert.deepEqual((await verificationPool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM prototype_artifact_revision WHERE project_id = 'project-demo') AS artifact_revisions,
         (SELECT COUNT(*)::int FROM board_transaction WHERE board_id = 'board-demo') AS transactions,
         (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-demo') AS board_sequence`,
    )).rows[0], noOrphanCounts.rows[0]);

    const referencedWorkspace = await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" });
    const referencedBoard = objectBody(referencedWorkspace)["board"] as { boardRevision: number; contextRevisionId: string };
    const referencedAgentTask = taskAttemptBody(await handler({
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: {
          goal: "Move the selected workspace with pinned reference context",
          scope: "prototype",
          artifactReferences: [{
            label: "Operations workspace",
            boardElementId: referencePrototype.elementId,
            artifactRevisionId: referencePrototype.artifactRevisionId,
          }],
        },
        selectionProjection: {
          selectedElementIds: [referencePrototype.elementId],
          pinnedContextRevisionId: savedContext.id,
          allowedOperationTypes: ["transformElements"],
        },
        contextRevisionId: savedContext.id,
        baseBoardRevision: referencedBoard.boardRevision,
        visibility: "private",
        idempotencyKey: "runtime-context-bound-agent-task",
      },
    }));
    await waitForReadyTask(handler, referencedAgentTask.task.task.id);
    const staleReferenceAgentTask = taskAttemptBody(await handler({
      method: "POST",
      path: "/api/boards/board-demo/agent-tasks",
      body: {
        capability: "layout",
        structuredIntent: {
          goal: "This stale Agent reference must fail",
          scope: "prototype",
          artifactReferences: [{
            label: "Stale operations workspace",
            boardElementId: referencePrototype.elementId,
            artifactRevisionId: generatedDraft.draftId,
          }],
        },
        selectionProjection: {
          selectedElementIds: [referencePrototype.elementId],
          pinnedContextRevisionId: savedContext.id,
          allowedOperationTypes: ["transformElements"],
        },
        contextRevisionId: savedContext.id,
        baseBoardRevision: referencedBoard.boardRevision,
        visibility: "private",
        idempotencyKey: "runtime-stale-reference-agent-task",
      },
    }));
    const failedServiceTask = await waitForFailedTask(handler, staleReferenceAgentTask.task.task.id);
    assert.equal(failedServiceTask.task.task.requestedByActorId, undefined);
    const accountLookupsBeforeRetry = [accountRouteLookups, accountProviderLookups];
    const deniedServiceRetry = await handler({
      method: "POST",
      path: `/api/boards/board-demo/agent-tasks/${staleReferenceAgentTask.task.task.id}/retry`,
      body: { expectedVersion: failedServiceTask.task.version },
    }, googlePrincipal);
    assert.equal(deniedServiceRetry.statusCode, 404);
    assert.equal((objectBody(deniedServiceRetry)["rejection"] as { code: string }).code, "agent_task_not_found");
    assert.deepEqual([accountRouteLookups, accountProviderLookups], accountLookupsBeforeRetry);
    assert.deepEqual(taskAttemptBody(await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${staleReferenceAgentTask.task.task.id}`,
    })), failedServiceTask, "Denied retries do not enqueue a new attempt for the shared service worker.");
    const staleAgentCandidates = await handler({
      method: "GET",
      path: `/api/boards/board-demo/agent-tasks/${staleReferenceAgentTask.task.task.id}/candidate-sets`,
    });
    assert.deepEqual(objectBody(staleAgentCandidates)["candidateSets"], []);

    const modelVariantGeneration = await generateWorkspace({
      method: "POST",
      path: "/api/projects/project-demo/generations",
      body: {
        idempotencyKey: "runtime-cross-model-variant",
        intent: "Create a second independent operations direction",
        kind: "mobile",
        scope: "prototype",
        anchor: { x: 1_520, y: 120 },
        contextRevisionId: savedContext.id,
        artifactReferences: [],
        modelId: "deterministic-fake-v2",
        variantBaseRevisionId: referencePrototype.artifactRevisionId,
      },
    });
    assert.equal(modelVariantGeneration.statusCode, 201);
    const modelVariantRevision = (objectBody(modelVariantGeneration)["drafts"] as Array<{
      revision: {
        revisionId: string;
        variant: { branchId: string; baseArtifactRevisionId: string; modelRoute: { modelId: string } };
      };
    }>)[0]!.revision;
    assert.equal(modelVariantRevision.variant.baseArtifactRevisionId, referencePrototype.artifactRevisionId);
    assert.equal(modelVariantRevision.variant.modelRoute.modelId, "deterministic-fake-v2");
    const storedVariant = await verificationPool.query(
      "SELECT variant_lineage FROM prototype_artifact_revision WHERE revision_id = $1",
      [modelVariantRevision.revisionId],
    );
    assert.deepEqual(storedVariant.rows[0]?.["variant_lineage"], modelVariantRevision.variant);

    const organizationWorkspace = await workspaceHandler({ method: "GET", path: "/api/projects/project-demo/workspace" });
    const organizationBoardRevision = (objectBody(organizationWorkspace)["board"] as { boardRevision: number }).boardRevision;
    const frameCreated = await workspaceHandler({
      method: "POST",
      path: "/api/projects/project-demo/canvas-organization",
      body: {
        action: "create_frame",
        idempotencyKey: "runtime-frame-reference",
        expectedBoardRevision: organizationBoardRevision,
        clientTimestamp: "2026-07-31T12:20:00.000Z",
        name: "Reference evidence",
        frame: { x: 80, y: 60, width: 520, height: 980 },
        children: [{ elementId: referencePrototype.elementId, x: 40, y: 72 }],
      },
    });
    assert.equal(frameCreated.statusCode, 200);
    const frameId = (objectBody(frameCreated)["organization"] as { frameId: string }).frameId;
    const collapseFrameRequest = {
      method: "POST",
      path: "/api/projects/project-demo/canvas-organization",
      body: {
        action: "update_frame",
        idempotencyKey: "runtime-frame-collapse",
        expectedBoardRevision: organizationBoardRevision + 1,
        clientTimestamp: "2026-07-31T12:20:01.000Z",
        frameId,
        fields: { collapsed: true, bookmarked: true },
      },
    };
    const frameCollapsed = await workspaceHandler(collapseFrameRequest);
    assert.equal(frameCollapsed.statusCode, 200);
    assert.deepEqual(await workspaceHandler(collapseFrameRequest), frameCollapsed);
    const collapsedWorkspace = objectBody(frameCollapsed) as {
      frames: Array<{ elementId: string; collapsed: boolean; bookmarked: boolean }>;
      prototypes: Array<{ elementId: string; parentId?: string }>;
    };
    assert.deepEqual(collapsedWorkspace.frames.find((frame) => frame.elementId === frameId), {
      elementId: frameId,
      name: "Reference evidence",
      transform: { x: 80, y: 60, scaleX: 1, scaleY: 1, rotation: 0 },
      width: 520,
      height: 980,
      locked: false,
      collapsed: true,
      bookmarked: true,
      childElementIds: [referencePrototype.elementId],
    });
    assert.equal(collapsedWorkspace.prototypes.find((prototype) => prototype.elementId === referencePrototype.elementId)?.parentId, frameId);

    const noteRequest = {
      method: "POST",
      path: "/api/projects/project-demo/research-sources",
      body: {
        kind: "note",
        title: "Runtime restart evidence",
        text: "Hash-addressed research survives a forced runtime restart and remains searchable.",
        idempotencyKey: "runtime-research-note",
      },
    };
    const noteCreated = await workspaceHandler(noteRequest);
    assert.equal(noteCreated.statusCode, 201);
    assert.deepEqual(await workspaceHandler(noteRequest), noteCreated);
    const noteSourceId = (objectBody(noteCreated)["source"] as { id: string }).id;
    const noteSearch = objectBody(await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/research-sources?query=runtime+restart",
    }))["sources"] as Array<{ source: { id: string }; rank: number }>;
    assert.equal(noteSearch[0]?.source.id, noteSourceId);
    assert.ok((noteSearch[0]?.rank ?? 0) > 0);
    assert.equal(
      objectBody(await workspaceHandler({ method: "GET", path: `/api/projects/project-demo/research-sources/${encodeURIComponent(noteSourceId)}` }))["text"],
      noteRequest.body.text,
    );

    const fileText = "# Runtime file evidence\n\nExact UTF-8 bytes survive restart and remain searchable.";
    const fileRequest = {
      method: "POST",
      path: "/api/projects/project-demo/research-sources",
      body: {
        kind: "file",
        fileName: "runtime-evidence.md",
        mediaType: "text/markdown",
        contentBase64: Buffer.from(fileText, "utf8").toString("base64"),
        idempotencyKey: "runtime-research-file",
      },
    };
    const fileCreated = await workspaceHandler(fileRequest);
    assert.equal(fileCreated.statusCode, 201);
    assert.deepEqual(await workspaceHandler(fileRequest), fileCreated);
    const fileSourceId = (objectBody(fileCreated)["source"] as { id: string }).id;
    const fileSearch = objectBody(await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/research-sources?query=exact+bytes",
    }))["sources"] as Array<{ source: { id: string }; revision: { fileName?: string } }>;
    assert.equal(fileSearch[0]?.source.id, fileSourceId);
    assert.equal(fileSearch[0]?.revision.fileName, "runtime-evidence.md");
    assert.equal(
      objectBody(await workspaceHandler({ method: "GET", path: `/api/projects/project-demo/research-sources/${encodeURIComponent(fileSourceId)}` }))["contentBase64"],
      fileRequest.body.contentBase64,
    );

    const webRequest = {
      method: "POST",
      path: "/api/projects/project-demo/research-sources",
      body: {
        kind: "web_page",
        url: "https://docs.example.com/start",
        idempotencyKey: "runtime-research-web",
      },
    };
    const webCreated = await workspaceHandler(webRequest);
    assert.equal(webCreated.statusCode, 201);
    assert.deepEqual(await workspaceHandler(webRequest), webCreated);
    const webSourceId = (objectBody(webCreated)["source"] as { id: string }).id;
    const webSearch = objectBody(await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/research-sources?query=url+provenance",
    }))["sources"] as Array<{ source: { id: string }; revision: { resolvedUrl?: string } }>;
    assert.equal(webSearch[0]?.source.id, webSourceId);
    assert.equal(webSearch[0]?.revision.resolvedUrl, "https://www.example.com/guide");
    assert.equal(
      objectBody(await workspaceHandler({ method: "GET", path: `/api/projects/project-demo/research-sources/${encodeURIComponent(webSourceId)}` }))["contentBase64"],
      Buffer.from(webPageHtml).toString("base64"),
    );
    const youtubeCreated = await workspaceHandler({ method: "POST", path: "/api/projects/project-demo/research-sources", body: { kind: "youtube_transcript", url: "https://youtu.be/abcdefghijk", language: "en", idempotencyKey: "runtime-youtube" } });
    assert.equal(youtubeCreated.statusCode, 201);
    const youtubeSourceId = (objectBody(youtubeCreated)["source"] as { id: string }).id;
    assert.equal((objectBody(youtubeCreated)["revision"] as { videoId: string }).videoId, "abcdefghijk");
    const folderRequest = {
      method: "POST",
      path: "/api/projects/project-demo/research-folders",
      body: {
        name: "Runtime evidence",
        idempotencyKey: "runtime-folder",
        files: [
          {
            fileName: "a.md",
            mediaType: "text/markdown",
            contentBase64: Buffer.from("alpha durable").toString("base64"),
          },
          {
            fileName: "b.txt",
            mediaType: "text/plain",
            contentBase64: Buffer.from("beta restart").toString("base64"),
          },
        ],
      },
    };
    const folderCreated = await workspaceHandler(folderRequest);
    assert.equal(folderCreated.statusCode, 201);
    assert.deepEqual(await workspaceHandler(folderRequest), folderCreated);
    const folderId = (objectBody(folderCreated)["folder"] as { id: string }).id;
    const folderRevisionId = (objectBody(folderCreated)["revision"] as { id: string; members: unknown[] }).id;
    assert.equal((objectBody(folderCreated)["revision"] as { members: unknown[] }).members.length, 2);
    const synthesisRequest = {
      method: "POST",
      path: `/api/projects/project-demo/research-folders/${encodeURIComponent(folderId)}/syntheses`,
      body: {
        expectedFolderRevisionId: folderRevisionId,
        title: "Runtime evidence synthesis",
        instructions: "Retain restart evidence",
        idempotencyKey: "runtime-folder-synthesis",
      },
    };
    const synthesisCreated = await workspaceHandler(synthesisRequest);
    assert.equal(synthesisCreated.statusCode, 201);
    assert.deepEqual(await workspaceHandler(synthesisRequest), synthesisCreated);
    assert.equal((objectBody(synthesisCreated)["analyses"] as unknown[]).length, 2);
    assert.match(String(objectBody(synthesisCreated)["text"]), /alpha durable/u);
    const synthesisId = (objectBody(synthesisCreated)["source"] as { id: string }).id;

    shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    runtime = new ProductRuntime(createPostgresRuntimeComposition(config, httpFactory, runtimeOptions));
    await runtime.start();
    assert.ok(workspaceHandler);
    assert.ok(authStore);
    assert.equal(
      (await authStore.getSession(sessionHash, "2026-08-02T00:00:00.000Z"))?.actorId,
      googlePrincipal.actorId,
    );
    await authStore.revokeSession(sessionHash);
    assert.equal(await authStore.getSession(sessionHash, "2026-08-02T00:00:00.000Z"), undefined);
    assert.deepEqual(
      objectBody(await workspaceHandler({ method: "GET", path: contextPath }))["context"],
      objectBody(contextSaved)["context"],
    );
    const workspaceAfterContextRestart = await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/workspace",
    });
    assert.equal(
      (objectBody(workspaceAfterContextRestart)["board"] as { contextRevisionId: string }).contextRevisionId,
      savedContext.id,
    );
    const recoveredVariant = (objectBody(workspaceAfterContextRestart)["prototypes"] as Array<{
      revision: { revisionId: string; variant?: { branchId: string; modelRoute: { modelId: string } } };
    }>).find((prototype) => prototype.revision.revisionId === modelVariantRevision.revisionId);
    assert.equal(recoveredVariant?.revision.variant?.branchId, modelVariantRevision.variant.branchId);
    assert.equal(recoveredVariant?.revision.variant?.modelRoute.modelId, "deterministic-fake-v2");
    const recoveredRestore = (objectBody(workspaceAfterContextRestart)["prototypes"] as Array<{
      artifactId: string;
      revision: { revisionId: string; restoredFromRevisionId?: string; document: { name: string } };
    }>).find((prototype) => prototype.artifactId === diagramDraft.artifact.artifactId);
    assert.equal(recoveredRestore?.revision.revisionId, restoredDiagramRevisionId);
    assert.equal(recoveredRestore?.revision.restoredFromRevisionId, diagramDraft.revision.revisionId);
    assert.equal(recoveredRestore?.revision.document.name, diagramDraft.revision.document.name);
    const recoveredRestoreHistory = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/artifacts/${encodeURIComponent(diagramDraft.artifact.artifactId)}/revisions`,
    }))["revisions"] as Array<{ revisionNumber: number; restoredFromRevisionId?: string }>;
    assert.deepEqual(recoveredRestoreHistory.map((revision) => ({
      revisionNumber: revision.revisionNumber,
      restoredFromRevisionId: revision.restoredFromRevisionId,
    })), [
      { revisionNumber: 1, restoredFromRevisionId: undefined },
      { revisionNumber: 2, restoredFromRevisionId: undefined },
      { revisionNumber: 3, restoredFromRevisionId: diagramDraft.revision.revisionId },
    ]);
    const recoveredFrames = objectBody(workspaceAfterContextRestart)["frames"] as Array<{ elementId: string; collapsed: boolean; bookmarked: boolean; childElementIds: string[] }>;
    assert.deepEqual(recoveredFrames.find((frame) => frame.elementId === frameId), {
      elementId: frameId,
      name: "Reference evidence",
      transform: { x: 80, y: 60, scaleX: 1, scaleY: 1, rotation: 0 },
      width: 520,
      height: 980,
      locked: false,
      collapsed: true,
      bookmarked: true,
      childElementIds: [referencePrototype.elementId],
    });
    assert.equal((objectBody(workspaceAfterContextRestart)["prototypes"] as Array<{ elementId: string; parentId?: string }>).find((prototype) => prototype.elementId === referencePrototype.elementId)?.parentId, frameId);
    const recoveredNote = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/research-sources/${encodeURIComponent(noteSourceId)}`,
    }));
    assert.equal(recoveredNote["text"], noteRequest.body.text);
    assert.match((recoveredNote["revision"] as { contentHash: string }).contentHash, /^sha256:[a-f0-9]{64}$/u);
    const recoveredFile = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/research-sources/${encodeURIComponent(fileSourceId)}`,
    }));
    assert.equal(recoveredFile["contentBase64"], fileRequest.body.contentBase64);
    assert.equal((recoveredFile["revision"] as { fileName: string }).fileName, "runtime-evidence.md");
    const recoveredWeb = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/research-sources/${encodeURIComponent(webSourceId)}`,
    }));
    assert.equal(recoveredWeb["contentBase64"], Buffer.from(webPageHtml).toString("base64"));
    assert.equal((recoveredWeb["revision"] as { requestedUrl: string }).requestedUrl, webRequest.body.url);
    const recoveredYoutube = objectBody(await workspaceHandler({ method: "GET", path: `/api/projects/project-demo/research-sources/${encodeURIComponent(youtubeSourceId)}` }));
    assert.equal((recoveredYoutube["revision"] as { transcriptLanguage: string }).transcriptLanguage, "en");
    const recoveredFolder = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/research-folders/${encodeURIComponent(folderId)}`,
    }));
    assert.equal((recoveredFolder["revision"] as { members: unknown[] }).members.length, 2);
    const recoveredSynthesis = objectBody(await workspaceHandler({
      method: "GET",
      path: `/api/projects/project-demo/research-folders/${encodeURIComponent(folderId)}/syntheses/${encodeURIComponent(synthesisId)}`,
    }));
    assert.equal((recoveredSynthesis["analyses"] as unknown[]).length, 2);
    assert.match(String(recoveredSynthesis["text"]), /beta restart/u);
    const synthesisSearch = objectBody(await workspaceHandler({
      method: "GET",
      path: "/api/projects/project-demo/research-sources?query=alpha%20durable",
    }));
    assert.ok((synthesisSearch["sources"] as Array<{ source: { id: string } }>).some((result) => result.source.id === synthesisId));

    shutdownStarted = Date.now();
    await runtime.stop();
    assert.ok(Date.now() - shutdownStarted < 5_000);
    assert.equal(listening, false);
    assert.equal(readiness?.(), false);
  } finally {
    await runtime?.stop();
    await verificationPool?.end();
    await container.stop();
    await new Promise<void>((resolve) => webhookReceiver.close(() => resolve()));
    await rm(webhookSecretDirectory, { recursive: true, force: true });
  }
});
