import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createProductServer,
  type ApiHandler,
  type ApiHandlerResponse,
  type ProductHttpBoundaryOptions,
  type ProductApiHandlers,
} from "./app";
import { createGoogleAuthService, type ProductAuthService } from "./google-auth";
import {
  createProjectApiTokenHandler,
  createUserModelConnectionHandler,
  createWorkflowGraphHandler,
  isProjectApiTokenRequest,
  isUserModelConnectionRequest,
  type GoogleAuthIdentity,
  type GoogleAuthLoginAttempt,
  type GoogleAuthSession,
  type GoogleAuthStore,
} from "@societas/product-runtime";
import { GenerationInteractionBroker } from "./generation-interactions";
import { GenerationDeploymentGate, startGenerationDeploymentControl } from "./generation-deployment";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { GenerationFailure, generationFailureDetails } from "@societas/product-runtime/generation-failure";
import { ARTIFACT_CAPABILITIES_HEADER, ARTIFACT_CAPABILITIES_MAX_BYTES } from "@societas/product-runtime/artifact-compatibility";

const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];

const generationProgress: PrototypeGenerationProgress = {
  steps: [{ id: "research", label: "Research the requested product", status: "active" }],
  sources: [{ title: "GitHub Docs", url: "https://docs.github.com/" }],
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => server.close()));
});

function createHandlers(overrides: Partial<ProductApiHandlers> = {}): ProductApiHandlers {
  const defaultHandler: ApiHandler = vi.fn(async () => ({
    statusCode: 200,
    body: { status: "ok" },
  }));

  return {
    workspace: defaultHandler,
    workflowGraph: defaultHandler,
    workflowRun: defaultHandler,
    workflowSchedule: defaultHandler,
    boardCommand: defaultHandler,
    candidateApply: defaultHandler,
    undoRedo: defaultHandler,
    presence: defaultHandler,
    agentLifecycle: defaultHandler,
    ...overrides,
  };
}

function httpBoundary(
  overrides: Partial<Omit<ProductHttpBoundaryOptions, "rateLimit">> & {
    rateLimit?: Partial<ProductHttpBoundaryOptions["rateLimit"]>;
  } = {},
): ProductHttpBoundaryOptions {
  return {
    production: false,
    trustProxyHops: 0,
    headersTimeoutMs: 15_000,
    requestTimeoutMs: 330_000,
    handlerExecutionTimeoutMs: 300_000,
    keepAliveTimeoutMs: 5_000,
    maxHeadersCount: 64,
    maxRequestsPerSocket: 100,
    ...overrides,
    rateLimit: {
      windowMs: 60_000,
      authMax: 30,
      readMax: 600,
      writeMax: 120,
      maxEntries: 10_000,
      ...overrides.rateLimit,
    },
  };
}

function authService(input: {
  cookieIdentity?: Awaited<ReturnType<ProductAuthService["authenticate"]>>;
  apiIdentity?: Awaited<ReturnType<ProductAuthService["authenticateApiToken"]>>;
  googleAccessIdentity?: Awaited<ReturnType<NonNullable<ProductAuthService["authenticateGoogleAccessToken"]>>>;
} = {}): ProductAuthService {
  return {
    publicConfig: () => ({ googleEnabled: true, developmentAuth: false, accessRestricted: true }),
    authenticate: vi.fn(async () => input.cookieIdentity),
    authenticateApiToken: vi.fn(async () => input.apiIdentity),
    authenticateGoogleAccessToken: vi.fn(async (header) => header === "Bearer desktop-google-access" ? input.googleAccessIdentity : undefined),
    beginGoogleLogin: async () => { throw new Error("unused"); },
    completeGoogleLogin: async () => { throw new Error("unused"); },
    logout: async () => "",
    clearStateCookie: () => "",
  };
}

