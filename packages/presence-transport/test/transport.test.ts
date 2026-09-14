import assert from "node:assert/strict";
import test from "node:test";

import {
  InMemoryPersistenceAdapter,
  type OutboxEventDraft,
} from "@societas/persistence-ports";
import type { JobPresenceStatus } from "@societas/presence-projection";

import {
  createPresenceRequestHandler,
  decodePresenceRequest,
  handlePresenceRequest,
  type PresenceTransportResponse,
} from "../src/index.js";

const BOARD_ID = "board-1";
const BOARD_PATH = `/api/boards/${BOARD_ID}/presence`;

test("personal board presence decodes board, job and member IDs without accepting path separators", () => {
  assert.deepEqual(decodePresenceRequest({ method: "GET", path: "/api/boards/board%3Aone/presence/jobs" }), {
    kind: "listActiveJobs", boardId: "board:one",
  });
  assert.deepEqual(decodePresenceRequest({ method: "GET", path: "/api/boards/board%3Aone/presence/jobs/job%3Aone" }), {
    kind: "getJobPresence", boardId: "board:one", jobId: "job:one",
  });
  assert.deepEqual(decodePresenceRequest({ method: "GET", path: "/api/boards/board%3Aone/presence/members/google%3Aone" }), {
    kind: "listJobsForMember", boardId: "board:one", memberId: "google:one",
  });
  for (const segment of ["bad%", "bad%ZZ", "board%2Fother"]) {
    assert.throws(() => decodePresenceRequest({ method: "GET", path: `/api/boards/${segment}/presence/jobs` }));
  }
});

function presenceEvent(
  sequence: number,
  jobId: string,
  memberId: string,
  status: JobPresenceStatus,
  boardId: string | null = BOARD_ID,
  type = "diagram",
): OutboxEventDraft {
  return {
    eventId: `presence-${sequence}`,
    eventType: "agent.job.presence.changed",
    tenantId: "tenant-1",
    projectId: "project-1",
    ...(boardId === null ? {} : { boardId }),
    actorId: memberId,
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: { jobId, memberId, type, status },
    createdAt: `2026-07-16T00:00:${String(sequence).padStart(2, "0")}.000Z`,
  };
}

function nonPresenceEvent(sequence: number): OutboxEventDraft {
  return {
    eventId: `board-${sequence}`,
    eventType: "board.transaction.accepted",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: BOARD_ID,
    actorId: "member-1",
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: {
      prompt: "private prompt",
      content: "private content",
      cost: 42,
    },
    createdAt: `2026-07-16T00:00:${String(sequence).padStart(2, "0")}.000Z`,
  };
}

function get(path: string): Record<string, unknown> {
  return { method: "GET", path };
}

function rejectionCode(response: PresenceTransportResponse): string | undefined {
  if (!("rejection" in response.body)) return undefined;
  return response.body.rejection.code;
}

async function append(
  adapter: InMemoryPersistenceAdapter,
  ...events: OutboxEventDraft[]
): Promise<void> {
  for (const event of events) {
    await adapter.appendOutboxEvent(event);
  }
}

test("active jobs rebuild from mixed full-history outbox events", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(
    adapter,
    presenceEvent(1, "job-queued", "member-1", "queued"),
    nonPresenceEvent(2),
    presenceEvent(3, "job-running", "member-2", "running"),
    presenceEvent(4, "job-done", "member-1", "done"),
  );

  const response = await handlePresenceRequest(get(`${BOARD_PATH}/jobs`), {
    port: adapter,
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    jobs: [
      {
        jobId: "job-queued",
        memberId: "member-1",
        type: "diagram",
        status: "queued",
        updatedAt: "2026-07-16T00:00:01.000Z",
      },
      {
        jobId: "job-running",
        memberId: "member-2",
        type: "diagram",
        status: "running",
        updatedAt: "2026-07-16T00:00:03.000Z",
      },
    ],
  });
  const serialized = JSON.stringify(response.body);
  assert.equal(serialized.includes("prompt"), false);
  assert.equal(serialized.includes("content"), false);
  assert.equal(serialized.includes("cost"), false);
});

