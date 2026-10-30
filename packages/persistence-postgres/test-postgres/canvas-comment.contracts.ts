import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "pg";

import {
  CanvasCommentStoreError,
  createPgSqlClient,
  PostgresCanvasCommentStore,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const NOW = "2026-08-01T09:00:00.000Z";
const LATER = "2026-08-01T10:00:00.000Z";
const LATEST = "2026-08-01T11:00:00.000Z";
const OWNER = { actorId: "owner-1", displayName: "Owner One" } as const;
const COMMENTER = { actorId: "commenter-1", displayName: "Commenter One" } as const;

function createInput(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    threadId: "thread-1",
    messageId: "message-1",
    eventId: "event-1",
    actor: OWNER,
    anchor: { kind: "element", elementId: "element-1", localPoint: { x: 24, y: 18 } },
    body: "Please align this section with the opening frame.",
    idempotencyKey: "create-thread-1",
    createdAt: NOW,
    ...overrides,
  } as const;
}

function expectStoreError(code: CanvasCommentStoreError["code"]): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof CanvasCommentStoreError);
    assert.equal(error.code, code);
    return true;
  };
}

export function registerCanvasCommentContracts(harness: PostgresContractHarness): void {
  test("[CC06] database cleanup waits for a pool's delayed client disconnect and preserves idle errors", async () => {
    let disconnectRequested!: () => void;
    let allowDisconnect!: () => void;
    const requested = new Promise<void>((resolve) => { disconnectRequested = resolve; });
    const allowed = new Promise<void>((resolve) => { allowDisconnect = resolve; });
    const errors: string[] = [];
    const cleanup = harness.withDatabase(async (database) => {
      const secondPool = database.createPool(1);
      secondPool.on("error", (error) => { errors.push(error.message); });
      secondPool.on("connect", (client) => {
        const connection = client as typeof client & Pick<Client, "end">;
        const end = connection.end.bind(connection);
        connection.end = ((callback?: () => void) => {
          disconnectRequested();
          return allowed.then(() => callback === undefined ? end() : end(callback));
        }) as typeof connection.end;
      });
      try {
        await secondPool.query("SELECT 1");
      } finally {
        await secondPool.end();
      }
    }, { migrate: false });
    try {
      await Promise.race([requested, cleanup.then(() => { throw new Error("cleanup completed without closing the client"); })]);
      // Pool.end() can resolve before its client has disconnected. Keep that
      // socket open long enough to detect a premature forced database drop.
      const completedEarly = await Promise.race([
        cleanup.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
      ]);
      assert.equal(completedEarly, false, "database cleanup must wait for PostgreSQL clients to disconnect");
    } finally {
      allowDisconnect();
      await cleanup;
    }
    assert.deepEqual(errors, [], "database cleanup must not cause or suppress idle pool errors");
  });

  test("[CC05] legacy and separate boards isolate listing, replay, replies, status changes, and orphan reconciliation", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasCommentStore(database.client);
      const legacy = await store.createThread(createInput());
      const boardA = { ...createInput({ threadId: "thread-a", messageId: "message-a", eventId: "event-a" }), boardId: "board-a" };
      const boardB = { ...createInput({ threadId: "thread-b", messageId: "message-b", eventId: "event-b" }), boardId: "board-b" };
      const createdA = await store.createThread(boardA);
      const createdB = await store.createThread(boardB);
      assert.equal(createdA.replayed, false);
      assert.equal(createdB.replayed, false);
      assert.equal((await store.createThread(boardA)).replayed, true);
      assert.equal(createdA.thread.boardId, "board-a");
      assert.deepEqual(await store.listThreads("tenant-1", "project-1"), [legacy.thread]);
      assert.deepEqual(await store.listThreads("tenant-1", "project-1", "board-a"), [createdA.thread]);
      assert.deepEqual(await store.listThreads("tenant-1", "project-1", "board-b"), [createdB.thread]);
      assert.deepEqual(await store.listThreads("tenant-2", "project-1", "board-a"), []);
      assert.deepEqual(await store.listThreads("tenant-1", "project-2", "board-a"), []);
      const reply = { tenantId: "tenant-1", projectId: "project-1", boardId: "board-a", threadId: "thread-a", messageId: "reply-a", eventId: "reply-event-a", actor: OWNER, body: "Only board A", expectedStatus: "open" as const, idempotencyKey: "shared-reply", createdAt: LATER };
      assert.equal((await store.reply(reply)).thread.messages.length, 2);
      assert.equal((await store.reply(reply)).replayed, true);
      await assert.rejects(store.reply({ ...reply, boardId: "board-b" }), expectStoreError("missing_record"));
      const legacyReply = { ...reply };
      Reflect.deleteProperty(legacyReply, "boardId");
      await assert.rejects(store.reply(legacyReply), expectStoreError("missing_record"));
      const resolution = { tenantId: "tenant-1", projectId: "project-1", boardId: "board-a", threadId: "thread-a", eventId: "resolve-a", actor: OWNER, expectedStatus: "open" as const, status: "resolved" as const, idempotencyKey: "shared-status", changedAt: LATER };
      assert.equal((await store.changeStatus(resolution)).thread.status, "resolved");
      await assert.rejects(store.changeStatus({ ...resolution, boardId: "board-b" }), expectStoreError("missing_record"));
      const orphaned = await store.markMissingElementAnchorsOrphaned({ tenantId: "tenant-1", projectId: "project-1", boardId: "board-b", liveElementIds: [], actor: OWNER, occurredAt: LATEST, newEventId: () => "orphan-b" });
      assert.equal(orphaned, 1);
      const reloaded = new PostgresCanvasCommentStore(database.client);
      assert.equal((await reloaded.listThreads("tenant-1", "project-1", "board-b"))[0]?.orphaned, true);
      assert.equal((await reloaded.listThreads("tenant-1", "project-1", "board-a"))[0]?.orphaned, false);
      assert.deepEqual(await reloaded.listThreads("tenant-1", "project-1"), [legacy.thread]);
      const writes = await database.client.query("SELECT board_id, count(*)::int AS count FROM canvas_comment_write_idempotency GROUP BY board_id ORDER BY board_id NULLS FIRST");
      assert.deepEqual(writes.rows, [{ board_id: null, count: 1 }, { board_id: "board-a", count: 3 }, { board_id: "board-b", count: 1 }]);
    });
  });

  test("[CC01] creates an anchored thread once, replays exactly, and isolates Project reads", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasCommentStore(database.client);
      const created = await store.createThread(createInput());
      const replay = await store.createThread(createInput({ threadId: "ignored", messageId: "ignored", eventId: "ignored", createdAt: LATER }));

      assert.equal(created.replayed, false);
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.thread, created.thread);
      assert.deepEqual(created.thread.anchor, { kind: "element", elementId: "element-1", localPoint: { x: 24, y: 18 } });
      assert.equal(created.thread.messages.length, 1);
      assert.deepEqual(await new PostgresCanvasCommentStore(database.client).listThreads("tenant-1", "project-1"), [created.thread]);
      assert.deepEqual(await store.listThreads("tenant-2", "project-1"), []);
      assert.deepEqual(await store.listThreads("tenant-1", "project-2"), []);
      await assert.rejects(
        store.createThread(createInput({ body: "A different body" })),
        expectStoreError("conflicting_record"),
      );
    });
  });

  test("[CC02] concurrent replies remain ordered durable messages while closed threads reject replies", async () => {
    await harness.withDatabase(async (database) => {
      const primary = new PostgresCanvasCommentStore(database.client);
      await primary.createThread(createInput());
      const secondPool = database.createPool(2);
      try {
        const secondary = new PostgresCanvasCommentStore(createPgSqlClient(secondPool));
        const replies = await Promise.all([
          primary.reply({
            tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1",
            messageId: "message-2", eventId: "event-2", actor: COMMENTER,
            body: "I will update the alignment.", expectedStatus: "open",
            idempotencyKey: "reply-2", createdAt: LATER,
          }),
          secondary.reply({
            tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1",
            messageId: "message-3", eventId: "event-3", actor: OWNER,
            body: "Keep the spacing at 24 pixels.", expectedStatus: "open",
            idempotencyKey: "reply-3", createdAt: LATEST,
          }),
        ]);
        assert.equal(replies.every((reply) => !reply.replayed), true);
        const durable = (await primary.listThreads("tenant-1", "project-1"))[0]!;
        assert.deepEqual(durable.messages.map((message) => message.messageId), ["message-1", "message-2", "message-3"]);

        await primary.changeStatus({
          tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "event-4",
          actor: OWNER, expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-1", changedAt: LATEST,
        });
        await assert.rejects(primary.reply({
          tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1",
          messageId: "message-4", eventId: "event-5", actor: COMMENTER,
          body: "This reply is stale.", expectedStatus: "open", idempotencyKey: "reply-stale", createdAt: LATEST,
        }), expectStoreError("stale_status"));
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[CC03] status changes use optimistic expectations, replay, and allow a normal reopen", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasCommentStore(database.client);
      await store.createThread(createInput({ anchor: { kind: "coordinate", x: 420, y: 260 } }));
      const resolved = await store.changeStatus({
        tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "event-2",
        actor: OWNER, expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-1", changedAt: LATER,
      });
      const replay = await store.changeStatus({
        tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "ignored",
        actor: OWNER, expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-1", changedAt: LATEST,
      });
      assert.equal(resolved.thread.status, "resolved");
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.thread, resolved.thread);
      await assert.rejects(store.changeStatus({
        tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "event-stale",
        actor: OWNER, expectedStatus: "open", status: "resolved", idempotencyKey: "resolve-stale", changedAt: LATEST,
      }), expectStoreError("stale_status"));

      const reopened = await store.changeStatus({
        tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "event-3",
        actor: COMMENTER, expectedStatus: "resolved", status: "open", idempotencyKey: "reopen-1", changedAt: LATEST,
      });
      assert.equal(reopened.thread.status, "open");
      assert.equal(reopened.thread.resolvedAt, undefined);
    });
  });

  test("[CC04] deleted element anchors become durable resolved orphan history exactly once", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresCanvasCommentStore(database.client);
      await store.createThread(createInput());
      await store.createThread(createInput({
        threadId: "thread-2", messageId: "message-2", eventId: "event-2",
        anchor: { kind: "element", elementId: "element-live" }, idempotencyKey: "create-thread-2",
      }));
      await store.createThread(createInput({
        threadId: "thread-3", messageId: "message-3", eventId: "event-3",
        anchor: { kind: "coordinate", x: 10, y: 20 }, idempotencyKey: "create-thread-3",
      }));
      let event = 10;
      const first = await store.markMissingElementAnchorsOrphaned({
        tenantId: "tenant-1", projectId: "project-1", liveElementIds: ["element-live"],
        actor: { actorId: "system:board", displayName: "Canvas" }, occurredAt: LATER,
        newEventId: () => `event-${event++}`,
      });
      const second = await store.markMissingElementAnchorsOrphaned({
        tenantId: "tenant-1", projectId: "project-1", liveElementIds: ["element-live"],
        actor: { actorId: "system:board", displayName: "Canvas" }, occurredAt: LATEST,
        newEventId: () => `event-${event++}`,
      });
      assert.equal(first, 1);
      assert.equal(second, 0);
      const threads = await store.listThreads("tenant-1", "project-1");
      const orphaned = threads.find((thread) => thread.threadId === "thread-1")!;
      assert.equal(orphaned.status, "resolved");
      assert.equal(orphaned.orphaned, true);
      assert.equal(threads.find((thread) => thread.threadId === "thread-2")?.orphaned, false);
      assert.equal(threads.find((thread) => thread.threadId === "thread-3")?.orphaned, false);
      await assert.rejects(store.changeStatus({
        tenantId: "tenant-1", projectId: "project-1", threadId: "thread-1", eventId: "event-reopen",
        actor: OWNER, expectedStatus: "resolved", status: "open", idempotencyKey: "reopen-orphan", changedAt: LATEST,
      }), expectStoreError("orphaned_thread"));
      const orphanEvents = await database.pool.query("SELECT event_type FROM canvas_comment_activity WHERE event_type = 'thread_orphaned'");
      assert.equal(orphanEvents.rowCount, 1);
    });
  });
}