const routeCases = [
  { name: "native export create", handler: "workspace", method: "POST", url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/exports", body: { schemaVersion: 1, idempotencyKey: "export-1", format: "glb", options: {} } },
  { name: "native export status", handler: "workspace", method: "GET", url: "/api/projects/project-1/artifact-exports/export-1" },
  { name: "native export download", handler: "workspace", method: "GET", url: "/api/projects/project-1/artifact-exports/export-1/download" },
  { name: "native export cancel", handler: "workspace", method: "POST", url: "/api/projects/project-1/artifact-exports/export-1/cancel", body: { schemaVersion: 1 } },
  { name: "native export retry", handler: "workspace", method: "POST", url: "/api/projects/project-1/artifact-exports/export-1/retry", body: { schemaVersion: 1 } },
  {
    name: "Canvas history list",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/canvases",
  },
  {
    name: "create an independent Canvas",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/canvases",
    body: { canvasId: "3a44cf0d-7422-46bb-97a2-4f6e01d20350", title: "New canvas", intent: "A new brief" },
  },
  {
    name: "delete a Canvas",
    handler: "workspace",
    method: "DELETE",
    url: "/api/projects/project-1/canvases/3a44cf0d-7422-46bb-97a2-4f6e01d20350",
  },
  {
    name: "workspace access",
    handler: "workspace",
    method: "GET",
    url: "/api/workspace-access",
  },
  {
    name: "request Project access",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/access-requests",
    body: { requestedRole: "editor", idempotencyKey: "access-1" },
  },
  {
    name: "own Project access requests",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/access-requests/me",
  },
  {
    name: "all Project access requests",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/access-requests",
  },
  {
    name: "resolve Project access request",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/access-requests/request-1/resolve",
    body: { decision: "approve", role: "viewer", idempotencyKey: "resolve-1" },
  },
  {
    name: "Project members",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/members",
  },
  {
    name: "change Project member role",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/members/member-1/role",
    body: { expectedRole: "viewer", role: "editor", idempotencyKey: "role-1" },
  },
  {
    name: "remove Project member",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/members/member-1/remove",
    body: { expectedRole: "viewer", idempotencyKey: "remove-1" },
  },
  {
    name: "Project API tokens",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/api-tokens",
  },
  {
    name: "create Project API token",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/api-tokens",
    body: { name: "CI", scope: "write", expiresAt: "2026-09-01T00:00:00.000Z" },
  },
  {
    name: "revoke Project API token",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/api-tokens/token-1/revoke",
    body: { expectedStatus: "active" },
  },
  {
    name: "Canvas comments",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/comments",
  },
  {
    name: "create Canvas comment",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/comments",
    body: { anchor: { kind: "coordinate", x: 10, y: 20 }, body: "Review", idempotencyKey: "comment-1" },
  },
  {
    name: "reply to Canvas comment",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/comments/thread-1/replies",
    body: { body: "Reply", expectedStatus: "open", idempotencyKey: "reply-1" },
  },
  {
    name: "change Canvas comment status",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/comments/thread-1/status",
    body: { expectedStatus: "open", status: "resolved", idempotencyKey: "status-1" },
  },
  {
    name: "Project share links",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/share-links",
  },
  {
    name: "create Project share link",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/share-links",
    body: { target: { kind: "board_snapshot", boardId: "board-1", boardSequence: 4 }, audience: "project_members", capabilities: ["view"], expiresAt: "2026-08-08T09:00:00.000Z", idempotencyKey: "share-1" },
  },
  {
    name: "revoke Project share link",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/share-links/link-1/revoke",
    body: { expectedStatus: "active", idempotencyKey: "revoke-share-1" },
  },
  {
    name: "open Project share link",
    handler: "workspace",
    method: "GET",
    url: "/api/share-links/link-1",
  },
  {
    name: "Project member presence",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/presence?boardId=board-1&after=3&waitMs=0",
  },
  {
    name: "update Project member presence",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/presence/sessions",
    body: { boardId: "board-1", sessionId: "presence-1", sequence: 1, activity: "active", cursor: null, selection: { nodeIds: [] }, viewport: { x: 0, y: 0, zoom: 1 } },
  },
  {
    name: "leave Project member presence",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/presence/sessions/presence-1/leave",
    body: { sequence: 2 },
  },
  {
    name: "workflow list",
    handler: "workflowGraph",
    method: "GET",
    url: "/api/projects/project-1/workflows",
  },
  {
    name: "workflow create",
    handler: "workflowGraph",
    method: "POST",
    url: "/api/projects/project-1/workflows",
    body: { blocks: [], edges: [], idempotencyKey: "create-1" },
  },
  {
    name: "workflow read",
    handler: "workflowGraph",
    method: "GET",
    url: "/api/projects/project-1/workflows/workflow-1",
  },
  {
    name: "workflow save",
    handler: "workflowGraph",
    method: "POST",
    url: "/api/projects/project-1/workflows/workflow-1/save",
    body: { expectedVersion: 1, blocks: [], edges: [], idempotencyKey: "save-1" },
  },
  {
    name: "workflow run create",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflows/workflow-1/runs",
    body: { idempotencyKey: "run-1" },
  },
  {
    name: "workflow run read",
    handler: "workflowRun",
    method: "GET",
    url: "/api/projects/project-1/workflow-runs/run-1",
  },
  {
    name: "workflow schedule create",
    handler: "workflowSchedule",
    method: "POST",
    url: "/api/projects/project-1/workflows/workflow-1/schedules",
    body: { name: "Daily", cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" }, idempotencyKey: "schedule-1" },
  },
  {
    name: "workflow schedule list",
    handler: "workflowSchedule",
    method: "GET",
    url: "/api/projects/project-1/workflow-schedules?graphId=workflow-1",
  },
  {
    name: "workflow schedule history",
    handler: "workflowSchedule",
    method: "GET",
    url: "/api/projects/project-1/workflow-schedules/schedule-1/triggers",
  },
  {
    name: "workflow schedule pause",
    handler: "workflowSchedule",
    method: "POST",
    url: "/api/projects/project-1/workflow-schedules/schedule-1/pause",
    body: {},
  },
  {
    name: "workflow run events",
    handler: "workflowRun",
    method: "GET",
    url: "/api/projects/project-1/workflow-runs/run-1/events",
  },
  {
    name: "workflow run cancel",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflow-runs/run-1/cancel",
    body: { idempotencyKey: "cancel-1" },
  },
  {
    name: "workflow run retry",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflow-runs/run-1/retry",
    body: { idempotencyKey: "retry-1" },
  },
  {
    name: "workflow models",
    handler: "workflowRun",
    method: "GET",
    url: "/api/projects/project-1/workflow-models",
  },
  {
    name: "workflow branch rerun",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflow-runs/run-1/rerun",
    body: { idempotencyKey: "branch-1", rootBlockId: "block-1", rerunMode: "downstream", modelId: "model-2" },
  },
  {
    name: "workflow branch compare",
    handler: "workflowRun",
    method: "GET",
    url: "/api/projects/project-1/workflow-runs/run-1/compare",
  },
  {
    name: "workflow branch promote",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflow-runs/run-1/promote",
    body: { idempotencyKey: "promote-1" },
  },
  {
    name: "workflow branch discard",
    handler: "workflowRun",
    method: "POST",
    url: "/api/projects/project-1/workflow-runs/run-1/discard",
    body: { idempotencyKey: "discard-1" },
  },
  {
    name: "workspace read",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/workspace",
  },
  {
    name: "current Project membership",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/membership",
  },
  {
    name: "project context read",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/context",
  },
  {
    name: "project context save",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/context",
    body: { expectedRevisionNumber: 1, expectedBoardRevision: 3, idempotencyKey: "context-1" },
  },
  {
    name: "create generation",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/generations",
    body: { preset: "mobile", intent: "Design a habit tracker" },
  },
  {
    name: "resume generation",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/generations/generation-1/resume?boardId=canvas-1",
    body: {},
  },
  {
    name: "open saved native generation for manual editing",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/generations/generation-1/takeover?boardId=canvas-1",
    body: {},
  },
  {
    name: "read generation",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/generations/generation-1",
  },
  {
    name: "generation drafts",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/generations/generation-1/drafts",
  },
  {
    name: "canvas organization",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/canvas-organization",
    body: { action: "set_bookmark" },
  },
  {
    name: "placement mutation",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/placement-mutations?boardId=board-1",
    body: { operation: "remove" },
  },
  {
    name: "native artifact mutation",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/artifact-mutations?boardId=board-1",
    body: { operation: "create" },
  },
  {
    name: "native personal review read", handler: "workspace", method: "GET",
    url: "/api/projects/project-1/native-user-reviews?artifactId=poster&revisionId=r1",
  },
  {
    name: "native personal review submit", handler: "workspace", method: "POST",
    url: "/api/projects/project-1/native-user-reviews",
    body: { schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: "a".repeat(64), mutationId: "review", expectedReviewId: null, decision: "ready", note: "" },
  },
  {
    name: "App personal review read", handler: "workspace", method: "GET",
    url: "/api/projects/project-1/app-user-reviews?artifactId=app&revisionId=r1",
  },
  {
    name: "App personal review submit", handler: "workspace", method: "POST",
    url: "/api/projects/project-1/app-user-reviews",
    body: { schemaVersion: 1, artifactId: "app", revisionId: "r1", sourceContentHash: "a".repeat(64), mutationId: "review", expectedReviewId: null, decision: "ready", note: "" },
  },
  {
    name: "board history",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/board-history?boardId=board-1",
  },
  {
    name: "board history undo",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/board-history/undo?boardId=board-1",
    body: { mutationId: "m1", originalTransactionId: "tx1", expectedTransactionId: "tx1" },
  },
  {
    name: "board history redo",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/board-history/redo?boardId=board-1",
    body: { mutationId: "m2", originalTransactionId: "tx1", expectedTransactionId: "tx2" },
  },
  {
    name: "research source collection",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/research-sources",
    body: { kind: "note", title: "Evidence", text: "Durable source", idempotencyKey: "source-1" },
  },
  {
    name: "research source read",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/research-sources/source-1",
  },
  {
    name: "image upload",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/image-assets/uploads",
    body: { idempotencyKey: "image-1", fileName: "pixel.png", mediaType: "image/png", bytesBase64: "iVBORw==" },
  },
  {
    name: "image metadata",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/image-assets/revision-1",
  },
  {
    name: "image content",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/image-assets/revision-1/content",
  },
  {
    name: "research folder collection",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/research-folders",
    body: { name: "Evidence", files: [], idempotencyKey: "folder-1" },
  },
  {
    name: "research folder read",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/research-folders/folder-1",
  },
  {
    name: "research folder synthesis collection",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/research-folders/folder-1/syntheses",
    body: { expectedFolderRevisionId: "folder-revision-1", title: "Synthesis", instructions: "Summarize", idempotencyKey: "synthesis-1" },
  },
  {
    name: "research folder synthesis read",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/research-folders/folder-1/syntheses/synthesis-1",
  },
  {
    name: "save draft",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/drafts/draft-1/save",
    body: { document: { kind: "ui" } },
  },
  {
    name: "keep draft",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/drafts/draft-1/keep",
    body: { expectedBoardRevision: 3 },
  },
  {
    name: "discard draft",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/drafts/draft-1/discard",
    body: { expectedDraftRevision: 1 },
  },
  {
    name: "workspace command",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/commands",
    body: { type: "updateNode" },
  },
  {
    name: "workspace undo",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/undo",
    body: { expectedBoardRevision: 3 },
  },
  {
    name: "workspace redo",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/redo",
    body: { expectedBoardRevision: 4 },
  },
  {
    name: "artifact revision",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1",
  },
  {
    name: "restore artifact revision",
    handler: "workspace",
    method: "POST",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/restore",
    body: { expectedCurrentRevisionId: "revision-2" },
  },
  {
    name: "diagram SVG export",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.svg",
  },
  {
    name: "diagram PNG export",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.png",
  },
  {
    name: "UI HTML preview",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.html",
  },
  {
    name: "React ZIP download",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.zip",
  },
  {
    name: "UI PDF download",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf",
  },
  {
    name: "editable PowerPoint download",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pptx",
  },
  {
    name: "editable Word download",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.docx",
  },
  {
    name: "editable Excel download",
    handler: "workspace",
    method: "GET",
    url: "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.xlsx",
  },
  {
    name: "board command",
    handler: "boardCommand",
    method: "POST",
    url: "/api/boards/board-1/commands",
    body: { operation: "create" },
  },
  {
    name: "candidate apply",
    handler: "candidateApply",
    method: "POST",
    url: "/api/boards/board-1/candidate-sets/candidate-1/apply",
    body: { expectedBoardRevision: 3 },
  },
  {
    name: "candidate preview",
    handler: "candidateApply",
    method: "GET",
    url: "/api/boards/board-1/candidate-sets/candidate-1/preview",
  },
  {
    name: "undo",
    handler: "undoRedo",
    method: "POST",
    url: "/api/boards/board-1/undo",
    body: { expectedBoardRevision: 3 },
  },
  {
    name: "redo",
    handler: "undoRedo",
    method: "POST",
    url: "/api/boards/board-1/redo",
    body: { expectedBoardRevision: 4 },
  },
  {
    name: "presence jobs",
    handler: "presence",
    method: "GET",
    url: "/api/boards/board-1/presence/jobs",
  },
  {
    name: "presence job",
    handler: "presence",
    method: "GET",
    url: "/api/boards/board-1/presence/jobs/job-1",
  },
  {
    name: "presence member",
    handler: "presence",
    method: "GET",
    url: "/api/boards/board-1/presence/members/member-1",
  },
  {
    name: "create agent task",
    handler: "agentLifecycle",
    method: "POST",
    url: "/api/boards/board-1/agent-tasks",
    body: { capability: "layout", idempotencyKey: "create-1" },
  },
  {
    name: "read agent task",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1",
  },
  {
    name: "agent task events",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1/events",
  },
  {
    name: "agent task candidate sets",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1/candidate-sets",
  },
  {
    name: "agent task orchestration runs",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs",
  },
  {
    name: "agent task orchestration run",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run-1",
  },
  {
    name: "agent task orchestration artifact",
    handler: "agentLifecycle",
    method: "GET",
    url: "/api/boards/board-1/agent-tasks/task-1/orchestration-runs/run-1/artifacts/artifact-1",
  },
  {
    name: "retry agent task",
    handler: "agentLifecycle",
    method: "POST",
    url: "/api/boards/board-1/agent-tasks/task-1/retry",
    body: { expectedVersion: 4 },
  },
  {
    name: "cancel agent task",
    handler: "agentLifecycle",
    method: "POST",
    url: "/api/boards/board-1/agent-tasks/task-1/cancel",
    body: { expectedVersion: 5 },
  },
] as const;

// This integration budget includes Fastify boot and the first HTTP injector load.
// Route-specific deadlines are still asserted independently below.
describe("product server", { timeout: 10_000 }, () => {
  it("tests an anonymous ephemeral model connection without a hardcoded provider", async () => {
    const calls: string[] = [];
    const server = await createProductServer({
      serveStatic: false,
      modelFetch: (async (input) => {
        calls.push(String(input));
        return String(input).endsWith("/models")
          ? new Response(JSON.stringify({ data: [{ id: "user-model" }] }), { status: 200 })
          : new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: "OK" }] }] }), { status: 200 });
      }) as typeof fetch,
    });
    servers.push(server);
    const response = await server.inject({
      method: "POST",
      url: "/api/local/model-connection/test",
      payload: {
        connection: {
          protocol: "openai-responses",
          baseUrl: "http://127.0.0.1:18181/v1",
          model: "user-model",
          timeoutMs: 30_000,
          apiKey: "user-supplied-key",
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, models: ["user-model"] });
    expect(calls).toEqual([
      "http://127.0.0.1:18181/v1/models",
      "http://127.0.0.1:18181/v1/responses",
    ]);
  });
  it("reports healthy status", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("applies app security headers, API no-store, production HSTS, and bounded server settings", async () => {
    const boundary = httpBoundary({
      production: true,
      publicOrigin: "https://canvas.example.test",
      trustProxyHops: 1,
      headersTimeoutMs: 12_000,
      requestTimeoutMs: 340_000,
      handlerExecutionTimeoutMs: 280_000,
      keepAliveTimeoutMs: 4_000,
      maxHeadersCount: 48,
      maxRequestsPerSocket: 80,
    });
    const server = await createProductServer({
      apiHandlers: createHandlers(),
      serveStatic: false,
      httpBoundary: boundary,
    });
    servers.push(server);

    const health = await server.inject({ method: "GET", url: "/health" });
    const api = await server.inject({ method: "GET", url: "/api/workspace-access" });

    for (const response of [health, api]) {
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["x-frame-options"]).toBe("DENY");
      expect(response.headers["permissions-policy"]).toContain("camera=()");
      expect(response.headers["strict-transport-security"]).toBe("max-age=31536000");
    }
    expect(api.headers["cache-control"]).toBe("no-store");
    expect(server.server.headersTimeout).toBe(12_000);
    expect(server.server.requestTimeout).toBe(340_000);
    expect(server.server.keepAliveTimeout).toBe(4_000);
    expect(server.server.maxHeadersCount).toBe(48);
    expect(server.server.maxRequestsPerSocket).toBe(80);
  });

  it("aborts an over-budget API handler and returns a closed 504 response", async () => {
    let observedSignal: AbortSignal | undefined;
    const workspace: ApiHandler = vi.fn(async (_raw, _identity, signal) => {
      if (signal === undefined) throw new Error("Expected handler AbortSignal");
      observedSignal = signal;
      return new Promise<ApiHandlerResponse>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }),
      serveStatic: false,
      httpBoundary: httpBoundary({ handlerExecutionTimeoutMs: 20 }),
    });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/api/workspace-access" });

    expect(response.statusCode).toBe(504);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      error: {
        code: "handler_execution_timeout",
        message: "Request handling exceeded its execution deadline. Check the operation status before retrying.",
      },
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(workspace).toHaveBeenCalledTimes(1);
  });

  it("does not emit HSTS in development", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);
    const response = await server.inject({ method: "GET", url: "/health" });
    expect(response.headers["strict-transport-security"]).toBeUndefined();
  });

  it.each([
    ["cookie", "/api/projects/project-1/research-folders", { cookie: "canvas_session=invalid" }],
    ["Project PAT", "/api/v1/projects/project-1/graphs", { authorization: "Bearer canvas_pat_invalid" }],
  ])("rejects an unauthenticated huge declared %s body in onRequest before parsing", async (_kind, url, headers) => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const workflowGraph = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const auth = authService();
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace, workflowGraph }),
      auth,
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "POST",
      url,
      headers: {
        ...headers,
        "content-type": "application/json",
        "content-length": String(80 * 1_024 * 1_024),
      },
      payload: "{",
    });

    expect(response.statusCode).toBe(401);
    expect(workspace).not.toHaveBeenCalled();
    expect(workflowGraph).not.toHaveBeenCalled();
  });

  it("rate-limits a huge rejected mutation before authentication or body parsing", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const auth = authService();
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }),
      auth,
      serveStatic: false,
      httpBoundary: httpBoundary({ rateLimit: { writeMax: 1, now: () => 1_000 } }),
    });
    servers.push(server);
    const request = {
      method: "POST" as const,
      url: "/api/projects/project-1/research-folders",
      headers: {
        cookie: "canvas_session=invalid",
        "content-type": "application/json",
        "content-length": String(80 * 1_024 * 1_024),
      },
      payload: "{",
    };

    const unauthorized = await server.inject(request);
    const limited = await server.inject(request);

    expect(unauthorized.statusCode).toBe(401);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("59");
    expect(limited.json()).toMatchObject({ error: { code: "rate_limit_exceeded" } });
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    expect(workspace).not.toHaveBeenCalled();
  });

  it("uses an independent auth bucket while exempting health and static requests", async () => {
    const auth = authService();
    const server = await createProductServer({
      apiHandlers: createHandlers(),
      auth,
      serveStatic: false,
      httpBoundary: httpBoundary({ rateLimit: { authMax: 1, readMax: 1, now: () => 0 } }),
    });
    servers.push(server);

    expect((await server.inject({ method: "GET", url: "/api/auth/config" })).statusCode).toBe(200);
    const limited = await server.inject({ method: "GET", url: "/api/auth/config" });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("60");
    expect((await server.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await server.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await server.inject({ method: "GET", url: "/not-static" })).statusCode).toBe(404);
    expect((await server.inject({ method: "GET", url: "/not-static" })).statusCode).toBe(404);
  });

  it("keys API admission by the client IP behind the configured proxy hop", async () => {
    const identity = {
      actorId: "owner-1",
      email: "owner@example.test",
      displayName: "Owner",
      authMethod: "google" as const,
    };
    const server = await createProductServer({
      apiHandlers: createHandlers(),
      auth: authService({ cookieIdentity: identity }),
      serveStatic: false,
      httpBoundary: httpBoundary({ trustProxyHops: 1, rateLimit: { readMax: 1, now: () => 0 } }),
    });
    servers.push(server);
    const requestFrom = (ip: string) => server.inject({
      method: "GET",
      url: "/api/workspace-access",
      headers: { cookie: "canvas_session=valid", "x-forwarded-for": ip },
    });

    expect((await requestFrom("203.0.113.10")).statusCode).toBe(200);
    expect((await requestFrom("203.0.113.10")).statusCode).toBe(429);
    expect((await requestFrom("203.0.113.11")).statusCode).toBe(200);
  });

  it("evicts expired and oldest entries at rate-limit capacity instead of returning 503", async () => {
    let now = 0;
    const server = await createProductServer({
      apiHandlers: createHandlers(),
      serveStatic: false,
      httpBoundary: httpBoundary({
        trustProxyHops: 1,
        rateLimit: { readMax: 2, maxEntries: 128, now: () => now },
      }),
    });
    servers.push(server);
    const requestFrom = (ip: string) => server.inject({
      method: "GET",
      url: "/api/workspace-access",
      headers: { "x-forwarded-for": ip },
    });

    for (let index = 0; index < 128; index += 1) {
      expect((await requestFrom(`203.0.113.${index}`)).statusCode).toBe(200);
    }
    // New client triggers LRU eviction of the oldest entry instead of failing with 503.
    const admitted = await requestFrom("198.51.100.1");
    expect(admitted.statusCode).toBe(200);
    // Most recent entry is still tracked and hits 429 after readMax (2) requests.
    expect((await requestFrom("198.51.100.1")).statusCode).toBe(200);
    expect((await requestFrom("198.51.100.1")).statusCode).toBe(429);

    now = 60_000;
    expect((await requestFrom("198.51.100.1")).statusCode).toBe(200);
  });

  it("blocks unauthenticated /api/local/* requests in production mode while allowing authenticated users", async () => {
    const cookieIdentity = { actorId: "web-account", email: "web@example.test", displayName: "Web", authMethod: "google" as const };
    const modelFetch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const serverNoAuth = await createProductServer({
      serveStatic: false,
      modelFetch,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 1 }),
    });
    servers.push(serverNoAuth);
    for (const url of ["/api/local/model-connection/test", "/api/local/prototype-generation"]) {
      const response = await serverNoAuth.inject({
        method: "POST",
        url,
        headers: { origin: "https://canvas.example.test" },
        payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: "anonymous_model_route_disabled" } });
    }
    expect(modelFetch).not.toHaveBeenCalled();

    const auth = authService({ cookieIdentity });
    const serverWithAuth = await createProductServer({
      serveStatic: false,
      auth,
      modelFetch,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 1 }),
    });
    servers.push(serverWithAuth);
    vi.mocked(auth.authenticate).mockResolvedValueOnce(undefined);
    const unauthWithService = await serverWithAuth.inject({
      method: "POST",
      url: "/api/local/model-connection/test",
      headers: { origin: "https://canvas.example.test" },
      payload: {},
    });
    expect(unauthWithService.statusCode).toBe(401);
    const unauthGen = await serverWithAuth.inject({
      method: "POST",
      url: "/api/local/prototype-generation",
      headers: { origin: "https://canvas.example.test", authorization: "Bearer invalid-token" },
      payload: {},
    });
    expect(unauthGen.statusCode).toBe(401);
    // Authenticated user passes auth guard and reaches handler (non-object body hits requestRecord -> 400).
    const authed = await serverWithAuth.inject({
      method: "POST",
      url: "/api/local/model-connection/test",
      headers: { origin: "https://canvas.example.test", cookie: "canvas_session=valid" },
      payload: [],
    });
    expect(authed.statusCode).toBe(400);
    expect(modelFetch).not.toHaveBeenCalled();

    // Production /api/local/model-connection/test rejects non-public IP endpoints before outbound fetch.
    const privateIp = await serverWithAuth.inject({
      method: "POST",
      url: "/api/local/model-connection/test",
      headers: { origin: "https://canvas.example.test", cookie: "canvas_session=valid" },
      payload: {
        connection: {
          protocol: "openai-responses",
          baseUrl: "https://127.0.0.1/v1",
          model: "gpt-test",
          timeoutMs: 30_000,
        },
      },
    });
    expect(privateIp.statusCode).toBe(502);
    expect(privateIp.json().error.message).toMatch(/public network addresses/u);
    expect(modelFetch).not.toHaveBeenCalled();
  });

  it("requires the exact production origin for cookie mutations but keeps PAT mutations origin-independent", async () => {
    const cookieIdentity = {
      actorId: "owner-1",
      email: "owner@example.test",
      displayName: "Owner",
      authMethod: "google" as const,
    };
    const apiIdentity = {
      ...cookieIdentity,
      authMethod: "api_token" as const,
      apiTokenId: "token-1",
      apiTokenProjectId: "project-1",
      apiTokenScope: "write" as const,
    };
    const workspace = vi.fn(async () => ({ statusCode: 202, body: { accepted: true } }));
    const workflowGraph = vi.fn(async () => ({ statusCode: 202, body: { accepted: true } }));
    const auth = authService({ cookieIdentity, apiIdentity });
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace, workflowGraph }),
      auth,
      serveStatic: false,
      httpBoundary: httpBoundary({
        production: true,
        publicOrigin: "https://canvas.example.test",
        trustProxyHops: 1,
      }),
    });
    servers.push(server);
    const payload = { blocks: [], edges: [], idempotencyKey: "create-1" };

    const missing = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/workflows",
      headers: { cookie: "canvas_session=valid" },
      payload,
    });
    const crossSite = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/workflows",
      headers: { cookie: "canvas_session=valid", origin: "https://evil.example.test" },
      payload,
    });
    const sameOrigin = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/workflows",
      headers: { cookie: "canvas_session=valid", origin: "https://canvas.example.test" },
      payload,
    });
    const pat = await server.inject({
      method: "POST",
      url: "/api/v1/projects/project-1/graphs",
      headers: { authorization: "Bearer canvas_pat_valid" },
      payload,
    });

    expect(missing.statusCode).toBe(403);
    expect(crossSite.statusCode).toBe(403);
    expect(sameOrigin.statusCode).toBe(202);
    expect(pat.statusCode).toBe(202);
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    expect(auth.authenticateApiToken).toHaveBeenCalledTimes(1);
  });

  it("uses the native Google bearer actor exclusively on account model reads and generation", async () => {
    const cookieIdentity = { actorId: "web-account", email: "web@example.test", displayName: "Web", authMethod: "google" as const };
    const nativeIdentity = { actorId: "native-account", email: "native@example.test", displayName: "Native", authMethod: "google" as const };
    const auth = authService({ cookieIdentity, googleAccessIdentity: nativeIdentity });
    const workspace = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }), auth, serveStatic: false,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 1 }),
    });
    servers.push(server);
    const requests = [
      { method: "GET", url: "/api/account/model-connection" },
      { method: "POST", url: "/api/account/model-connection/test", payload: { connection: {} } },
      { method: "POST", url: "/api/account/model-connection/generate", payload: { intent: "Build an app", prototypeId: "prototype", artifactKind: "web" } },
      { method: "PUT", url: "/api/account/model-connection", payload: { connection: {}, expectedVersion: 0 } },
      { method: "DELETE", url: "/api/account/model-connection", payload: { expectedVersion: 1 } },
    ] as const;
    for (const request of requests) {
      const response = await server.inject({ ...request, headers: { authorization: "Bearer desktop-google-access", cookie: "canvas_session=web" } });
      expect(response.statusCode).toBe(200);
      expect(workspace).toHaveBeenLastCalledWith(
        { method: request.method, path: request.url, ...("payload" in request ? { body: request.payload } : {}) }, nativeIdentity, expect.any(AbortSignal),
      );
    }
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(auth.authenticateApiToken).not.toHaveBeenCalled();
    expect(auth.authenticateGoogleAccessToken).toHaveBeenCalledTimes(requests.length);
  });

  it("cannot bypass account model cookie CSRF protection with an invalid or failing bearer", async () => {
    const cookieIdentity = { actorId: "web-account", email: "web@example.test", displayName: "Web", authMethod: "google" as const };
    const auth = authService({ cookieIdentity });
    const workspace = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }), auth, serveStatic: false,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 1 }),
    });
    servers.push(server);
    const request = { method: "POST", url: "/api/account/model-connection/generate", payload: { intent: "Build an app", prototypeId: "prototype", artifactKind: "web" } } as const;
    for (const headers of [
      { authorization: "Bearer invalid-google-access", cookie: "canvas_session=valid" },
      { authorization: "Bearer malformed token", cookie: "canvas_session=valid", origin: "https://canvas.example.test" },
      { authorization: "Basic invalid", cookie: "canvas_session=valid", origin: "https://canvas.example.test" },
    ]) {
      expect((await server.inject({ ...request, headers })).statusCode).toBe(401);
    }
    expect(workspace).not.toHaveBeenCalled();
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(auth.authenticateApiToken).not.toHaveBeenCalled();
    vi.mocked(auth.authenticateGoogleAccessToken!).mockRejectedValue(new Error("private-google-bearer"));
    const unavailable = await server.inject({ ...request, headers: { authorization: "Bearer desktop-google-access", cookie: "canvas_session=valid" } });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain("private-google-bearer");
    expect(workspace).not.toHaveBeenCalled();
    expect((await server.inject({ ...request, headers: { cookie: "canvas_session=valid" } })).statusCode).toBe(403);
    expect((await server.inject({ ...request, headers: { cookie: "canvas_session=valid", origin: "https://canvas.example.test" } })).statusCode).toBe(200);
    expect(workspace).toHaveBeenLastCalledWith({ method: request.method, path: request.url, body: request.payload }, cookieIdentity, expect.any(AbortSignal));
  });

  it("keeps account model routes authenticated when no Google verifier is configured", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }), serveStatic: false,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 1 }),
    });
    servers.push(server);
    const response = await server.inject({
      method: "POST", url: "/api/account/model-connection/generate", payload: {},
      headers: { authorization: "Bearer unknown", cookie: "canvas_session=unknown" },
    });
    expect(response.statusCode).toBe(401);
    expect(workspace).not.toHaveBeenCalled();
  });

  it("fails closed for incomplete or unsafe HTTP boundary configuration", async () => {
    await expect(createProductServer({
      serveStatic: false,
      httpBoundary: httpBoundary({ production: true, publicOrigin: undefined, trustProxyHops: 1 }),
    })).rejects.toThrow(/publicOrigin/u);
    await expect(createProductServer({
      serveStatic: false,
      httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.test", trustProxyHops: 0 }),
    })).rejects.toThrow(/trustProxyHops/u);
    await expect(createProductServer({
      serveStatic: false,
      httpBoundary: httpBoundary({ rateLimit: { maxEntries: 127 } }),
    })).rejects.toThrow(/maxEntries/u);
    await expect(createProductServer({
      serveStatic: false,
      httpBoundary: httpBoundary({ rateLimit: { now: 1 as never } }),
    })).rejects.toThrow(/rateLimit\.now/u);
  });

  for (const versioned of [false, true]) {
    const transport = versioned ? "Bearer versioned API" : "cookie API";
    const url = versioned ? "/api/v1/projects/project-1/webhooks" : "/api/projects/project-1/drafts/draft-1/save";
    const identity = { actorId: "owner-1", email: "owner@example.test", displayName: "Owner", authMethod: versioned ? "api_token" as const : "google" as const };
    const credentials = versioned ? { authorization: "Bearer canvas_pat_valid" } : { cookie: "canvas_session=valid" };
    const capabilities = { protocolVersion: 1, documentVersions: { ui: [1], html: [1], diagram: [1], blank: [1], poster: [1], scene: [1] } };

    it(`forwards validated artifact capabilities separately from the body through ${transport}`, async () => {
      const workspace = vi.fn<ApiHandler>(async () => ({ statusCode: 200, body: {} }));
      const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }), auth: authService(versioned ? { apiIdentity: identity } : { cookieIdentity: identity }) });
      servers.push(server);
      const body = { document: "fixture", artifactCapabilities: { protocolVersion: 999 } };
      const response = await server.inject({ method: "POST", url, headers: { ...credentials, [ARTIFACT_CAPABILITIES_HEADER]: JSON.stringify(capabilities) }, payload: body });
      expect(response.statusCode).toBe(200);
      expect(workspace).toHaveBeenCalledTimes(1);
      expect(workspace.mock.calls[0]?.[0]).toEqual({ method: "POST", path: url.replace("/api/v1/", "/api/"), body, artifactCapabilities: capabilities });
      expect(workspace.mock.calls[0]?.[1]).toEqual(identity);
      if (versioned) expect(response.headers["x-canvas-api-version"]).toBe("1");
    });

    it(`cannot turn a body capability field into transport metadata through ${transport}`, async () => {
      const workspace = vi.fn<ApiHandler>(async () => ({ statusCode: 200, body: {} }));
      const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }), auth: authService(versioned ? { apiIdentity: identity } : { cookieIdentity: identity }) });
      servers.push(server);
      const body = { artifactCapabilities: capabilities };
      const response = await server.inject({ method: "POST", url, headers: credentials, payload: body });
      expect(response.statusCode).toBe(200);
      expect(workspace.mock.calls[0]?.[0]).toEqual({ method: "POST", path: url.replace("/api/v1/", "/api/"), body });
    });

    it(`preserves nested Scene capabilities for private drafts and history through ${transport}`, async () => {
      const workspace = vi.fn<ApiHandler>(async () => ({ statusCode: 200, body: {} }));
      const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }), auth: authService(versioned ? { apiIdentity: identity } : { cookieIdentity: identity }) });
      servers.push(server);
      const advanced = { ...capabilities, sceneContentVersions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] };
      // Private recovery drafts are cookie-only; the public v1 API exposes
      // artifact mutations and history, but does not publish draft endpoints.
      const suffixes = ["/artifact-mutations", "/board-history/undo", "/board-history/redo",
        ...(versioned ? [] : ["/artifact-drafts/draft-1/checkpoint", "/artifact-drafts/draft-1/discard"])];
      for (const suffix of suffixes) {
        const path = `/api/${versioned ? "v1/" : ""}projects/project-1${suffix}`;
        const body = { artifactCapabilities: advanced };
        const response = await server.inject({ method: "POST", url: path, headers: { ...credentials, [ARTIFACT_CAPABILITIES_HEADER]: JSON.stringify(advanced) }, payload: body });
        expect(response.statusCode).toBe(200);
        expect(workspace.mock.lastCall?.[0]).toEqual({ method: "POST", path: path.replace("/api/v1/", "/api/"), body, artifactCapabilities: advanced });
        const withoutHeader = await server.inject({ method: "POST", url: path, headers: credentials, payload: body });
        expect(withoutHeader.statusCode).toBe(200);
        expect(workspace.mock.lastCall?.[0]).toEqual({ method: "POST", path: path.replace("/api/v1/", "/api/"), body });
      }
    });

    it(`rejects invalid, duplicate and oversized capability headers before the ${transport} handler`, async () => {
      const workspace = vi.fn<ApiHandler>(async () => ({ statusCode: 200, body: {} }));
      const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }), auth: authService(versioned ? { apiIdentity: identity } : { cookieIdentity: identity }) });
      servers.push(server);
      const json = JSON.stringify(capabilities);
      for (const header of ["{", "null", "{}", JSON.stringify({ protocolVersion: 2, documentVersions: {} }), json.padEnd(ARTIFACT_CAPABILITIES_MAX_BYTES + 1, " "), [json, json]]) {
        const response = await server.inject({ method: "POST", url, headers: { ...credentials, [ARTIFACT_CAPABILITIES_HEADER]: header }, payload: {} });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ rejection: { code: "invalid_artifact_capabilities" } });
        expect(response.headers["cache-control"]).toBe("no-store");
      }
      expect(workspace).not.toHaveBeenCalled();
    });

    it(`authenticates before parsing capability metadata on ${transport}`, async () => {
      const workspace = vi.fn<ApiHandler>(async () => ({ statusCode: 200, body: {} }));
      const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }), auth: authService() });
      servers.push(server);
      const response = await server.inject({ method: "POST", url, headers: { ...credentials, [ARTIFACT_CAPABILITIES_HEADER]: "{" }, payload: {} });
      expect(response.statusCode).toBe(401);
      expect(workspace).not.toHaveBeenCalled();
    });
  }

  it("keeps closed HTTP request envelopes clean when X-Canvas-Artifact-Capabilities is sent to account, token, and workflow routes", async () => {
    const capabilities = { protocolVersion: 1, documentVersions: { ui: [1], html: [1], diagram: [1], blank: [1], poster: [1], scene: [1] } };
    const cookieIdentity = { actorId: "owner-1", email: "owner@example.test", displayName: "Owner", authMethod: "google" as const };
    const apiIdentity = { actorId: "owner-1", email: "owner@example.test", displayName: "Owner", authMethod: "api_token" as const };

    const savedConnection = {
      version: 1,
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4.1",
      protocol: "chat_completions" as const,
      timeoutMs: 30_000,
      hasApiKey: true,
      updatedAt: "2026-12-17T00:00:00.000Z",
    };
    const userModelService = {
      get: vi.fn(async () => savedConnection),
      save: vi.fn(async () => savedConnection),
      delete: vi.fn(async () => undefined),
      test: vi.fn(async () => ({ ok: true, models: ["gpt-4.1"], message: "Connected" })),
    };
    const modelHandler = createUserModelConnectionHandler(userModelService as never);
    const tokenPort = {
      listTokens: vi.fn(async () => []),
      createToken: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        status: "active",
      })),
      revokeToken: vi.fn(),
    };
    const tokenHandler = createProjectApiTokenHandler(tokenPort as never, { tenantId: "tenant-1", projectId: "project-1" }, {
      now: () => "2026-12-17T00:00:00.000Z",
      newId: () => "token-1",
      newSecret: () => `canvas_pat_${"a".repeat(43)}`,
    });
    const access = {
      projectId: "project-1",
      actor: cookieIdentity,
      role: "owner" as const,
      capabilities: { read: true as const, edit: true, comment: true, manageMembers: true },
    };
    const workspace: ApiHandler = async (raw, identity) => {
      if (isUserModelConnectionRequest(raw)) return modelHandler(raw, identity);
      if (isProjectApiTokenRequest(raw)) return tokenHandler(raw, identity!, access);
      return { statusCode: 404, body: { rejection: { code: "resource_not_found", message: "Not found." } } };
    };
    const workflowGraph = createWorkflowGraphHandler(
      {
        listCurrentBoardGraphs: vi.fn(async () => []),
        getCurrentGraph: vi.fn(async () => undefined),
        getGraphRevision: vi.fn(async () => undefined),
        saveGraph: vi.fn(async ({ document }: { document: unknown }) => document),
      } as never,
      {
        projectId: "project-1",
        boardId: "board-1",
        actorId: "owner-1",
        authorizeProject: (id) => id === "project-1",
      },
    );

    const server = await createProductServer({
      serveStatic: false,
      apiHandlers: createHandlers({ workspace, workflowGraph }),
      auth: authService({ cookieIdentity, apiIdentity }),
    });
    servers.push(server);

    const capHeader = JSON.stringify(capabilities);
    const modelRes = await server.inject({
      method: "GET",
      url: "/api/account/model-connection",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
    });
    expect(modelRes.statusCode).toBe(200);
    expect(modelRes.json()).toEqual({ connection: savedConnection });

    const modelPutRes = await server.inject({
      method: "PUT",
      url: "/api/account/model-connection",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
      payload: { expectedVersion: 0, connection: { baseUrl: "https://api.example.test/v1", model: "gpt-4.1" } },
    });
    expect(modelPutRes.statusCode).toBe(200);

    const modelDeleteRes = await server.inject({
      method: "DELETE",
      url: "/api/account/model-connection",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
      payload: { expectedVersion: 1 },
    });
    expect(modelDeleteRes.statusCode).toBe(204);

    const tokensRes = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/api-tokens",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
    });
    expect(tokensRes.statusCode).toBe(200);
    expect(tokensRes.json()).toEqual({ apiTokens: [] });

    const createTokenRes = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/api-tokens",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
      payload: { name: "CI Token", scope: "write", expiresAt: "2027-01-17T00:00:00.000Z" },
    });
    expect(createTokenRes.statusCode).toBe(201);

    const graphsCookieRes = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workflows",
      headers: { cookie: "canvas_session=valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
    });
    expect(graphsCookieRes.statusCode).toBe(200);
    expect(graphsCookieRes.json()).toMatchObject({ projectId: "project-1", graphs: [] });

    const graphsV1Res = await server.inject({
      method: "GET",
      url: "/api/v1/projects/project-1/graphs",
      headers: { authorization: "Bearer canvas_pat_valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
    });
    expect(graphsV1Res.statusCode).toBe(200);
    expect(graphsV1Res.json()).toMatchObject({ projectId: "project-1", graphs: [] });

    const createGraphV1Res = await server.inject({
      method: "POST",
      url: "/api/v1/projects/project-1/graphs",
      headers: { authorization: "Bearer canvas_pat_valid", [ARTIFACT_CAPABILITIES_HEADER]: capHeader },
      payload: {
        idempotencyKey: "graph-create-1",
        blocks: [
          {
            blockId: "img-1",
            kind: "image",
            label: "Image",
            position: { x: 0, y: 0 },
            config: {
              mode: "generate",
              prompt: "Hero",
              sourceRevisionId: "",
              maskRevisionId: "",
              size: "1024x1024",
              quality: "medium",
              format: "png",
              crop: { enabled: false, x: 0, y: 0, width: 0, height: 0 },
              adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
              expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "transparent", prompt: "" },
            },
          },
          {
            blockId: "exp-1",
            kind: "export",
            label: "Export",
            position: { x: 240, y: 0 },
            config: { format: "png" },
          },
        ],
        edges: [
          { edgeId: "e-1", sourceBlockId: "img-1", sourcePortId: "image", targetBlockId: "exp-1", targetPortId: "artifact" },
        ],
      },
    });
    expect(createGraphV1Res.statusCode).toBe(201);
  });

  it("encodes non-ASCII Content-Disposition filenames with RFC 5987 fallback so HTTP headers never throw ERR_INVALID_CHAR", async () => {
    const workspace = vi.fn<ApiHandler>(async () => ({
      statusCode: 200,
      body: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
      headers: {
        "content-type": "image/svg+xml",
        "content-disposition": 'attachment; filename="订单支付时序图.svg"',
      },
    }));
    const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace }) });
    servers.push(server);

    const response = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/artifacts/diag-1/revisions/rev-1/export.svg",
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="download.svg"; filename*=UTF-8''${encodeURIComponent("订单支付时序图.svg")}`,
    );
  });

  for (const routeCase of routeCases) {
    it(`forwards the exact ${routeCase.name} envelope once`, async () => {
      const selectedHandler = vi.fn(async () => ({
        statusCode: 200,
        body: { route: routeCase.name },
      }));
      const handlers = createHandlers({ [routeCase.handler]: selectedHandler });
      const server = await createProductServer({ apiHandlers: handlers, serveStatic: false });
      servers.push(server);

      const response = await server.inject({
        method: routeCase.method,
        url: routeCase.url,
        ...(routeCase.method === "POST" ? { payload: routeCase.body } : {}),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ route: routeCase.name });
      expect(selectedHandler).toHaveBeenCalledTimes(1);
      expect(selectedHandler).toHaveBeenCalledWith(
        routeCase.method === "POST"
          ? { method: routeCase.method, path: routeCase.url, body: routeCase.body }
          : { method: routeCase.method, path: routeCase.url },
        undefined,
        expect.any(AbortSignal),
      );
    });

    it(`passes through ${routeCase.name} 4xx responses`, async () => {
      const selectedHandler = vi.fn(async () => ({
        statusCode: 409,
        body: { error: "route_conflict", route: routeCase.name },
      }));
      const handlers = createHandlers({ [routeCase.handler]: selectedHandler });
      const server = await createProductServer({ apiHandlers: handlers, serveStatic: false });
      servers.push(server);

      const response = await server.inject({
        method: routeCase.method,
        url: routeCase.url,
        ...(routeCase.method === "POST" ? { payload: routeCase.body } : {}),
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "route_conflict", route: routeCase.name });
      expect(selectedHandler).toHaveBeenCalledTimes(1);
    });
  }

  it.each([
    ["canvas list", "GET", "/api/v1/projects/project-1/canvases", "workspace", "/api/projects/project-1/canvases", undefined],
    ["canvas create", "POST", "/api/v1/projects/project-1/canvases", "workspace", "/api/projects/project-1/canvases", { canvasId: "c", title: "Project", intent: "" }],
    ["canvas delete", "DELETE", "/api/v1/projects/project-1/canvases/c", "workspace", "/api/projects/project-1/canvases/c", undefined],
    ["canvas board", "GET", "/api/v1/projects/project-1/canvas-board?boardId=c", "workspace", "/api/projects/project-1/canvas-board?boardId=c", undefined],
    ["canvas layout", "POST", "/api/v1/projects/project-1/canvas-organization?boardId=c", "workspace", "/api/projects/project-1/canvas-organization?boardId=c", { action: "move_frame" }],
    ["graph list", "GET", "/api/v1/projects/project-1/graphs", "workflowGraph", "/api/projects/project-1/workflows", undefined],
    ["native export create", "POST", "/api/v1/projects/project-1/artifacts/artifact-1/revisions/revision-1/exports", "workspace", "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/exports", { schemaVersion: 1, idempotencyKey: "export-1", format: "glb", options: {} }],
    ["native export status", "GET", "/api/v1/projects/project-1/artifact-exports/export-1", "workspace", "/api/projects/project-1/artifact-exports/export-1", undefined],
    ["native export download", "GET", "/api/v1/projects/project-1/artifact-exports/export-1/download", "workspace", "/api/projects/project-1/artifact-exports/export-1/download", undefined],
    ["native export cancel", "POST", "/api/v1/projects/project-1/artifact-exports/export-1/cancel", "workspace", "/api/projects/project-1/artifact-exports/export-1/cancel", { schemaVersion: 1 }],
    ["native export retry", "POST", "/api/v1/projects/project-1/artifact-exports/export-1/retry", "workspace", "/api/projects/project-1/artifact-exports/export-1/retry", { schemaVersion: 1 }],
    ["run create", "POST", "/api/v1/projects/project-1/graphs/graph-1/runs", "workflowRun", "/api/projects/project-1/workflows/graph-1/runs", { idempotencyKey: "run-1" }],
    ["run status", "GET", "/api/v1/projects/project-1/runs/run-1", "workflowRun", "/api/projects/project-1/workflow-runs/run-1", undefined],
    ["schedule create", "POST", "/api/v1/projects/project-1/graphs/graph-1/schedules", "workflowSchedule", "/api/projects/project-1/workflows/graph-1/schedules", { name: "Daily", cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" }, idempotencyKey: "schedule-1" }],
    ["schedule list", "GET", "/api/v1/projects/project-1/schedules?graphId=graph-1", "workflowSchedule", "/api/projects/project-1/workflow-schedules?graphId=graph-1", undefined],
    ["schedule triggers", "GET", "/api/v1/projects/project-1/schedules/schedule-1/triggers", "workflowSchedule", "/api/projects/project-1/workflow-schedules/schedule-1/triggers", undefined],
    ["task events", "GET", "/api/v1/boards/board-1/tasks/task-1/events?afterSequence=2", "agentLifecycle", "/api/boards/board-1/agent-tasks/task-1/events?afterSequence=2", undefined],
    ["candidate preview", "GET", "/api/v1/boards/board-1/candidate-sets/candidate-1/preview", "candidateApply", "/api/boards/board-1/candidate-sets/candidate-1/preview", undefined],
    ["candidate apply", "POST", "/api/v1/boards/board-1/candidate-sets/candidate-1/apply", "candidateApply", "/api/boards/board-1/candidate-sets/candidate-1/apply", { idempotencyKey: "apply-1", expectedBaseBoardSequence: 4 }],
    ["webhook list", "GET", "/api/v1/projects/project-1/webhooks", "workspace", "/api/projects/project-1/webhooks", undefined],
    ["webhook create", "POST", "/api/v1/projects/project-1/webhooks", "workspace", "/api/projects/project-1/webhooks", { name: "Runs", endpointUrl: "https://hooks.example/canvas", eventTypes: ["workflow.run.succeeded.v1"], idempotencyKey: "hook-1" }],
    ["webhook disable", "POST", "/api/v1/projects/project-1/webhooks/webhook-1/disable", "workspace", "/api/projects/project-1/webhooks/webhook-1/disable", { expectedStatus: "active" }],
    ["webhook deliveries", "GET", "/api/v1/projects/project-1/webhooks/webhook-1/deliveries", "workspace", "/api/projects/project-1/webhooks/webhook-1/deliveries", undefined],
    ["all webhook deliveries", "GET", "/api/v1/projects/project-1/webhook-deliveries", "workspace", "/api/projects/project-1/webhook-deliveries", undefined],
    ["artifact export", "GET", "/api/v1/projects/project-1/artifacts/artifact-1/revisions/revision-1/exports/pdf", "workspace", "/api/projects/project-1/artifacts/artifact-1/revisions/revision-1/export.pdf", undefined],
    ["artifact library", "GET", "/api/v1/projects/project-1/artifact-library?limit=20&cursor=next", "workspace", "/api/projects/project-1/artifact-library?limit=20&cursor=next", undefined],
    ["artifact library revisions", "GET", "/api/v1/projects/project-1/artifact-library/artifact-1/revisions", "workspace", "/api/projects/project-1/artifact-library/artifact-1/revisions", undefined],
    ["artifact library revision", "GET", "/api/v1/projects/project-1/artifact-library/artifact-1/revisions/revision-1", "workspace", "/api/projects/project-1/artifact-library/artifact-1/revisions/revision-1", undefined],
    ["artifact mutation", "POST", "/api/v1/projects/project-1/artifact-mutations?boardId=board-1", "workspace", "/api/projects/project-1/artifact-mutations?boardId=board-1", { operation: "remove", mutationId: "remove-1" }],
    ["artifact upload", "POST", "/api/v1/projects/project-1/artifact-resource-uploads", "workspace", "/api/projects/project-1/artifact-resource-uploads", { schemaVersion: 1, uploadId: "upload-1" }],
    ["artifact bytes", "GET", "/api/v1/projects/project-1/artifact-resources/sha256%3Aabcdef?artifactId=artifact-1&revisionId=revision-1", "workspace", "/api/projects/project-1/artifact-resources/sha256%3Aabcdef?artifactId=artifact-1&revisionId=revision-1", undefined],
    ["board history", "GET", "/api/v1/projects/project-1/board-history?boardId=board-1", "workspace", "/api/projects/project-1/board-history?boardId=board-1", undefined],
    ["board undo", "POST", "/api/v1/projects/project-1/board-history/undo?boardId=board-1", "workspace", "/api/projects/project-1/board-history/undo?boardId=board-1", { mutationId: "undo-1" }],
    ["board redo", "POST", "/api/v1/projects/project-1/board-history/redo?boardId=board-1", "workspace", "/api/projects/project-1/board-history/redo?boardId=board-1", { mutationId: "redo-1" }],
  ] as const)("authenticates and maps versioned API %s", async (_name, method, url, handlerName, internalPath, body) => {
    const selectedHandler = vi.fn(async () => ({
      statusCode: method === "POST" ? 202 : 200,
      body: { accepted: true },
      headers: { "cache-control": "public", "x-canvas-api-version": "0" },
    }));
    const identity = {
      actorId: "owner-1",
      email: "owner@example.test",
      displayName: "Owner",
      authMethod: "api_token" as const,
      apiTokenId: "token-1",
      apiTokenProjectId: "project-1",
      apiTokenScope: "write" as const,
    };
    const auth: ProductAuthService = {
      publicConfig: () => ({ googleEnabled: false, developmentAuth: false, accessRestricted: false }),
      authenticate: async () => undefined,
      authenticateApiToken: vi.fn(async (authorization) => authorization === "Bearer canvas_pat_valid" ? identity : undefined),
      beginGoogleLogin: async () => { throw new Error("unused"); },
      completeGoogleLogin: async () => { throw new Error("unused"); },
      logout: async () => "",
      clearStateCookie: () => "",
    };
    const server = await createProductServer({
      apiHandlers: createHandlers({ [handlerName]: selectedHandler }),
      auth,
      serveStatic: false,
    });
    servers.push(server);
    const response = await server.inject({
      method,
      url,
      headers: { authorization: "Bearer canvas_pat_valid" },
      ...(body === undefined ? {} : { payload: body }),
    });
    expect(response.statusCode).toBe(method === "POST" ? 202 : 200);
    expect(response.headers["x-canvas-api-version"]).toBe("1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(selectedHandler).toHaveBeenCalledWith({
      method,
      path: internalPath,
      ...(body === undefined ? {} : { body }),
    }, identity, expect.any(AbortSignal));
  });

  it("rejects versioned API requests without a valid Bearer token", async () => {
    const workflowRun = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const auth: ProductAuthService = {
      publicConfig: () => ({ googleEnabled: false, developmentAuth: false, accessRestricted: false }),
      authenticate: async () => ({ actorId: "cookie-user", email: "cookie@example.test", displayName: "Cookie", authMethod: "google" }),
      authenticateApiToken: async () => undefined,
      beginGoogleLogin: async () => { throw new Error("unused"); },
      completeGoogleLogin: async () => { throw new Error("unused"); },
      logout: async () => "",
      clearStateCookie: () => "",
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workflowRun }), auth, serveStatic: false });
    servers.push(server);
    const response = await server.inject({ method: "GET", url: "/api/v1/projects/project-1/runs/run-1", headers: { cookie: "canvas_session=cookie" } });
    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toContain("invalid_token");
    expect(response.json()).toEqual({ error: { code: "invalid_api_token", message: "A valid Project API token is required." } });
    expect(workflowRun).not.toHaveBeenCalled();
  });

  it("keeps versioned API routes closed when authentication is not configured", async () => {
    const workflowRun = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workflowRun }),
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "GET",
      url: "/api/v1/projects/project-1/runs/run-1",
      headers: { authorization: "Bearer canvas_pat_unconfigured" },
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toContain("invalid_token");
    expect(workflowRun).not.toHaveBeenCalled();
  });

  it("rejects a huge versioned API body in onRequest when authentication is not configured", async () => {
    const workflowGraph = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workflowGraph }),
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "POST",
      url: "/api/v1/projects/project-1/graphs",
      headers: {
        authorization: "Bearer canvas_pat_unconfigured",
        "content-type": "application/json",
        "content-length": String(80 * 1_024 * 1_024),
      },
      payload: "{",
    });

    expect(response.statusCode).toBe(401);
    expect(workflowGraph).not.toHaveBeenCalled();
  });

  it("accepts bounded ResearchSource payloads above Fastify's default body limit", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }),
      serveStatic: false,
    });
    servers.push(server);
    const body = {
      kind: "file",
      fileName: "large.txt",
      mediaType: "text/plain",
      contentBase64: "YQ==".repeat(300_000),
      idempotencyKey: "large-file-1",
    };

    const response = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/research-sources",
      payload: body,
    });

    expect(response.statusCode).toBe(200);
    expect(workspace).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/projects/project-1/research-sources",
      body,
    }, undefined, expect.any(AbortSignal));
  });

  it("accepts native App source saves and Keep above the default transport body limit", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const body = { document: { kind: "html", entrypoint: "index.html", files: [{ path: "index.html", content: `<!doctype html><main>Source</main><!--${"x".repeat(1_200_000)}-->` }] } };
    for (const action of ["save", "keep"]) {
      const response = await server.inject({ method: "POST", url: `/api/projects/project-1/drafts/revision-1/${action}`, payload: body });
      expect(response.statusCode).toBe(200);
    }
    expect(workspace).toHaveBeenCalledTimes(2);
    const rejected = await server.inject({ method: "POST", url: "/api/projects/project-1/drafts/revision-1/save", payload: { content: "x".repeat(16 * 1_024 * 1_024) } });
    expect(rejected.statusCode).toBe(413);
    expect(workspace).toHaveBeenCalledTimes(2);
  });

  it("accepts bounded Image uploads above Fastify's default body limit", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 201, body: { accepted: true } }));
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const body = {
      idempotencyKey: "large-image-1",
      fileName: "large.png",
      mediaType: "image/png",
      bytesBase64: "YQ==".repeat(300_000),
    };
    const response = await server.inject({ method: "POST", url: "/api/projects/project-1/image-assets/uploads", payload: body });
    expect(response.statusCode).toBe(201);
    expect(workspace).toHaveBeenCalledWith(
      { method: "POST", path: "/api/projects/project-1/image-assets/uploads", body },
      undefined,
      expect.any(AbortSignal),
    );
  });

  it("preserves Image binary response headers without JSON encoding the bytes", async () => {
    const bytes = Buffer.from([137, 80, 78, 71]);
    const workspace = vi.fn(async () => ({
      statusCode: 200,
      body: bytes,
      headers: {
        "content-type": "image/png",
        "cache-control": "private, no-store",
        "content-security-policy": "default-src 'none'; img-src data:; sandbox",
        "x-content-type-options": "nosniff",
      },
    }));
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const response = await server.inject({ method: "GET", url: "/api/projects/project-1/image-assets/revision-1/content" });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(bytes);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["content-security-policy"]).toBe("default-src 'none'; img-src data:; sandbox");
  });

  it("keeps native resource bytes and bounded writes identical across cookie and token routes", async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
    const identity = { actorId: "owner-1", email: "owner@example.test", displayName: "Owner", authMethod: "api_token" as const,
      apiTokenId: "token-1", apiTokenProjectId: "project-1", apiTokenScope: "write" as const };
    const workspace = vi.fn(async (raw: unknown) => (raw as { method: string }).method === "GET"
      ? { statusCode: 200, body: bytes, headers: { "content-type": "image/png", "x-content-type-options": "nosniff" } }
      : { statusCode: 200, body: { accepted: true } });
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }),
      auth: authService({ cookieIdentity: { ...identity, authMethod: "google" }, apiIdentity: identity }), serveStatic: false });
    servers.push(server);
    for (const prefix of ["/api", "/api/v1"]) {
      const headers = prefix === "/api" ? { cookie: "canvas_session=valid" } : { authorization: "Bearer canvas_pat_valid" };
      const read = await server.inject({ method: "GET", url: `${prefix}/projects/project-1/artifact-resources/sha256%3Aabcdef?artifactId=a&revisionId=r`, headers });
      expect(read.statusCode).toBe(200); expect(read.rawPayload).toEqual(bytes);
      expect(read.headers["content-type"]).toBe("image/png"); expect(read.headers["x-content-type-options"]).toBe("nosniff");
      for (const collection of ["artifact-mutations?boardId=board-1", "artifact-resource-uploads"]) {
        const url = `${prefix}/projects/project-1/${collection}`;
        expect((await server.inject({ method: "POST", url, headers, payload: { data: "x".repeat(1_200_000) } })).statusCode).toBe(200);
        expect((await server.inject({ method: "POST", url, headers, payload: { data: "x".repeat(16 * 1024 * 1024) } })).statusCode).toBe(413);
      }
    }
    expect(workspace).toHaveBeenCalledTimes(6);
  });

  it("preserves the encoded raw URL without rebuilding it", async () => {
    const boardCommand = vi.fn(async () => ({ statusCode: 200, body: { accepted: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ boardCommand }),
      serveStatic: false,
    });
    servers.push(server);

    const encodedUrl = "/api/boards/board%20one/commands";
    const response = await server.inject({
      method: "POST",
      url: encodedUrl,
      payload: { operation: "create" },
    });

    expect(response.statusCode).toBe(200);
    expect(boardCommand).toHaveBeenCalledWith({
      method: "POST",
      path: encodedUrl,
      body: { operation: "create" },
    }, undefined, expect.any(AbortSignal));
  });

  it("preserves a query string for transport rejection", async () => {
    const presence = vi.fn(async (raw: unknown) => ({
      statusCode: 400,
      body: { error: "invalid_transport", raw },
    }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ presence }),
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "GET",
      url: "/api/boards/board-1/presence/jobs?status=running",
    });

    expect(response.statusCode).toBe(400);
    expect(presence).toHaveBeenCalledWith({
      method: "GET",
      path: "/api/boards/board-1/presence/jobs?status=running",
    }, undefined, expect.any(AbortSignal));
  });

  it("preserves the events cursor query for the lifecycle handler", async () => {
    const agentLifecycle = vi.fn(async () => ({
      statusCode: 200,
      body: { events: [], nextAfterSequence: null },
    }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ agentLifecycle }),
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "GET",
      url: "/api/boards/board-1/agent-tasks/task-1/events?afterSequence=7",
    });

    expect(response.statusCode).toBe(200);
    expect(agentLifecycle).toHaveBeenCalledTimes(1);
    expect(agentLifecycle).toHaveBeenCalledWith({
      method: "GET",
      path: "/api/boards/board-1/agent-tasks/task-1/events?afterSequence=7",
    }, undefined, expect.any(AbortSignal));
  });

  it("routes bounded hash-addressed Agent artifact references longer than Fastify's default", async () => {
    const agentLifecycle = vi.fn(async () => ({ statusCode: 200, body: { artifact: true } }));
    const server = await createProductServer({
      apiHandlers: createHandlers({ agentLifecycle }),
      serveStatic: false,
    });
    servers.push(server);
    const runId = `agent-run:${"a".repeat(36)}:1`;
    const artifactRef = `agent-node-output:${runId}:${"b".repeat(36)}`;
    const url = `/api/boards/board-1/agent-tasks/task-1/orchestration-runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactRef)}`;

    const response = await server.inject({ method: "GET", url });

    expect(response.statusCode).toBe(200);
    expect(agentLifecycle).toHaveBeenCalledWith(
      { method: "GET", path: url },
      undefined,
      expect.any(AbortSignal),
    );
  });

  it("lets unknown handler errors follow Fastify's 500 flow", async () => {
    const boardCommand = vi.fn(async () => {
      throw new Error("handler failed");
    });
    const server = await createProductServer({
      apiHandlers: createHandlers({ boardCommand }),
      serveStatic: false,
    });
    servers.push(server);

    const response = await server.inject({
      method: "POST",
      url: "/api/boards/board-1/commands",
      payload: {},
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({
      error: "Internal Server Error",
      message: "handler failed",
      statusCode: 500,
    });
    expect(boardCommand).toHaveBeenCalledTimes(1);
  });

  it("leaves API routes unregistered when handlers are omitted", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);

    const response = await server.inject({
      method: "POST",
      url: "/api/boards/board-1/commands",
      payload: {},
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "not_found" });
  });

  it.each([
    [
      "missing key",
      {
        workspace: vi.fn(),
        workflowGraph: vi.fn(),
        workflowRun: vi.fn(),
        workflowSchedule: vi.fn(),
        boardCommand: vi.fn(),
        candidateApply: vi.fn(),
        undoRedo: vi.fn(),
        presence: vi.fn(),
      },
    ],
    [
      "extra key",
      {
        workspace: vi.fn(),
        workflowGraph: vi.fn(),
        workflowRun: vi.fn(),
        workflowSchedule: vi.fn(),
        boardCommand: vi.fn(),
        candidateApply: vi.fn(),
        undoRedo: vi.fn(),
        presence: vi.fn(),
        agentLifecycle: vi.fn(),
        extra: vi.fn(),
      },
    ],
    [
      "non-function key",
      {
        workspace: vi.fn(),
        workflowGraph: vi.fn(),
        workflowRun: vi.fn(),
        workflowSchedule: vi.fn(),
        boardCommand: vi.fn(),
        candidateApply: vi.fn(),
        undoRedo: vi.fn(),
        presence: vi.fn(),
        agentLifecycle: "not-a-function",
      },
    ],
  ])("fails fast for an invalid handler set: %s", async (_name, apiHandlers) => {
    await expect(
      createProductServer({
        apiHandlers: apiHandlers as unknown as ProductApiHandlers,
        serveStatic: false,
      }),
    ).rejects.toThrow(TypeError);
  });

  it.each([true, false])(
    "returns a closed API 404 with static serving set to %s",
    async (serveStatic) => {
      const server = await createProductServer({
        apiHandlers: createHandlers(),
        serveStatic,
      });
      servers.push(server);

      const response = await server.inject({ method: "GET", url: "/api/unknown" });

      expect(response.statusCode).toBe(404);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.json()).toEqual({ error: "not_found" });
      expect(response.body).not.toContain("<html");
    },
  );

  it("keeps health available when static serving is enabled", async () => {
    const server = await createProductServer({ serveStatic: true });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("defaults readiness to ready when no runtime is supplied", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
  });

  it("reflects injected readiness transitions", async () => {
    let ready = false;
    const server = await createProductServer({
      runtime: { isReady: () => ready },
      serveStatic: false,
    });
    servers.push(server);

    const unavailable = await server.inject({ method: "GET", url: "/ready" });
    ready = true;
    const available = await server.inject({ method: "GET", url: "/ready" });

    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toEqual({ status: "not_ready" });
    expect(available.statusCode).toBe(200);
    expect(available.json()).toEqual({ status: "ready" });
  });

  it("never serves the static client fallback for readiness", async () => {
    const server = await createProductServer({ serveStatic: true });
    servers.push(server);

    const response = await server.inject({ method: "POST", url: "/ready" });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toEqual({ error: "not_found" });
    expect(response.body).not.toContain("<html");
  });
});

it.each(["disconnect", "shutdown"])("cancels an anonymous generation on %s", async (mode) => {
  const gate = new GenerationDeploymentGate();
  let upstreamSignal: AbortSignal | null | undefined;
  let started!: () => void;
  const upstreamStarted = new Promise<void>((resolve) => { started = resolve; });
  const modelFetch: typeof fetch = async (_url, init) => {
    upstreamSignal = init?.signal;
    started();
    return new Promise((_resolve, reject) => upstreamSignal?.addEventListener("abort", () => reject(upstreamSignal?.reason), { once: true }));
  };
  const server = await createProductServer({ serveStatic: false, modelFetch, generationDeploymentGate: gate });
  servers.push(server);
  const address = await server.listen({ port: 0, host: "127.0.0.1" });
  const controller = new AbortController();
  const request = fetch(`${address}/api/local/prototype-generation`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
    body: JSON.stringify({ connection: { protocol: "openai-responses", baseUrl: "http://127.0.0.1:9000/v1", model: "gpt-test", timeoutMs: 180000 }, intent: "Create a diagram", prototypeId: "prototype-cancel", artifactKind: "diagram" }),
  }).catch(() => undefined);
  try {
    await upstreamStarted;
    expect(gate.status().activeGenerations).toBe(1);
    expect(upstreamSignal?.aborted).toBe(false);
    if (mode === "disconnect") controller.abort();
    else await server.close();
    await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));
    await request;
    await vi.waitFor(() => expect(gate.status().activeGenerations).toBe(0));
  } finally { controller.abort(); }
});

describe("generation deployment drain", () => {
  it.each(["application/x-ndjson", "application/json"])("rejects new generation routes during drain for %s without affecting public health", async (accept) => {
    const gate = new GenerationDeploymentGate();
    const handler = vi.fn(async () => ({ statusCode: 200, body: { status: "complete" } }));
    const modelFetch = vi.fn<typeof fetch>();
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace: handler }), auth: authService({ cookieIdentity: actor }), modelFetch, generationDeploymentGate: gate });
    servers.push(server);
    gate.drain("release-a");
    for (const url of ["/api/projects/project-1/generations", "/api/projects/project-1/generations/generation-1/resume", "/api/account/model-connection/generate", "/api/local/prototype-generation"]) {
      const response = await server.inject({ method: "POST", url, headers: { accept }, payload: {} });
      expect(response.statusCode).toBe(503);
      expect(response.headers["retry-after"]).toBe("30");
      expect(response.json()).toEqual({ error: { code: "generation_deployment_in_progress", message: "Canvas is preparing an update. Please retry generation shortly." } });
    }
    expect(handler).not.toHaveBeenCalled();
    expect(modelFetch).not.toHaveBeenCalled();
    expect(gate.status().activeGenerations).toBe(0);
    for (const url of ["/health", "/ready"]) expect((await server.inject({ url })).statusCode).toBe(200);
    expect((await server.inject({ url: "/status" })).statusCode).toBe(404);
    expect((await server.inject({ method: "POST", url: "/drain/release-a" })).statusCode).toBe(404);
    gate.resume("release-a");
    expect((await server.inject({ method: "POST", url: "/api/projects/project-1/generations", headers: { accept }, payload: {} })).statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(gate.status().activeGenerations).toBe(0);
  });

  it.each(["application/x-ndjson", "application/json"])("lets concurrent active HTTP generations finish before reporting drained for %s", async (accept) => {
    const gate = new GenerationDeploymentGate();
    const finishers = new Map<number, () => void>();
    const handler: ApiHandler = async (raw, _identity, signal, progress) => {
      const id = (raw as { body: { id: number } }).body.id;
      progress?.(generationProgress);
      await new Promise<void>((resolve, reject) => {
        finishers.set(id, resolve);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      expect(signal?.aborted).toBe(false);
      return { statusCode: 201, body: { id, status: "complete" } };
    };
    const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers({ workspace: handler }), generationDeploymentGate: gate });
    servers.push(server);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const control = await startGenerationDeploymentControl(gate, { port: 0 });
    const requests = [1, 2].map(id => fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept, "content-type": "application/json" }, body: JSON.stringify({ id }) }));
    try {
      await vi.waitFor(() => expect(finishers.size).toBe(2));
      const draining = await fetch(`${control.address}/drain/release-a`, { method: "POST" });
      expect(await draining.json()).toMatchObject({ draining: true, activeGenerations: 2 });
      expect((await fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept, "content-type": "application/json" }, body: "{}" })).status).toBe(503);
      finishers.get(1)!();
      const first = await requests[0]!;
      expect(await first.text()).toContain('"status":"complete"');
      expect(gate.status()).toMatchObject({ draining: true, activeGenerations: 1 });
      finishers.get(2)!();
      const second = await requests[1]!;
      expect(await second.text()).toContain('"status":"complete"');
      expect(await (await fetch(`${control.address}/status`)).json()).toMatchObject({ draining: true, activeGenerations: 0 });
    } finally {
      for (const finish of finishers.values()) finish();
      await Promise.allSettled(requests);
      await control.close();
    }
  });

  it("keeps an existing generation's user question answerable while deployment drains", async () => {
    const gate = new GenerationDeploymentGate();
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const handler: ApiHandler = async (_raw, _identity, _signal, _progress, interaction) => {
      const answer = await interaction!({ kind: "question", question: "Choose the final page" });
      return { statusCode: 201, body: { status: "complete", answer } };
    };
    const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: actor }), apiHandlers: createHandlers({ workspace: handler }), generationDeploymentGate: gate });
    servers.push(server);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const response = await fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}" });
    const reader = response.body!.getReader();
    try {
      const event = JSON.parse(new TextDecoder().decode((await reader.read()).value).trim()) as { interaction: { id: string } };
      gate.drain("release-a");
      expect(gate.status().activeGenerations).toBe(1);
      const answered = await fetch(`${address}/api/account/generation-interactions/${event.interaction.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "answer", answer: "Home", wasFreeform: true }) });
      expect(answered.status).toBe(204);
      let remainder = "";
      for (;;) { const chunk = await reader.read(); if (chunk.done) break; remainder += new TextDecoder().decode(chunk.value); }
      expect(remainder).toContain('"status":"complete"');
      expect(gate.status()).toMatchObject({ draining: true, activeGenerations: 0 });
    } finally { await reader.cancel().catch(() => {}); }
  });

  it("does not report drained while the completed generation response is still being sent", async () => {
    const gate = new GenerationDeploymentGate();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let sending = false;
    const server = await createProductServer({ serveStatic: false, apiHandlers: createHandlers(), generationDeploymentGate: gate });
    servers.push(server);
    server.addHook("onSend", async (request, _reply, payload) => {
      if (request.url.endsWith("/generations")) { sending = true; await waiting; }
      return payload;
    });
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const request = fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    try {
      await vi.waitFor(() => expect(sending).toBe(true));
      gate.drain("release-a");
      expect(gate.status().activeGenerations).toBe(1);
      release();
      expect((await request).status).toBe(200);
      await vi.waitFor(() => expect(gate.status().activeGenerations).toBe(0));
    } finally { release(); await request; }
  });
});

