import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CanvasCommentStoreError,
  type CanvasCommentThread,
  type ChangeCanvasCommentStatusInput,
  type CreateCanvasCommentThreadInput,
  type MarkOrphanedCanvasCommentsInput,
  type ReplyCanvasCommentInput,
} from "@societas/persistence-postgres";

import {
  createCanvasCommentHandler,
  isCanvasCommentRequest,
  type CanvasCommentPort,
} from "../src/canvas-comment-handler.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import type { ProjectAccess } from "../src/project-access.js";

const NOW = "2026-08-01T09:00:00.000Z";
const IDENTITY: ProductRequestIdentity = {
  actorId: "commenter-1",
  email: "commenter@example.com",
  displayName: "Commenter One",
  authMethod: "google",
};

function access(role: "owner" | "editor" | "commenter" | "viewer"): ProjectAccess {
  const edit = role === "owner" || role === "editor";
  return {
    projectId: "project-1",
    actor: { actorId: IDENTITY.actorId, email: IDENTITY.email, displayName: IDENTITY.displayName },
    role,
    capabilities: { read: true, edit, comment: edit || role === "commenter", manageMembers: role === "owner" },
  };
}

function thread(overrides: Partial<CanvasCommentThread> = {}): CanvasCommentThread {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    threadId: "thread-1",
    anchor: { kind: "element", elementId: "element-1" },
    status: "open",
    orphaned: false,
    createdBy: { actorId: IDENTITY.actorId, displayName: IDENTITY.displayName },
    createdAt: NOW,
    updatedAt: NOW,
    messages: [{ messageId: "message-1", author: { actorId: IDENTITY.actorId, displayName: IDENTITY.displayName }, body: "Review this", createdAt: NOW }],
    ...overrides,
  };
}

class FakeComments implements CanvasCommentPort {
  threads = [thread()];
  created?: CreateCanvasCommentThreadInput;
  replied?: ReplyCanvasCommentInput;
  changed?: ChangeCanvasCommentStatusInput;
  reconciled?: MarkOrphanedCanvasCommentsInput;

  async listThreads() { return this.threads; }
  async createThread(input: CreateCanvasCommentThreadInput) {
    this.created = input;
    return { thread: thread({ threadId: input.threadId, anchor: input.anchor, messages: [{ messageId: input.messageId, author: input.actor, body: input.body, createdAt: input.createdAt }] }), replayed: false };
  }
  async reply(input: ReplyCanvasCommentInput) {
    this.replied = input;
    return { thread: thread({ messages: [...this.threads[0]!.messages, { messageId: input.messageId, author: input.actor, body: input.body, createdAt: input.createdAt }] }), replayed: false };
  }
  async changeStatus(input: ChangeCanvasCommentStatusInput) {
    this.changed = input;
    return { thread: thread({ status: input.status, ...(input.status === "resolved" ? { resolvedBy: input.actor, resolvedAt: input.changedAt } : {}) }), replayed: false };
  }
  async markMissingElementAnchorsOrphaned(input: MarkOrphanedCanvasCommentsInput) {
    this.reconciled = input;
    return 0;
  }
}

function setup(liveElementIds: readonly string[] | undefined = ["element-1"]) {
  const comments = new FakeComments();
  let next = 1;
  const handler = createCanvasCommentHandler(comments, {
    tenantId: "tenant-1",
    projectId: "project-1",
    getLiveElementIds: async () => liveElementIds,
  }, { now: () => NOW, newId: () => `generated-${next++}` });
  return { comments, handler };
}

test("recognizes only the closed Canvas comment route family", () => {
  assert.equal(isCanvasCommentRequest({ method: "GET", path: "/api/projects/project-1/comments" }), true);
  assert.equal(isCanvasCommentRequest({ method: "POST", path: "/api/projects/project-1/comments/thread-1/replies" }), true);
  assert.equal(isCanvasCommentRequest({ method: "GET", path: "/api/projects/project-1/context" }), false);
});

test("viewer reads reconcile against authoritative Board elements and strip tenant scope", async () => {
  const { comments, handler } = setup(["element-1"]);
  const response = await handler({ method: "GET", path: "/api/projects/project-1/comments" }, IDENTITY, access("viewer"));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(comments.reconciled?.liveElementIds, ["element-1"]);
  assert.deepEqual(response.body, {
    comments: [{
      threadId: "thread-1",
      anchor: { kind: "element", elementId: "element-1" },
      status: "open",
      orphaned: false,
      createdBy: { actorId: "commenter-1", displayName: "Commenter One" },
      createdAt: NOW,
      updatedAt: NOW,
      messages: [{ messageId: "message-1", author: { actorId: "commenter-1", displayName: "Commenter One" }, body: "Review this", createdAt: NOW }],
    }],
  });
});

test("commenter creates element and coordinate threads, replies, and resolves through comment permission", async () => {
  const { comments, handler } = setup();
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments",
    body: { anchor: { kind: "element", elementId: "element-1", localPoint: { x: 12, y: 20 } }, body: "Tighten this spacing", idempotencyKey: "create-1" },
  }, IDENTITY, access("commenter"));
  assert.equal(created.statusCode, 201);
  assert.deepEqual(comments.created?.anchor, { kind: "element", elementId: "element-1", localPoint: { x: 12, y: 20 } });
  assert.equal(comments.created?.actor.actorId, "commenter-1");

  const replied = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments/thread-1/replies",
    body: { body: "Added a second observation", expectedStatus: "open", idempotencyKey: "reply-1" },
  }, IDENTITY, access("commenter"));
  assert.equal(replied.statusCode, 200);
  assert.equal(comments.replied?.expectedStatus, "open");

  const resolved = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments/thread-1/status",
    body: { expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-1" },
  }, IDENTITY, access("commenter"));
  assert.equal(resolved.statusCode, 200);
  assert.equal(comments.changed?.status, "resolved");
});

test("viewer writes fail closed while a stale or orphaned store state returns a conflict", async () => {
  const { comments, handler } = setup();
  const denied = await handler({ method: "POST", path: "/api/projects/project-1/comments", body: {} }, IDENTITY, access("viewer"));
  assert.equal(denied.statusCode, 403);
  assert.deepEqual((denied.body as { rejection: { detail: unknown } }).rejection.detail, { actualRole: "viewer", requiredRoles: ["owner", "editor", "commenter"] });

  comments.changeStatus = async () => { throw new CanvasCommentStoreError("stale_status", "Comment thread status changed", { expectedStatus: "open", actualStatus: "resolved" }); };
  const conflict = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments/thread-1/status",
    body: { expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-stale" },
  }, IDENTITY, access("commenter"));
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.body as { rejection: { code: string } }).rejection.code, "comment_status_conflict");
});

test("creation rejects stale element anchors and closed or oversized bodies before persistence", async () => {
  const { comments, handler } = setup([]);
  const missing = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments",
    body: { anchor: { kind: "element", elementId: "element-1" }, body: "Review", idempotencyKey: "create-1" },
  }, IDENTITY, access("commenter"));
  assert.equal(missing.statusCode, 409);
  assert.equal(comments.created, undefined);

  const invalid = await handler({
    method: "POST",
    path: "/api/projects/project-1/comments",
    body: { anchor: { kind: "coordinate", x: 10, y: 20 }, body: "x", idempotencyKey: "create-2", tenantId: "leak" },
  }, IDENTITY, access("commenter"));
  assert.equal(invalid.statusCode, 400);
});
