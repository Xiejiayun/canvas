import assert from "node:assert/strict";
import test from "node:test";

import type { OutboxEvent } from "@societas/persistence-ports";

import {
  PresenceProjectionRejected,
  projectPresenceFromOutbox,
  type JobPresenceStatus,
  type PresenceProjectionResult,
} from "../src/index.js";

function event(
  sequence: number,
  jobId: string,
  memberId: string,
  status: JobPresenceStatus,
  type = "diagram",
): OutboxEvent {
  return {
    eventId: `event-${sequence}`,
    sequence,
    eventType: "agent.job.presence.changed",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: memberId,
    correlationId: `correlation-${sequence}`,
    causationId: `causation-${sequence}`,
    payload: { jobId, memberId, type, status },
    createdAt: `2026-07-16T00:00:${String(sequence).padStart(2, "0")}.000Z`,
  };
}

async function rejection(
  action: () => Promise<unknown>,
): Promise<PresenceProjectionRejected> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof PresenceProjectionRejected);
    return error;
  }
  assert.fail("expected presence projection rejection");
}

function assertPrivateFieldsAbsent(result: PresenceProjectionResult): void {
  const values = [
    result.readModel.getJobPresence("job-1"),
    ...result.readModel.listActiveJobs(),
    ...result.readModel.listJobsForMember("member-1"),
  ].filter((value) => value !== undefined);
  for (const value of values) {
    assert.equal("prompt" in value, false);
    assert.equal("content" in value, false);
    assert.equal("cost" in value, false);
    assert.equal("provider" in value, false);
    assert.equal("candidate" in value, false);
  }
}

test("empty source yields an empty defensive read model", async () => {
  const result = await projectPresenceFromOutbox([]);
  assert.deepEqual(result.projectedEventIds, []);
  assert.equal(result.readModel.getJobPresence("missing"), undefined);
  assert.deepEqual(result.readModel.listActiveJobs(), []);
  assert.deepEqual(result.readModel.listJobsForMember("member-1"), []);
  assert.equal(Object.isFrozen(result.readModel), true);
  assert.equal(Object.isFrozen(result.projectedEventIds), true);
});

test("single job exposes only coarse presence metadata", async () => {
  const result = await projectPresenceFromOutbox([
    event(1, "job-1", "member-1", "running"),
  ]);
  assert.deepEqual(result.readModel.getJobPresence("job-1"), {
    jobId: "job-1",
    memberId: "member-1",
    type: "diagram",
    status: "running",
    updatedAt: "2026-07-16T00:00:01.000Z",
  });
  assert.deepEqual(result.projectedEventIds, ["event-1"]);
  assertPrivateFieldsAbsent(result);
});

test("multiple members query independently and active jobs sort by sequence", async () => {
  const result = await projectPresenceFromOutbox([
    event(3, "job-3", "member-1", "done"),
    event(2, "job-2", "member-2", "running", "image"),
    event(1, "job-1", "member-1", "queued", "layout"),
  ]);
  assert.deepEqual(
    result.readModel.listActiveJobs().map(({ jobId }) => jobId),
    ["job-1", "job-2"],
  );
  assert.deepEqual(
    result.readModel.listJobsForMember("member-1").map(({ jobId }) => jobId),
    ["job-1", "job-3"],
  );
});

test("higher sequences mirror status progress and allow terminal requeue", async () => {
  const progressed = await projectPresenceFromOutbox([
    event(3, "job-1", "member-1", "done"),
    event(1, "job-1", "member-1", "queued"),
    event(2, "job-1", "member-1", "running"),
  ]);
  assert.equal(progressed.readModel.getJobPresence("job-1")?.status, "done");
  assert.deepEqual(progressed.projectedEventIds, ["event-1", "event-2", "event-3"]);

  const failed = await projectPresenceFromOutbox([
    event(4, "job-1", "member-1", "failed"),
  ], { previous: progressed });
  const requeued = await projectPresenceFromOutbox([
    event(5, "job-1", "member-1", "queued"),
  ], { previous: failed });
  assert.equal(requeued.readModel.getJobPresence("job-1")?.status, "queued");
  assert.deepEqual(requeued.projectedEventIds, [
    "event-1",
    "event-2",
    "event-3",
    "event-4",
    "event-5",
  ]);
});