describe("generation progress streams", () => {
  function captureGenerationLogs(server: Awaited<ReturnType<typeof createProductServer>>) {
    const logs: Array<Record<string, unknown>> = [];
    server.addHook("onRequest", async (request) => {
      const capture = (fields: unknown) => { if (typeof fields === "object" && fields !== null) logs.push(fields as Record<string, unknown>); };
      request.log = Object.assign(Object.create(request.log) as typeof request.log, { info: vi.fn(capture), warn: vi.fn(capture) });
    });
    return logs;
  }

  it.each(["application/x-ndjson", "application/json"])("logs business failure and safe correlation for %s", async (accept) => {
    const failure = generationFailureDetails(new GenerationFailure("generation_timeout", {
      provider: "copilot-sdk", model: "gpt-test", stage: "task", stepIndex: 2, taskKind: "workspace", elapsedMs: 180000, timeoutMs: 180000,
    }));
    const workspace: ApiHandler = async (_raw, _identity, _signal, onProgress) => {
      onProgress?.({ steps: [{ id: "private-id", label: "private-prompt", status: "complete" }, { id: "private-task", label: "private-content", status: "active" }], sources: [{ title: "private-source", url: "https://example.test/?token=private-secret" }] });
      return { statusCode: 502, body: { rejection: { code: failure.code, message: failure.message, detail: { ...failure.diagnostic, token: "private-secret", stack: "private-stack" } } } };
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const response = await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: { intent: "private-prompt" }, headers: { accept } });
    expect(response.statusCode).toBe(accept === "application/x-ndjson" ? 200 : 502);
    const finished = logs.filter((entry) => entry["event"] === "generation.finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ statusCode: 502, outcome: "failed", failureCode: "generation_timeout", provider: "copilot-sdk", model: "gpt-test", stage: "task", stepIndex: 2, taskKind: "workspace", timeoutMs: 180000, providerElapsedMs: 180000 });
    expect(finished[0]?.["diagnosticId"]).toBe(response.headers["x-generation-id"]);
    expect(finished[0]?.["requestId"]).toMatch(/^req-/);
    expect(response.body).toContain(String(response.headers["x-generation-id"]));
    const terminalBody = accept === "application/x-ndjson" ? JSON.parse(response.body.trim().split("\n").at(-1)!).body : response.json();
    expect(JSON.stringify(terminalBody)).not.toMatch(/private-secret|private-stack/);
    expect(JSON.stringify(logs)).not.toMatch(/private-/);
  });

  it.each(["application/x-ndjson", "application/json"])("retains native failure classification through the HTTP and logging boundaries for %s", async (accept) => {
    for (const diagnostic of [
      { errorCategory: "rate_limit", operation: "session_event", providerErrorCode: "user_model_rate_limited", httpStatus: 429 },
      { errorCategory: "validation", operation: "native_validate", validationCode: "invalid_operations_json", attempt: 2 },
    ] as const) {
      const detail = { provider: "copilot-sdk", model: "gpt-test", stage: diagnostic.operation === "native_validate" ? "artifact_validation" : "session", ...diagnostic };
      const workspace: ApiHandler = async () => ({ statusCode: 502, body: { rejection: {
        code: diagnostic.operation === "native_validate" ? "generation_artifact_invalid" : "generation_session_failed",
        message: "Generation failed.", detail: { ...detail, message: "private-prompt", stack: "private-stack", cause: { token: "private-token" }, providerCallId: "private-id", url: "https://private.test/?token=secret" },
      } } });
      const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
      servers.push(server);
      const logs = captureGenerationLogs(server);
      const response = await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {}, headers: { accept } });
      const body = accept === "application/x-ndjson" ? JSON.parse(response.body.trim().split("\n").at(-1)!).body : response.json();
      expect(body.rejection.detail).toEqual({ ...detail, diagnosticId: response.headers["x-generation-id"] });
      expect(logs.filter(entry => entry["event"] === "generation.finished")).toEqual([expect.objectContaining({ ...detail, outcome: "failed", diagnosticId: response.headers["x-generation-id"] })]);
      expect(JSON.stringify({ logs, body })).not.toMatch(/private-|private\.test|secret/);
    }
  });

  it.each(["application/x-ndjson", "application/json"])("lets generation outlive the normal handler deadline for %s", async (accept) => {
    const workspace: ApiHandler = async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { statusCode: 200, body: { status: "complete" } };
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false, httpBoundary: httpBoundary({ handlerExecutionTimeoutMs: 20 }) });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const response = await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {}, headers: { accept } });
    expect(response.statusCode).toBe(200);
    const finished = logs.filter((entry) => entry["event"] === "generation.finished");
    expect(finished).toEqual([expect.objectContaining({ statusCode: 200, outcome: "completed" })]);
    expect(finished[0]).not.toHaveProperty("timeoutMs");
  });

  it("isolates concurrent generations and deduplicates repeated progress", async () => {
    const workspace: ApiHandler = async (_raw, _identity, _signal, onProgress) => {
      onProgress?.(generationProgress);
      onProgress?.(generationProgress);
      await new Promise((resolve) => setImmediate(resolve));
      return { statusCode: 201, body: { generation: { status: "completed" } } };
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const responses = await Promise.all([1, 2].map(() => server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {}, headers: { accept: "application/x-ndjson" } })));
    expect(new Set(responses.map((response) => response.headers["x-generation-id"])).size).toBe(2);
    for (const response of responses) {
      const events = logs.filter((entry) => entry["diagnosticId"] === response.headers["x-generation-id"]);
      expect(events.map((entry) => entry["event"])).toEqual(["generation.started", "generation.step", "generation.finished"]);
      expect(events.at(-1)).toMatchObject({ outcome: "completed", statusCode: 201 });
    }
  });

  it("logs final skipped work and safe warning codes even when a completed run has no progress events", async () => {
    const progress = { steps: [{ id: "search", label: "Private research", status: "skipped" }, { id: "artifact", label: "Private artifact", status: "complete" }], sources: [], warnings: [
      { code: "generation_web_search_incomplete", message: "Private upstream response" },
      { code: "untrusted-private-token", message: "Private credential" },
    ] };
    for (const terminalBody of [{ progress }, { generation: { status: "completed", progress } }]) {
      const workspace: ApiHandler = async () => ({ statusCode: 201, body: terminalBody });
      const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
      servers.push(server);
      const logs = captureGenerationLogs(server);
      await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {} });
      const finished = logs.filter(entry => entry["event"] === "generation.finished");
      expect(finished).toEqual([expect.objectContaining({ outcome: "completed", stepCount: 2, completedSteps: 1, skippedSteps: 1, warningCodes: ["generation_web_search_incomplete"] })]);
      expect(JSON.stringify(finished)).not.toMatch(/Private|untrusted-private-token/);
    }
  });

  it("does not log raw thrown exceptions or arbitrary handler failure fields", async () => {
    const workspace: ApiHandler = async () => { throw new Error("private-provider-token"); };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const response = await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {}, headers: { accept: "application/x-ndjson" } });
    expect(logs.filter((entry) => entry["event"] === "generation.finished")).toEqual([expect.objectContaining({ outcome: "failed", failureCode: "generation_failed", statusCode: 500 })]);
    expect(JSON.stringify(logs)).not.toContain("private-provider-token");
    expect(response.body).not.toContain("private-provider-token");
  });

  it.each(["/api/projects/project-1/generations", "/api/projects/project-1/generations/generation-1/resume?boardId=canvas-1", "/api/account/model-connection/generate"])("streams trusted progress and the terminal result for %s", async (url) => {
    const identity = { actorId: "google:user", email: "user@example.test", displayName: "User", authMethod: "google" as const };
    const body = { generation: { status: "completed", progress: generationProgress } };
    const workspace: ApiHandler = vi.fn(async (raw, actor, signal, onProgress) => {
      expect(raw).toEqual({ method: "POST", path: url, body: { intent: "Research and design" } });
      expect(actor).toEqual(identity);
      expect(signal).toBeInstanceOf(AbortSignal);
      onProgress?.(generationProgress);
      return { statusCode: 201, body };
    });
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), auth: authService({ cookieIdentity: identity }), serveStatic: false });
    servers.push(server);
    const response = await server.inject({ method: "POST", url, payload: { intent: "Research and design" }, headers: { accept: "application/x-ndjson" } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/x-ndjson");
    expect(response.headers["vary"]).toBe("Accept");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.body.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { type: "progress", progress: generationProgress },
      { type: "result", statusCode: 201, body },
    ]);
    const legacy = await server.inject({ method: "POST", url, payload: { intent: "Research and design" } });
    expect(legacy.statusCode).toBe(201);
    expect(legacy.headers["content-type"]).toContain("application/json");
    expect(legacy.headers["vary"]).toBe("Accept");
    expect(legacy.json()).toEqual(body);
  });

  it("requires authentication before opening a progress stream", async () => {
    const workspace = vi.fn(async () => ({ statusCode: 200, body: {} }));
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), auth: authService(), serveStatic: false });
    servers.push(server);
    for (const url of ["/api/projects/project-1/generations", "/api/projects/project-1/generations/generation-1/resume", "/api/account/model-connection/generate"]) {
      const response = await server.inject({ method: "POST", url, payload: {}, headers: { accept: "application/x-ndjson" } });
      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toContain("application/json");
    }
    expect(workspace).not.toHaveBeenCalled();
  });

  it.each(["anonymous", "unclaimed", "account"])("delivers progress and cancels a request-bound %s generation on disconnect", async (mode) => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const auth = mode === "anonymous" ? undefined : authService({ cookieIdentity: actor });
    const url = mode === "account" ? "/api/account/model-connection/generate" : "/api/projects/project-1/generations";
    let observedSignal: AbortSignal | undefined;
    const workspace: ApiHandler = async (_raw, _identity, signal, onProgress, _interaction, onClaimed) => {
      observedSignal = signal;
      if (mode !== "unclaimed") onClaimed?.();
      onProgress?.(generationProgress);
      return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false, auth });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const address = await server.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    try {
      const response = await fetch(`${address}${url}`, { method: "POST", headers: { accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}", signal: controller.signal });
      const reader = response.body!.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"type":"progress"');
      expect(observedSignal?.aborted).toBe(false);
      controller.abort();
      await vi.waitFor(() => expect(observedSignal?.aborted).toBe(true));
      await vi.waitFor(() => expect(logs.filter((entry) => entry["event"] === "generation.finished")).toEqual([expect.objectContaining({ statusCode: 499, outcome: "cancelled" })]));
    } finally {
      controller.abort();
    }
  });

  it.each([
    ["application/x-ndjson", "/api/projects/project-1/generations?boardId=canvas-1"],
    ["application/x-ndjson", "/api/projects/project-1/generations/generation-1/resume?boardId=canvas-1"],
    ["application/json", "/api/projects/project-1/generations"],
  ])("keeps a claimed generation active after disconnect and drains only after completion: %s %s", async (accept, url) => {
    const gate = new GenerationDeploymentGate();
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    let observedSignal: AbortSignal | undefined;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const workspace: ApiHandler = async (_raw, _identity, signal, onProgress, _interaction, onClaimed) => {
      observedSignal = signal;
      onClaimed?.();
      onProgress?.(generationProgress);
      await waiting;
      signal!.throwIfAborted();
      onProgress?.({ steps: [], sources: [] });
      return { statusCode: 201, body: { status: "complete" } };
    };
    const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: actor }), apiHandlers: createHandlers({ workspace }), generationDeploymentGate: gate });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    let closed = false;
    server.addHook("onRequest", async (_request, reply) => { reply.raw.once("close", () => { closed = true; }); });
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const client = new AbortController();
    const request = fetch(`${address}${url}`, { method: "POST", headers: { accept, "content-type": "application/json" }, body: JSON.stringify({ intent: "private-prompt" }), signal: client.signal });
    try {
      if (accept === "application/x-ndjson") {
        const first = await (await request).body!.getReader().read();
        expect(new TextDecoder().decode(first.value)).toContain('"type":"progress"');
      } else await vi.waitFor(() => expect(observedSignal).toBeDefined());
      client.abort();
      if (accept === "application/json") await expect(request).rejects.toMatchObject({ name: "AbortError" });
      await vi.waitFor(() => expect(closed).toBe(true));
      expect(observedSignal?.aborted).toBe(false);
      expect(logs.filter(entry => entry["event"] === "generation.detached")).toHaveLength(1);
      expect(logs.some(entry => entry["event"] === "generation.finished")).toBe(false);
      gate.drain("release-a");
      expect(gate.status().activeGenerations).toBe(1);
      release();
      await vi.waitFor(() => expect(gate.status().activeGenerations).toBe(0));
      expect(logs.filter(entry => entry["event"] === "generation.finished")).toEqual([expect.objectContaining({ statusCode: 201, outcome: "completed" })]);
      expect(JSON.stringify(logs)).not.toContain("private-prompt");
    } finally { release(); client.abort(); }
  });

  it.each(["permission", "shutdown"])("stops a detached generation on %s instead of leaving it waiting", async (mode) => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const gate = new GenerationDeploymentGate();
    let observedSignal: AbortSignal | undefined;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let completed = false;
    const workspace: ApiHandler = async (_raw, _identity, signal, onProgress, onInteraction, onClaimed) => {
      observedSignal = signal;
      onClaimed!();
      onProgress!(generationProgress);
      await waiting;
      if (mode === "permission") await onInteraction!({ kind: "permission", toolName: "edit", description: "Apply change" });
      signal!.throwIfAborted();
      completed = true;
      return { statusCode: 201, body: {} };
    };
    const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: actor }), apiHandlers: createHandlers({ workspace }), generationDeploymentGate: gate });
    servers.push(server);
    const logs = captureGenerationLogs(server);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}" });
      await response.body!.cancel();
      await vi.waitFor(() => expect(logs.some(entry => entry["event"] === "generation.detached")).toBe(true));
      expect(observedSignal?.aborted).toBe(false);
      if (mode === "shutdown") await server.close();
      release();
      await vi.waitFor(() => expect(gate.status().activeGenerations).toBe(0));
      expect(observedSignal?.aborted).toBe(true);
      expect(completed).toBe(false);
      expect(logs.filter(entry => entry["event"] === "generation.finished")).toEqual([expect.objectContaining({ statusCode: 499, outcome: "cancelled" })]);
    } finally { release(); }
  });

  it.each(["/api/projects/project-1/generations", "/api/projects/project-1/generations/generation-1/resume?boardId=canvas-1"])("allows a long step to finish without cancelling its provider at %s", async (url) => {
    let observedSignal: AbortSignal | undefined;
    const workspace: ApiHandler = async (_raw, _identity, signal, onProgress) => {
      observedSignal = signal;
      onProgress?.(generationProgress);
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { statusCode: 201, body: { status: "complete" } };
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false, httpBoundary: httpBoundary({ handlerExecutionTimeoutMs: 20 }) });
    servers.push(server);
    const response = await server.inject({ method: "POST", url, payload: {}, headers: { accept: "application/x-ndjson" } });
    const events = response.body.trim().split("\n").map((line) => JSON.parse(line));
    expect(events[0]).toEqual({ type: "progress", progress: generationProgress });
    expect(events[1]).toMatchObject({ type: "result", statusCode: 201, body: { status: "complete" } });
    expect(events).toHaveLength(2);
    expect(observedSignal?.aborted).toBe(false);
  });

  it("emits one terminal failure without exposing internal exception details", async () => {
    const workspace: ApiHandler = async (_raw, _identity, _signal, onProgress) => {
      onProgress?.(generationProgress);
      throw new Error("private-provider-token");
    };
    const server = await createProductServer({ apiHandlers: createHandlers({ workspace }), serveStatic: false });
    servers.push(server);
    const response = await server.inject({ method: "POST", url: "/api/projects/project-1/generations", payload: {}, headers: { accept: "application/x-ndjson" } });
    const events = response.body.trim().split("\n").map((line) => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: "result", statusCode: 500, body: { error: { code: "generation_failed" } } });
    expect(response.body).not.toContain("private-provider-token");
  });
});