test("job detail returns a coarse hit and a structured 404 miss", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.appendOutboxEvent(
    presenceEvent(1, "job-1", "member-1", "running", BOARD_ID, "image"),
  );

  const hit = await handlePresenceRequest(get(`${BOARD_PATH}/jobs/job-1`), {
    port: adapter,
  });
  assert.equal(hit.statusCode, 200);
  assert.deepEqual(hit.body, {
    job: {
      jobId: "job-1",
      memberId: "member-1",
      type: "image",
      status: "running",
      updatedAt: "2026-07-16T00:00:01.000Z",
    },
  });
  assert.deepEqual(Object.keys("job" in hit.body ? hit.body.job : {}).sort(), [
    "jobId",
    "memberId",
    "status",
    "type",
    "updatedAt",
  ]);

  const miss = await handlePresenceRequest(get(`${BOARD_PATH}/jobs/missing`), {
    port: adapter,
  });
  assert.equal(miss.statusCode, 404);
  assert.deepEqual(miss.body, {
    rejection: {
      code: "presence_not_found",
      message: "job presence was not found",
      detail: { jobId: "missing" },
    },
  });
});

test("member query returns active and terminal jobs for only that member", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(
    adapter,
    presenceEvent(1, "job-1", "member-1", "queued"),
    presenceEvent(2, "job-2", "member-2", "running"),
    presenceEvent(3, "job-3", "member-1", "failed"),
  );

  const response = await handlePresenceRequest(
    get(`${BOARD_PATH}/members/member-1`),
    { port: adapter },
  );

  assert.equal(response.statusCode, 200);
  assert.deepEqual(
    "jobs" in response.body
      ? response.body.jobs.map((job) => [job.jobId, job.status])
      : [],
    [
      ["job-1", "queued"],
      ["job-3", "failed"],
    ],
  );
});

test("board filtering excludes other-board and unscoped presence", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(
    adapter,
    presenceEvent(1, "job-board-1", "member-1", "running", BOARD_ID),
    presenceEvent(2, "job-board-2", "member-2", "running", "board-2"),
    presenceEvent(3, "job-unscoped", "member-3", "running", null),
  );

  const list = await handlePresenceRequest(get(`${BOARD_PATH}/jobs`), {
    port: adapter,
  });
  assert.deepEqual(
    "jobs" in list.body ? list.body.jobs.map((job) => job.jobId) : [],
    ["job-board-1"],
  );

  for (const hiddenJobId of ["job-board-2", "job-unscoped"]) {
    const hidden = await handlePresenceRequest(
      get(`${BOARD_PATH}/jobs/${hiddenJobId}`),
      { port: adapter },
    );
    assert.equal(hidden.statusCode, 404);
    assert.equal(rejectionCode(hidden), "presence_not_found");
  }
});

test("each request rebuilds from the full current history", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await adapter.appendOutboxEvent(
    presenceEvent(1, "job-1", "member-1", "queued"),
  );
  let readCount = 0;
  const port = {
    listOutboxEventsAfter: async () => {
      readCount += 1;
      return adapter.listOutboxEventsAfter();
    },
  };

  const first = await handlePresenceRequest(get(`${BOARD_PATH}/jobs`), { port });
  assert.deepEqual(
    "jobs" in first.body ? first.body.jobs.map((job) => job.jobId) : [],
    ["job-1"],
  );
  await append(
    adapter,
    presenceEvent(2, "job-1", "member-1", "done"),
    presenceEvent(3, "job-2", "member-1", "running"),
  );

  const second = await handlePresenceRequest(get(`${BOARD_PATH}/jobs`), { port });
  assert.deepEqual(
    "jobs" in second.body ? second.body.jobs.map((job) => job.jobId) : [],
    ["job-2"],
  );
  assert.equal(readCount, 2);
});

