import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import {
  changeCanvasCommentStatus,
  createCanvasComment,
  loadCanvasComments,
  mergeCommentThreads,
  parseCanvasComments,
  replyToCanvasComment,
} from "./canvas-comments.js";

const NOW = "2026-08-01T09:00:00.000Z";

function comment(overrides: Record<string, unknown> = {}) {
  return {
    threadId: "thread-1",
    anchor: { kind: "element", elementId: "element-1", localPoint: { x: 10, y: 20 } },
    status: "open",
    orphaned: false,
    createdBy: { actorId: "commenter-1", displayName: "Commenter One" },
    createdAt: NOW,
    updatedAt: NOW,
    messages: [{ messageId: "message-1", author: { actorId: "commenter-1", displayName: "Commenter One" }, body: "Review this", createdAt: NOW }],
    ...overrides,
  };
}

afterEach(() => { Reflect.deleteProperty(globalThis, "fetch"); });

test("parses closed element, coordinate, resolved, and orphaned comment states", () => {
  const resolved = comment({
    threadId: "thread-2",
    anchor: { kind: "coordinate", x: 320, y: 240 },
    status: "resolved",
    resolvedBy: { actorId: "owner-1", displayName: "Owner One" },
    resolvedAt: NOW,
  });
  const orphaned = comment({
    threadId: "thread-3",
    anchor: { kind: "element", elementId: "deleted-1" },
    status: "resolved",
    orphaned: true,
    resolvedBy: { actorId: "system:board", displayName: "Canvas" },
    resolvedAt: NOW,
  });
  const parsed = parseCanvasComments({ comments: [comment(), resolved, orphaned] });
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0]?.anchor, { kind: "element", elementId: "element-1", localPoint: { x: 10, y: 20 } });
  assert.deepEqual(parsed[1]?.anchor, { kind: "coordinate", x: 320, y: 240 });
  assert.equal(parsed[2]?.orphaned, true);
});

test("merges overlapping discussion reads and writes by ID, recency and open status", () => {
  const [updated, resolved, unchanged] = parseCanvasComments({ comments: [
    comment({ updatedAt: "2026-08-01T10:00:00.000Z" }),
    comment({
      threadId: "thread-2", status: "resolved", updatedAt: "2026-08-01T09:01:00.000Z",
      resolvedBy: { actorId: "owner", displayName: "Owner" }, resolvedAt: "2026-08-01T09:01:00.000Z",
    }),
    comment({ threadId: "thread-3" }),
  ] });
  const listed = parseCanvasComments({ comments: [comment({ threadId: "thread-2" }), comment({ threadId: "thread-3" }), updated] });
  const saved = parseCanvasComments({ comments: [comment(), resolved, comment({ threadId: "thread-4" })] });
  assert.deepEqual(mergeCommentThreads(listed, saved), [updated, unchanged, saved[2], resolved]);
  assert.equal(listed[0]?.status, "open");
});

test("rejects internal scope leaks and incoherent resolution state", () => {
  assert.throws(() => parseCanvasComments({ comments: [comment({ tenantId: "tenant-1" })] }), /not closed/);
  assert.throws(() => parseCanvasComments({ comments: [comment({ status: "resolved" })] }), /resolution is incoherent/);
  assert.throws(() => parseCanvasComments({ comments: [comment({ orphaned: true })] }), /orphan state is incoherent|resolution is incoherent/);
});

test("loads and writes the exact comment routes and optimistic status fields", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), ...(init === undefined ? {} : { init }) });
    if (String(input).endsWith("/comments") && init?.method === undefined) return new Response(JSON.stringify({ comments: [comment()] }), { status: 200 });
    return new Response(JSON.stringify({ comment: comment(), replayed: false }), { status: init?.method === "POST" ? 201 : 200 });
  }) as typeof fetch;

  assert.equal((await loadCanvasComments("project/1")).length, 1);
  await createCanvasComment("project/1", { anchor: { kind: "coordinate", x: 10, y: 20 }, body: "New", idempotencyKey: "create-1" });
  await replyToCanvasComment("project/1", "thread/1", "Reply", "reply-1");
  await changeCanvasCommentStatus("project/1", "thread/1", "open", "resolved", "status-1");

  assert.deepEqual(calls.map((call) => call.url), [
    "/api/projects/project%2F1/comments",
    "/api/projects/project%2F1/comments",
    "/api/projects/project%2F1/comments/thread%2F1/replies",
    "/api/projects/project%2F1/comments/thread%2F1/status",
  ]);
  assert.deepEqual(JSON.parse(String(calls[2]?.init?.body)), { body: "Reply", expectedStatus: "open", idempotencyKey: "reply-1" });
  assert.deepEqual(JSON.parse(String(calls[3]?.init?.body)), { expectedStatus: "open", status: "resolved", idempotencyKey: "status-1" });
});

test("surfaces server rejection messages", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ rejection: { message: "The selected canvas element no longer exists." } }), { status: 409 })) as typeof fetch;
  await assert.rejects(loadCanvasComments("project-1"), /selected canvas element no longer exists/);
});