describe("bidirectional generation requests", () => {
  it.each(["/api/projects/project-1/generations", "/api/account/model-connection/generate"])("answers a question then rejects a tool through the live stream for %s", async (url) => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const auth = authService();
    auth.authenticate = async (cookie) => cookie === "session=owner" ? actor : cookie === "session=other" ? { ...actor, actorId: "actor-b" } : undefined;
    auth.authenticateGoogleAccessToken = async (header) => header === "Bearer desktop-google-access" ? actor : undefined;
    let executions = 0;
    const workspace: ApiHandler = async (_raw, _identity, _signal, _onProgress, onInteraction) => {
      if (onInteraction === undefined) throw new Error("Interaction handler was not forwarded.");
      expect(await onInteraction({ kind: "question", question: "Choose a platform", choices: ["Web", "Mobile"], allowFreeform: false })).toEqual({ kind: "answer", answer: "Web", wasFreeform: false });
      const response = await onInteraction({ kind: "permission", toolName: "shell", description: "Build the generated page", details: "npm run build" });
      if (response.kind === "permission" && response.approved) executions += 1;
      return { statusCode: 200, body: { document: { kind: "diagram" }, denied: response.kind === "permission" && !response.approved } };
    };
    const server = await createProductServer({ serveStatic: false, auth, apiHandlers: createHandlers({ workspace }), httpBoundary: httpBoundary({ production: true, publicOrigin: "https://canvas.example.com", trustProxyHops: 1 }) });
    servers.push(server);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const account = url.startsWith("/api/account/");
    const credentials: Record<string, string> = account ? { authorization: "Bearer desktop-google-access" } : { cookie: "session=owner", origin: "https://canvas.example.com" };
    const response = await fetch(`${address}${url}`, { method: "POST", headers: { ...credentials, accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}" });
    const reader = response.body!.getReader();
    let buffer = "";
    const next = async (): Promise<Record<string, unknown>> => {
      while (!buffer.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("Generation stream ended early."); buffer += new TextDecoder().decode(chunk.value); }
      const end = buffer.indexOf("\n"); const value = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>; buffer = buffer.slice(end + 1); return value;
    };
    try {
      const question = (await next())["interaction"] as { id: string; kind: string };
      expect(question.kind).toBe("question");
      const replyUrl = `/api/account/generation-interactions/${question.id}`;
      const answer = { kind: "answer", answer: "Web", wasFreeform: false };
      expect((await server.inject({ method: "POST", url: replyUrl, headers: { origin: "https://canvas.example.com" }, payload: answer })).statusCode).toBe(401);
      expect((await server.inject({ method: "POST", url: replyUrl, headers: { origin: "https://canvas.example.com", cookie: "session=other" }, payload: answer })).statusCode).toBe(404);
      expect((await server.inject({ method: "POST", url: replyUrl, headers: credentials, payload: { ...answer, answer: "Invalid" } })).statusCode).toBe(400);
      expect((await server.inject({ method: "POST", url: replyUrl, headers: credentials, payload: answer })).statusCode).toBe(204);
      expect((await server.inject({ method: "POST", url: replyUrl, headers: credentials, payload: answer })).statusCode).toBe(404);
      const permission = (await next())["interaction"] as { id: string; kind: string };
      expect(permission.kind).toBe("permission");
      expect((await server.inject({ method: "POST", url: `/api/account/generation-interactions/${permission.id}`, headers: credentials, payload: { kind: "permission", approved: false } })).statusCode).toBe(204);
      expect(await next()).toEqual({ type: "result", statusCode: 200, body: { document: { kind: "diagram" }, denied: true } });
      expect(executions).toBe(0);
      expect((await server.inject({ method: "POST", url: `${replyUrl}/extra`, headers: { authorization: "Bearer desktop-google-access" }, payload: answer })).statusCode).toBe(403);
    } finally { await reader.cancel(); }
  });
});


it.each(["cancel", "disconnect"])("cleans pending generation questions after %s", async (mode) => {
  const identity = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
  let signal: AbortSignal | undefined;
  const workspace: ApiHandler = async (_raw, _identity, generationSignal, _onProgress, onInteraction, onClaimed) => {
    signal = generationSignal;
    onClaimed!();
    await onInteraction!({ kind: "question", question: "Which architecture?" });
    return { statusCode: 200, body: {} };
  };
  const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: identity }), apiHandlers: createHandlers({ workspace }) });
  servers.push(server);
  const address = await server.listen({ host: "127.0.0.1", port: 0 });
  const response = await fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}" });
  const reader = response.body!.getReader();
  try {
    const first = new TextDecoder().decode((await reader.read()).value);
    const interaction = JSON.parse(first.trim()).interaction as { id: string };
    const replyUrl = `/api/account/generation-interactions/${interaction.id}`;
    if (mode === "cancel") {
      expect((await server.inject({ method: "POST", url: replyUrl, payload: { kind: "cancel" } })).statusCode).toBe(204);
      let tail = "";
      while (true) { const chunk = await reader.read(); if (chunk.done) break; tail += new TextDecoder().decode(chunk.value); }
      expect(JSON.parse(tail.trim())).toMatchObject({ type: "result", statusCode: 499 });
    } else await reader.cancel();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    expect((await server.inject({ method: "POST", url: replyUrl, payload: { kind: "answer", answer: "Too late", wasFreeform: true } })).statusCode).toBe(404);
  } finally { await reader.cancel(); }
});