test("published history survives a restart-style transport reconstruction", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(
    adapter,
    presenceEvent(1, "job-1", "member-1", "queued"),
    presenceEvent(2, "job-1", "member-1", "running"),
    presenceEvent(3, "job-2", "member-2", "failed"),
  );
  await adapter.markOutboxEventPublished(
    "presence-1",
    "2026-07-16T00:01:01.000Z",
  );
  await adapter.markOutboxEventPublished(
    "presence-2",
    "2026-07-16T00:01:02.000Z",
  );

  const beforeRestart = await handlePresenceRequest(
    get(`${BOARD_PATH}/jobs/job-1`),
    { port: adapter },
  );
  const restartedPorts = {
    port: {
      listOutboxEventsAfter: (afterSequence?: number) =>
        adapter.listOutboxEventsAfter(afterSequence),
    },
  };
  const afterRestart = await handlePresenceRequest(
    get(`${BOARD_PATH}/jobs/job-1`),
    restartedPorts,
  );
  const terminalAfterRestart = await handlePresenceRequest(
    get(`${BOARD_PATH}/members/member-2`),
    restartedPorts,
  );

  assert.deepEqual(afterRestart, beforeRestart);
  assert.deepEqual(afterRestart, {
    statusCode: 200,
    body: {
      job: {
        jobId: "job-1",
        memberId: "member-1",
        type: "diagram",
        status: "running",
        updatedAt: "2026-07-16T00:00:02.000Z",
      },
    },
  });
  assert.deepEqual(
    "jobs" in terminalAfterRestart.body
      ? terminalAfterRestart.body.jobs.map((job) => [job.jobId, job.status])
      : [],
    [["job-2", "failed"]],
  );
});

test("full-history events fold in sequence order even when the source returns them out of order", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(
    adapter,
    presenceEvent(1, "job-1", "member-1", "queued"),
    presenceEvent(2, "job-1", "member-1", "running"),
    presenceEvent(3, "job-1", "member-1", "done"),
  );
  const history = await adapter.listOutboxEventsAfter();
  const response = await handlePresenceRequest(
    get(`${BOARD_PATH}/jobs/job-1`),
    {
      port: {
        listOutboxEventsAfter: async () => [...history].reverse(),
      },
    },
  );

  assert.equal(response.statusCode, 200);
  assert.equal("job" in response.body ? response.body.job.status : undefined, "done");
});

test("envelope, method, body, and route errors map to 400", async (t) => {
  const adapter = new InMemoryPersistenceAdapter();
  const cases: Array<[string, unknown, string]> = [
    ["envelope", null, "$"],
    ["missing path", { method: "GET" }, "$.path"],
    ["method", { method: "POST", path: `${BOARD_PATH}/jobs` }, "$.method"],
    [
      "body key",
      { method: "GET", path: `${BOARD_PATH}/jobs`, body: undefined },
      "$.body",
    ],
    [
      "extra key",
      { method: "GET", path: `${BOARD_PATH}/jobs`, query: {} },
      "$.query",
    ],
    [
      "route",
      { method: "GET", path: `/api/boards//presence/jobs` },
      "$.path",
    ],
  ];

  for (const [name, raw, path] of cases) {
    await t.test(name, async () => {
      const response = await handlePresenceRequest(raw, { port: adapter });
      assert.equal(response.statusCode, 400);
      assert.equal(rejectionCode(response), "invalid_request");
      assert.equal(
        "rejection" in response.body
          ? response.body.rejection.detail["path"]
          : undefined,
        path,
      );
    });
  }
});

test("unknown source failures are rethrown", async () => {
  const sentinel = new Error("unexpected outbox read failure");
  await assert.rejects(
    handlePresenceRequest(get(`${BOARD_PATH}/jobs`), {
      port: {
        listOutboxEventsAfter: async () => {
          throw sentinel;
        },
      },
    }),
    (error: unknown) => error === sentinel,
  );
});

test("shared handler incrementally projects outbox history and coalesces concurrent refreshes", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  await append(adapter, presenceEvent(1, "job-1", "member-1", "queued"));
  const cursors: Array<number | undefined> = [];
  const handler = createPresenceRequestHandler({
    port: {
      async listOutboxEventsAfter(afterSequence?: number) {
        cursors.push(afterSequence);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return adapter.listOutboxEventsAfter(afterSequence);
      },
    },
  });
  const [first, concurrent] = await Promise.all([
    handler(get(`${BOARD_PATH}/jobs/job-1`)),
    handler(get(`${BOARD_PATH}/jobs/job-1`)),
  ]);
  assert.deepEqual(concurrent, first);
  assert.deepEqual(cursors, [-1]);

  await append(adapter, presenceEvent(2, "job-1", "member-1", "running"));
  const advanced = await handler(get(`${BOARD_PATH}/jobs/job-1`));
  assert.equal("job" in advanced.body ? advanced.body.job.status : undefined, "running");
  assert.deepEqual(cursors, [-1, 1]);
});