test("incremental projection deduplicates event ids and ignores lower job sequences", async () => {
  const first = await projectPresenceFromOutbox([
    event(10, "job-1", "member-1", "running"),
  ]);
  const duplicate = event(10, "job-1", "member-1", "failed");
  const older = event(9, "job-1", "member-1", "queued");
  const newer = event(11, "job-2", "member-2", "running");
  const next = await projectPresenceFromOutbox([duplicate, older, newer], {
    previous: first,
  });
  assert.equal(next.readModel.getJobPresence("job-1")?.status, "running");
  assert.equal(next.readModel.getJobPresence("job-2")?.status, "running");
  assert.deepEqual(next.projectedEventIds, ["event-10", "event-11"]);
  assert.deepEqual(first.projectedEventIds, ["event-10"]);

  const advanced = await projectPresenceFromOutbox([
    event(20, "job-1", "member-1", "queued"),
  ], { previous: next });
  assert.equal(advanced.readModel.getJobPresence("job-1")?.status, "queued");
  assert.deepEqual(advanced.projectedEventIds, ["event-10", "event-11", "event-20"]);
});

test("non-presence events are skipped without job inference", async () => {
  const boardEvent = {
    ...event(1, "job-1", "member-1", "done"),
    eventType: "board.transaction.accepted",
    payload: { transaction: { actor: { actorId: "member-1", actorType: "agent" } } },
  } as unknown as OutboxEvent;
  const result = await projectPresenceFromOutbox([boardEvent]);
  assert.deepEqual(result.projectedEventIds, []);
  assert.equal(result.readModel.getJobPresence("job-1"), undefined);
});

test("closed event and payload validation reports JSONPath rejections", async () => {
  assert.equal(
    (await rejection(() => projectPresenceFromOutbox({}))).rejection.path,
    "$",
  );

  const extraEvent = { ...event(1, "job-1", "member-1", "queued"), extra: true };
  const extraEventError = await rejection(() => projectPresenceFromOutbox([extraEvent]));
  assert.equal(extraEventError.rejection.code, "forbidden_field");
  assert.equal(extraEventError.rejection.path, "$[0].extra");

  const missing = event(2, "job-1", "member-1", "queued") as unknown as {
    payload: Record<string, unknown>;
  };
  delete missing.payload.memberId;
  assert.equal(
    (await rejection(() => projectPresenceFromOutbox([missing]))).rejection.path,
    "$[0].payload.memberId",
  );

  const badStatus = event(3, "job-1", "member-1", "queued") as unknown as {
    payload: Record<string, unknown>;
  };
  badStatus.payload.status = "succeeded";
  const badStatusError = await rejection(() => projectPresenceFromOutbox([badStatus]));
  assert.equal(badStatusError.rejection.code, "unsupported_value");
  assert.equal(badStatusError.rejection.path, "$[0].payload.status");
});

test("sensitive payload fields hard-reject and never enter any read model path", async () => {
  const seed = await projectPresenceFromOutbox([
    event(1, "job-1", "member-1", "running"),
  ]);
  const privateEvent = event(2, "job-2", "member-1", "queued") as unknown as {
    payload: Record<string, unknown>;
  };
  privateEvent.payload.prompt = "secret prompt";
  privateEvent.payload.content = { candidate: "secret content" };
  privateEvent.payload.cost = 42;

  const error = await rejection(() =>
    projectPresenceFromOutbox([privateEvent], { previous: seed }),
  );
  assert.equal(error.rejection.code, "forbidden_field");
  assert.equal(error.rejection.path, "$[0].payload.prompt");
  assert.equal(seed.readModel.getJobPresence("job-2"), undefined);
  assertPrivateFieldsAbsent(seed);
});

test("duplicate outbox sequences reject while prior results remain unchanged", async () => {
  const first = event(1, "job-1", "member-1", "queued");
  const second = {
    ...event(2, "job-2", "member-2", "running"),
    sequence: 1,
  };
  const error = await rejection(() => projectPresenceFromOutbox([first, second]));
  assert.equal(error.rejection.code, "invalid_value");
  assert.equal(error.rejection.path, "$[1].sequence");
});