describe("queued edit interaction bridge", () => {
  it("exposes only the requester task's dialogs and resumes the waiting provider to a candidate", async () => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const auth = authService();
    auth.authenticate = async (cookie) => cookie === "owner" ? actor : cookie === "other" ? { ...actor, actorId: "actor-b" } : undefined;
    const broker = new GenerationInteractionBroker();
    const scope = broker.createTaskScope({ actorId: actor.actorId, taskId: "queued-edit" });
    let candidate: { label: string } | undefined;
    const worker = (async () => {
      try {
        const answer = await scope.onInteraction({ kind: "question", question: "Which label?", choices: ["Primary", "Secondary"], allowFreeform: false });
        const permission = await scope.onInteraction({ kind: "permission", toolName: "edit", description: "Update the chosen label" });
        scope.signal.throwIfAborted();
        if (answer.kind === "answer" && permission.kind === "permission" && permission.approved) candidate = { label: answer.answer };
      } finally { scope.close(); }
    })();
    const server = await createProductServer({ serveStatic: false, auth, apiHandlers: createHandlers(), generationInteractions: broker });
    servers.push(server);
    const pendingUrl = "/api/account/generation-interactions?taskId=queued-edit";
    expect((await server.inject({ url: pendingUrl })).statusCode).toBe(401);
    expect((await server.inject({ url: "/api/account/generation-interactions", headers: { cookie: "owner" } })).statusCode).toBe(400);
    expect((await server.inject({ url: pendingUrl, headers: { cookie: "other" } })).json()).toEqual({ interactions: [] });
    expect((await server.inject({ url: "/api/account/generation-interactions?taskId=other-task", headers: { cookie: "owner" } })).json()).toEqual({ interactions: [] });
    const questionResponse = await server.inject({ url: pendingUrl, headers: { cookie: "owner" } });
    expect(questionResponse.headers["cache-control"]).toBe("no-store");
    const question = questionResponse.json().interactions[0] as { id: string };
    expect(candidate).toBeUndefined();
    const answer = { kind: "answer", answer: "Primary", wasFreeform: false };
    expect((await server.inject({ method: "POST", url: `/api/account/generation-interactions/${question.id}`, headers: { cookie: "other" }, payload: answer })).statusCode).toBe(404);
    expect((await server.inject({ method: "POST", url: `/api/account/generation-interactions/${question.id}`, headers: { cookie: "owner" }, payload: answer })).statusCode).toBe(204);
    const permission = (await server.inject({ url: pendingUrl, headers: { cookie: "owner" } })).json().interactions[0] as { id: string; kind: string };
    expect(permission.kind).toBe("permission"); expect(candidate).toBeUndefined();
    expect((await server.inject({ method: "POST", url: `/api/account/generation-interactions/${permission.id}`, headers: { cookie: "owner" }, payload: { kind: "permission", approved: true } })).statusCode).toBe(204);
    await worker; expect(candidate).toEqual({ label: "Primary" });
    expect((await server.inject({ url: pendingUrl, headers: { cookie: "owner" } })).json()).toEqual({ interactions: [] });
    expect((await server.inject({ method: "POST", url: `/api/account/generation-interactions/${question.id}`, headers: { cookie: "owner" }, payload: answer })).statusCode).toBe(404);
  });

  it("task cancellation and server shutdown abort pending SDK scopes and invalidate replies", async () => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    const broker = new GenerationInteractionBroker();
    const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: actor }), apiHandlers: createHandlers(), generationInteractions: broker });
    servers.push(server);
    for (const mode of ["cancel", "shutdown"] as const) {
      const scope = broker.createTaskScope({ actorId: actor.actorId, taskId: mode });
      const waiting = scope.onInteraction({ kind: "question", question: "Continue editing?" }).catch((error: unknown) => error);
      const id = broker.pending(actor.actorId, mode)[0]!.id;
      if (mode === "cancel") broker.cancelTask(actor.actorId, mode); else await server.close();
      expect(await waiting).toBeInstanceOf(Error); expect(scope.signal.aborted).toBe(true);
      expect(broker.respond(actor.actorId, id, { kind: "answer", answer: "Late", wasFreeform: true })).toBe("unavailable");
    }
  });

  it("aborts an active request dialog before HTTP shutdown waits for the streaming connection", async () => {
    const actor = { actorId: "actor-a", email: "a@example.com", displayName: "A", authMethod: "google" as const };
    let providerSignal: AbortSignal | undefined;
    let completed = false;
    const workspace: ApiHandler = async (_raw, _identity, signal, _progress, interaction) => {
      providerSignal = signal;
      await interaction!({ kind: "question", question: "Wait for a user answer" });
      completed = true;
      return { statusCode: 200, body: {} };
    };
    const server = await createProductServer({ serveStatic: false, auth: authService({ cookieIdentity: actor }), apiHandlers: createHandlers({ workspace }) });
    servers.push(server);
    const address = await server.listen({ host: "127.0.0.1", port: 0 });
    const response = await fetch(`${address}/api/projects/project-1/generations`, { method: "POST", headers: { accept: "application/x-ndjson", "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(10_000) });
    const reader = response.body!.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("interaction");
      const closing = server.close();
      try { for (;;) { const chunk = await reader.read(); if (chunk.done) break; } }
      catch (error) { expect(error).toBeInstanceOf(TypeError); expect((error as Error).message).toBe("terminated"); }
      await closing;
      expect(providerSignal?.aborted).toBe(true); expect(completed).toBe(false);
    } finally { await reader.cancel().catch(() => {}); }
  }, 15_000);
});

