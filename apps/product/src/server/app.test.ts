import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createProductServer,
  type ApiHandler,
  type ProductApiHandlers,
} from "./app";
import type { ProductAuthService } from "./google-auth";

const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];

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

const routeCases = [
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

describe("product server", () => {
  it("reports healthy status", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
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
    ["graph list", "GET", "/api/v1/projects/project-1/graphs", "workflowGraph", "/api/projects/project-1/workflows", undefined],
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
    }, identity);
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
    });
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
    expect(workspace).toHaveBeenCalledWith({ method: "POST", path: "/api/projects/project-1/image-assets/uploads", body });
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
    });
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
    });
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
    });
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
    expect(agentLifecycle).toHaveBeenCalledWith({ method: "GET", path: url });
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