describe("HTTP edge performance optimizations", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createStaticFixtureDir(): string {
    const root = mkdtempSync(join(tmpdir(), "canvas-static-perf-"));
    tempDirs.push(root);
    mkdirSync(join(root, "assets"), { recursive: true });

    const html = `<!doctype html><html><head><title>Canvas</title></head><body>${"<div>app</div>".repeat(120)}</body></html>`;
    const js = `export const payload = ${JSON.stringify("canvas-immutable-bundle-".repeat(200))};\n`;
    const css = `.canvas-shell { color: #111; }\n`.repeat(120);
    const small = "console.log('tiny');\n";

    writeFileSync(join(root, "index.html"), html, "utf8");
    writeFileSync(join(root, "index.html.br"), brotliCompressSync(Buffer.from(html, "utf8")));
    writeFileSync(join(root, "index.html.gz"), gzipSync(Buffer.from(html, "utf8")));

    writeFileSync(join(root, "assets", "app-AbCd1234.js"), js, "utf8");
    writeFileSync(join(root, "assets", "app-AbCd1234.js.br"), brotliCompressSync(Buffer.from(js, "utf8")));
    writeFileSync(join(root, "assets", "app-AbCd1234.js.gz"), gzipSync(Buffer.from(js, "utf8")));

    writeFileSync(join(root, "assets", "style-EfGh5678.css"), css, "utf8");
    writeFileSync(join(root, "assets", "tiny-1234.js"), small, "utf8");

    return root;
  }

  it("compresses JSON API responses with brotli or gzip, sets Vary: Accept-Encoding, and skips small, binary, and NDJSON payloads", async () => {
    const largeJson = {
      items: Array.from({ length: 80 }, (_, index) => ({
        id: `item-${index}`,
        title: `Canvas card ${index}`,
        description: "Repeated structured workspace metadata for compression testing.",
      })),
    };
    const largePng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(4_096, 0x42)]);
    const workspace: ApiHandler = vi.fn(async (raw: unknown): Promise<ApiHandlerResponse> => {
      const { path } = raw as { path: string };
      if (path.endsWith("/workspace")) return { statusCode: 200, body: largeJson };
      if (path.endsWith("/canvases")) return { statusCode: 200, body: { ok: true } };
      if (path.endsWith("/content")) {
        return {
          statusCode: 200,
          body: largePng,
          headers: {
            "content-type": "image/png",
            "cache-control": "private, no-store",
            "content-security-policy": "default-src 'none'; img-src data:; sandbox",
          },
        };
      }
      return { statusCode: 200, body: { generation: { status: "completed", data: "x".repeat(4_096) } } };
    });

    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }),
      serveStatic: false,
    });
    servers.push(server);

    const brResponse = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { "accept-encoding": "gzip, deflate, br" },
    });
    expect(brResponse.statusCode).toBe(200);
    expect(brResponse.headers["content-encoding"]).toBe("br");
    expect(brResponse.headers["vary"]).toContain("Accept-Encoding");
    expect(brResponse.headers["cache-control"]).toBe("no-store");
    expect(brResponse.rawPayload.byteLength).toBeLessThan(Buffer.byteLength(JSON.stringify(largeJson)));
    expect(JSON.parse(brotliDecompressSync(brResponse.rawPayload).toString("utf8"))).toEqual(largeJson);

    const gzipResponse = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { "accept-encoding": "gzip" },
    });
    expect(gzipResponse.statusCode).toBe(200);
    expect(gzipResponse.headers["content-encoding"]).toBe("gzip");
    expect(gzipResponse.headers["vary"]).toContain("Accept-Encoding");
    expect(JSON.parse(gunzipSync(gzipResponse.rawPayload).toString("utf8"))).toEqual(largeJson);

    const plainResponse = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { "accept-encoding": "identity" },
    });
    expect(plainResponse.statusCode).toBe(200);
    expect(plainResponse.headers["content-encoding"]).toBeUndefined();
    expect(plainResponse.headers["vary"]).toContain("Accept-Encoding");
    expect(plainResponse.json()).toEqual(largeJson);

    const smallResponse = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/canvases",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(smallResponse.statusCode).toBe(200);
    expect(smallResponse.headers["content-encoding"]).toBeUndefined();
    expect(smallResponse.json()).toEqual({ ok: true });

    const pngResponse = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/image-assets/rev-1/content",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(pngResponse.statusCode).toBe(200);
    expect(pngResponse.headers["content-encoding"]).toBeUndefined();
    expect(pngResponse.headers["cache-control"]).toBe("private, no-store");
    expect(pngResponse.rawPayload).toEqual(largePng);

    const ndjsonResponse = await server.inject({
      method: "POST",
      url: "/api/projects/project-1/generations",
      headers: { accept: "application/x-ndjson", "accept-encoding": "br, gzip" },
      payload: {},
    });
    expect(ndjsonResponse.statusCode).toBe(200);
    expect(ndjsonResponse.headers["content-type"]).toContain("application/x-ndjson");
    expect(ndjsonResponse.headers["content-encoding"]).toBeUndefined();
    expect(ndjsonResponse.headers["vary"]).toBe("Accept");
    expect(ndjsonResponse.body).toContain('"type":"result"');

    // Weakens strong ETags before dynamic compression (RFC 9110 §8.8.3.3) and falls back to gzip >256 KiB
    const strongWorkspace: ApiHandler = vi.fn(async (raw: unknown): Promise<ApiHandlerResponse> => {
      const { path } = raw as { path: string };
      if (path.includes("/artifact-resources/")) {
        return {
          statusCode: 200,
          body: JSON.stringify({ data: "compressible-json-resource-".repeat(200) }),
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-canvas-content-hash": "sha256:strongtag0123",
          },
        };
      }
      if (path.endsWith("/workspace")) {
        return {
          statusCode: 200,
          body: { huge: "large-workspace-entry-".repeat(15_000) },
          headers: { etag: '"strong-workspace-etag"' },
        };
      }
      return { statusCode: 200, body: {} };
    });
    const etagServer = await createProductServer({
      apiHandlers: createHandlers({ workspace: strongWorkspace }),
      serveStatic: false,
    });
    servers.push(etagServer);
    const compressedStrong = await etagServer.inject({
      method: "GET",
      url: "/api/projects/project-1/artifact-resources/sha256%3Astrongtag0123?artifactId=a&revisionId=r",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(compressedStrong.statusCode).toBe(200);
    expect(compressedStrong.headers["content-encoding"]).toBe("br");
    expect(compressedStrong.headers["etag"]).toBe('W/"sha256:strongtag0123"');
    expect(compressedStrong.headers["cache-control"]).toBe("private, max-age=31536000, immutable");

    const largeFallback = await etagServer.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(largeFallback.statusCode).toBe(200);
    expect(largeFallback.headers["content-encoding"]).toBe("gzip");
    expect(largeFallback.headers["etag"]).toBe('W/"strong-workspace-etag"');
  });

  it("serves precompressed static assets with immutable caching under /assets/* and no-cache on index.html and SPA fallback", async () => {
    const staticRoot = createStaticFixtureDir();
    const server = await createProductServer({
      serveStatic: true,
      staticRoot,
      httpBoundary: httpBoundary({
        production: true,
        publicOrigin: "https://canvas.example.test",
        trustProxyHops: 1,
      }),
    });
    servers.push(server);

    const assetBr = await server.inject({
      method: "GET",
      url: "/assets/app-AbCd1234.js",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(assetBr.statusCode).toBe(200);
    expect(assetBr.headers["content-encoding"]).toBe("br");
    expect(assetBr.headers["content-type"]).toContain("javascript");
    expect(assetBr.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(assetBr.headers["vary"]).toContain("Accept-Encoding");
    expect(assetBr.headers["etag"]).toBeTruthy();
    expect(assetBr.headers["x-content-type-options"]).toBe("nosniff");
    expect(assetBr.headers["x-frame-options"]).toBe("DENY");
    expect(assetBr.headers["strict-transport-security"]).toBe("max-age=31536000");
    expect(brotliDecompressSync(assetBr.rawPayload).toString("utf8")).toContain("canvas-immutable-bundle-");

    const assetGz = await server.inject({
      method: "GET",
      url: "/assets/app-AbCd1234.js",
      headers: { "accept-encoding": "gzip" },
    });
    expect(assetGz.statusCode).toBe(200);
    expect(assetGz.headers["content-encoding"]).toBe("gzip");
    expect(assetGz.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(assetGz.headers["vary"]).toContain("Accept-Encoding");
    expect(gunzipSync(assetGz.rawPayload).toString("utf8")).toContain("canvas-immutable-bundle-");

    const assetPlain = await server.inject({
      method: "GET",
      url: "/assets/style-EfGh5678.css",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(assetPlain.statusCode).toBe(200);
    expect(assetPlain.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

    const indexResp = await server.inject({
      method: "GET",
      url: "/",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(indexResp.statusCode).toBe(200);
    expect(indexResp.headers["content-encoding"]).toBe("br");
    expect(indexResp.headers["content-type"]).toContain("text/html");
    expect(indexResp.headers["cache-control"]).toBe("no-cache");
    expect(indexResp.headers["vary"]).toContain("Accept-Encoding");
    expect(indexResp.headers["etag"]).toBeTruthy();
    expect(brotliDecompressSync(indexResp.rawPayload).toString("utf8")).toContain("<title>Canvas</title>");

    const spaFallback = await server.inject({
      method: "GET",
      url: "/canvas/some-board-id",
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(spaFallback.statusCode).toBe(200);
    expect(spaFallback.headers["content-encoding"]).toBe("br");
    expect(spaFallback.headers["cache-control"]).toBe("no-cache");
    expect(spaFallback.headers["etag"]).toBeTruthy();

    // Sidecar .br/.gz files must not be directly exposed as static routes
    const directBr = await server.inject({ method: "GET", url: "/assets/app-AbCd1234.js.br" });
    expect(directBr.headers["content-type"]).toContain("text/html");
    expect(directBr.headers["cache-control"]).toBe("no-cache");
  });

  it("supports post-auth ETag and 304 Not Modified on heavy GET endpoints while preserving no-store and security headers", async () => {
    const identity = {
      actorId: "owner-1",
      email: "owner@example.test",
      displayName: "Owner",
      authMethod: "google" as const,
    };
    let workspaceVersion = 1;
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const resourceBytes = Buffer.from("immutable-artifact-resource-payload-".repeat(50), "utf8");
    const workspace: ApiHandler = vi.fn(async (raw: unknown): Promise<ApiHandlerResponse> => {
      const { path } = raw as { path: string };
      if (path.endsWith("/workspace")) {
        return {
          statusCode: 200,
          body: {
            version: workspaceVersion,
            nodes: Array.from({ length: 60 }, (_, i) => ({
              id: `node-${i}`,
              title: `Workspace card ${i}`,
              text: "structured-node-data-for-etag-and-compression-testing",
            })),
          },
        };
      }
      if (path.endsWith("/canvases")) {
        return { statusCode: 200, body: { canvases: [{ id: "c-1", title: "Main" }] } };
      }
      if (path.endsWith("/artifact-library")) {
        return { statusCode: 200, body: { artifacts: [{ id: "a-1", kind: "poster" }] } };
      }
      if (path.includes("/artifact-resources/")) {
        return {
          statusCode: 200,
          body: resourceBytes,
          headers: {
            "content-type": "application/octet-stream",
            "x-canvas-content-hash": "sha256:abcdef0123456789",
          },
        };
      }
      if (path.endsWith("/content")) {
        return {
          statusCode: 200,
          body: pngBytes,
          headers: {
            "content-type": "image/png",
            "cache-control": "private, no-store",
            "content-security-policy": "default-src 'none'; img-src data:; sandbox",
          },
        };
      }
      return { statusCode: 200, body: {} };
    });

    const auth = authService({ cookieIdentity: identity });
    const server = await createProductServer({
      apiHandlers: createHandlers({ workspace }),
      auth,
      serveStatic: false,
    });
    servers.push(server);

    // Unauthenticated request with wildcard If-None-Match must still get 401 (post-auth check!)
    vi.mocked(auth.authenticate).mockResolvedValueOnce(undefined);
    const unauth = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { "if-none-match": "*" },
    });
    expect(unauth.statusCode).toBe(401);
    expect(workspace).not.toHaveBeenCalled();

    // Workspace weak ETag + 304 + comma-separated / W/ / quote stripping + cache-control: no-store
    const wsFirst = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { cookie: "canvas_session=valid", "accept-encoding": "br" },
    });
    expect(wsFirst.statusCode).toBe(200);
    expect(wsFirst.headers["cache-control"]).toBe("no-store");
    expect(wsFirst.headers["content-encoding"]).toBe("br");
    const wsEtag = wsFirst.headers["etag"];
    expect(typeof wsEtag).toBe("string");
    expect(wsEtag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/u);

    const strippedTag = `"${String(wsEtag).replace(/^W\//u, "").replaceAll('"', "")}"`;
    const ws304 = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: {
        cookie: "canvas_session=valid",
        "accept-encoding": "br",
        "if-none-match": `"other-etag", ${strippedTag}`,
      },
    });
    expect(ws304.statusCode).toBe(304);
    expect(ws304.rawPayload.byteLength).toBe(0);
    expect(ws304.headers["etag"]).toBe(wsEtag);
    expect(ws304.headers["cache-control"]).toBe("no-store");
    expect(ws304.headers["content-encoding"]).toBeUndefined();
    expect(ws304.headers["x-content-type-options"]).toBe("nosniff");
    expect(ws304.headers["x-frame-options"]).toBe("DENY");

    // Mutated workspace changes ETag and returns 200 with fresh payload
    workspaceVersion = 2;
    const wsUpdated = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { cookie: "canvas_session=valid", "if-none-match": String(wsEtag) },
    });
    expect(wsUpdated.statusCode).toBe(200);
    expect(wsUpdated.headers["etag"]).not.toBe(wsEtag);
    expect(wsUpdated.json().version).toBe(2);

    // Artifact resource uses content hash as strong ETag and allows private immutable caching
    const resFirst = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/artifact-resources/sha256%3Aabcdef0123456789?artifactId=a&revisionId=r",
      headers: { cookie: "canvas_session=valid" },
    });
    expect(resFirst.statusCode).toBe(200);
    expect(resFirst.headers["etag"]).toBe('"sha256:abcdef0123456789"');
    expect(resFirst.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    const res304 = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/artifact-resources/sha256%3Aabcdef0123456789?artifactId=a&revisionId=r",
      headers: { cookie: "canvas_session=valid", "if-none-match": 'W/"sha256:abcdef0123456789"' },
    });
    expect(res304.statusCode).toBe(304);
    expect(res304.rawPayload.byteLength).toBe(0);
    expect(res304.headers["cache-control"]).toBe("private, max-age=31536000, immutable");

    // Image asset content preserves private, no-store and supports ETag / 304
    const imgFirst = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/image-assets/rev-42/content",
      headers: { cookie: "canvas_session=valid" },
    });
    expect(imgFirst.statusCode).toBe(200);
    expect(imgFirst.headers["cache-control"]).toBe("private, no-store");
    expect(imgFirst.headers["etag"]).toBeTruthy();
    const img304 = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/image-assets/rev-42/content",
      headers: { cookie: "canvas_session=valid", "if-none-match": String(imgFirst.headers["etag"]) },
    });
    expect(img304.statusCode).toBe(304);
    expect(img304.rawPayload.byteLength).toBe(0);
    expect(img304.headers["cache-control"]).toBe("private, no-store");

    // Image asset content with x-canvas-content-hash upgrades to private immutable caching
    const imgHashedWorkspace: ApiHandler = vi.fn(async () => ({
      statusCode: 200,
      body: pngBytes,
      headers: {
        "content-type": "image/png",
        "cache-control": "private, no-store",
        "x-canvas-content-hash": "sha256:img0123456789abcdef",
      },
    }));
    const imgHashedServer = await createProductServer({
      apiHandlers: createHandlers({ workspace: imgHashedWorkspace }),
      auth: authService({ cookieIdentity: identity }),
      serveStatic: false,
    });
    servers.push(imgHashedServer);
    const imgHashed = await imgHashedServer.inject({
      method: "GET",
      url: "/api/projects/project-1/image-assets/rev-42/content",
      headers: { cookie: "canvas_session=valid" },
    });
    expect(imgHashed.statusCode).toBe(200);
    expect(imgHashed.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(imgHashed.headers["etag"]).toBe('"sha256:img0123456789abcdef"');
    const imgHashed304 = await imgHashedServer.inject({
      method: "GET",
      url: "/api/projects/project-1/image-assets/rev-42/content",
      headers: { cookie: "canvas_session=valid", "if-none-match": '"sha256:img0123456789abcdef"' },
    });
    expect(imgHashed304.statusCode).toBe(304);
    expect(imgHashed304.headers["cache-control"]).toBe("private, max-age=31536000, immutable");

    // Canvases and artifact-library support ETag + wildcard If-None-Match -> 304
    for (const url of ["/api/projects/project-1/canvases", "/api/projects/project-1/artifact-library"]) {
      const first = await server.inject({ method: "GET", url, headers: { cookie: "canvas_session=valid" } });
      expect(first.statusCode).toBe(200);
      expect(first.headers["etag"]).toBeTruthy();
      expect(first.headers["cache-control"]).toBe("no-store");
      const second = await server.inject({
        method: "GET",
        url,
        headers: { cookie: "canvas_session=valid", "if-none-match": "*" },
      });
      expect(second.statusCode).toBe(304);
      expect(second.rawPayload.byteLength).toBe(0);
      expect(second.headers["cache-control"]).toBe("no-store");
    }
  });

  it("caches authenticated Google sessions with bounded TTL/LRU and immediately invalidates on logout", async () => {
    let currentTimeMs = Date.parse("2026-08-01T02:00:00.000Z");
    const attempts = new Map<string, GoogleAuthLoginAttempt>();
    const identities = new Map<string, GoogleAuthIdentity>();
    const sessions = new Map<string, { actorId: string; expiresAt: string }>();
    const store: GoogleAuthStore = {
      async createLoginAttempt(attempt) { attempts.set(attempt.stateHash, attempt); },
      async consumeLoginAttempt(stateHash, nowIso) {
        const attempt = attempts.get(stateHash);
        if (attempt === undefined || attempt.expiresAt <= nowIso) return undefined;
        attempts.delete(stateHash);
        return attempt;
      },
      async upsertIdentity(input) {
        const existing = identities.get(input.googleSubject);
        const identity: GoogleAuthIdentity = {
          actorId: existing?.actorId ?? input.actorId,
          googleSubject: input.googleSubject,
          email: input.email,
          displayName: input.displayName,
        };
        identities.set(input.googleSubject, identity);
        return identity;
      },
      async createSession(input) { sessions.set(input.tokenHash, { actorId: input.actorId, expiresAt: input.expiresAt }); },
      getSession: vi.fn(async (tokenHash: string, nowIso: string): Promise<GoogleAuthSession | undefined> => {
        const session = sessions.get(tokenHash);
        if (session === undefined || session.expiresAt <= nowIso) return undefined;
        const identity = [...identities.values()].find((item) => item.actorId === session.actorId);
        return identity === undefined ? undefined : { ...identity, expiresAt: session.expiresAt };
      }),
      async revokeSession(tokenHash) { sessions.delete(tokenHash); },
    };

    const auth = createGoogleAuthService({
      store,
      googleEnabled: true,
      clientId: "canvas.apps.googleusercontent.com",
      clientSecret: "google-secret",
      redirectUri: "https://canvas.example.com/api/auth/google/callback",
      allowedEmails: ["owner@example.com"],
      allowedDomains: [],
      sessionTtlMs: 3_000,
      sessionCacheTtlMs: 5_000,
      sessionCacheMaxEntries: 2,
      cookieSecure: true,
      developmentAuth: false,
      developmentActorId: "human-demo",
      now: () => new Date(currentTimeMs),
      exchangeCode: async () => ({ idToken: "id-token" }),
      verifyIdToken: async () => ({
        googleSubject: "google-subject-1",
        email: "owner@example.com",
        displayName: "Canvas Owner",
      }),
    });

    const login = async () => {
      const started = await auth.beginGoogleLogin("/");
      const stateMatch = /canvas_oauth_state=([^;]+)/u.exec(started.stateCookie)!;
      const completed = await auth.completeGoogleLogin(
        { code: "code", state: stateMatch[1]! },
        `canvas_oauth_state=${stateMatch[1]!}`,
      );
      const sessionMatch = /canvas_session=([^;]+)/u.exec(completed.sessionCookie)!;
      return `canvas_session=${sessionMatch[1]!}`;
    };

    const cookie1 = await login();
    // Session cached on login / first lookup avoids repeated DB hits within TTL
    const first = await auth.authenticate(cookie1);
    const second = await auth.authenticate(cookie1);
    expect(first).toBeDefined();
    expect(second).toEqual(first);
    expect(store.getSession).toHaveBeenCalledTimes(0);

    // Bounded LRU eviction when maxEntries = 2
    const cookie2 = await login();
    const cookie3 = await login();
    // cookie1 was evicted by login #2/#3 (and upsertIdentity also cleared prior entries for actor)
    expect(await auth.authenticate(cookie3)).toEqual(first);
    expect(store.getSession).toHaveBeenCalledTimes(0);
    expect(await auth.authenticate(cookie2)).toEqual(first);
    expect(store.getSession).toHaveBeenCalledTimes(1);
    expect(await auth.authenticate(cookie2)).toEqual(first);
    expect(store.getSession).toHaveBeenCalledTimes(1);

    // Immediate invalidation on logout
    await auth.logout(cookie2);
    expect(await auth.authenticate(cookie2)).toBeUndefined();
    expect(store.getSession).toHaveBeenCalledTimes(2);

    // Session cache entry is capped by session.expiresAt (3_000ms < 5_000ms cache TTL)
    currentTimeMs += 3_001;
    expect(await auth.authenticate(cookie3)).toBeUndefined();
    expect(store.getSession).toHaveBeenCalledTimes(3);
  });
});
