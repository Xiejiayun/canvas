import assert from "node:assert/strict";
import test from "node:test";

import type {
  AgentAttempt,
  AgentTask,
  AgentTaskStatus,
  AgentAttemptStatus,
} from "@societas/agent-contracts";
import {
  InMemoryPersistenceAdapter,
  PersistenceRejected,
  type OutboxEvent,
} from "@societas/persistence-ports";
import { projectPresenceFromOutbox } from "@societas/presence-projection";

import {
  emitJobPresenceEvent,
  JobPresenceEmitterRejected,
  type CoarseJobPresenceStatus,
  type EmitJobPresenceEventInput,
  type JobPresenceOutboxPort,
} from "../src/index.js";

const CREATED_AT = "2026-07-16T00:00:00.000Z";

function task(status: AgentTaskStatus): AgentTask {
  return {
    id: "task-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "member-1",
    capability: "diagram",
    structuredIntent: { prompt: "private structured intent" },
    rawPromptRef: "private-prompt-ref",
    selectionProjection: {
      selectedElementIds: ["element-1"],
      pinnedContextRevisionId: "context-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "context-1",
    baseBoardRevision: 0,
    visibility: "private",
    status,
    createdAt: CREATED_AT,
  };
}

function attempt(status: AgentAttemptStatus): AgentAttempt {
  const value: AgentAttempt = {
    id: "attempt-1",
    taskId: "task-1",
    attemptNumber: 1,
    providerId: "private-provider",
    modelOrAgentId: "private-model",
    capabilityContractVersion: "v1",
    status,
    inputProjectionHash: "private-input-hash",
  };
  if (status === "running") value.startedAt = "2026-07-16T00:00:01.000Z";
  if (
    status === "succeeded" ||
    status === "failed" ||
    status === "timed_out" ||
    status === "cancelled"
  ) {
    value.startedAt = "2026-07-16T00:00:01.000Z";
    value.finishedAt = "2026-07-16T00:00:02.000Z";
  }
  return value;
}

function input(
  source: EmitJobPresenceEventInput["source"],
  sequence = 1,
): EmitJobPresenceEventInput {
  return {
    source,
    context: {
      tenantId: "tenant-1",
      eventId: `event-${sequence}`,
      sequence,
      correlationId: `trace-${sequence}`,
      causationId: `transition-${sequence}`,
      createdAt: `2026-07-16T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    },
  };
}

class CapturePort implements JobPresenceOutboxPort {
  events: OutboxEvent[] = [];

  async appendOutboxEvent(event: OutboxEvent): Promise<void> {
    this.events.push(event);
  }
}

async function emittedStatus(
  source: EmitJobPresenceEventInput["source"],
): Promise<CoarseJobPresenceStatus> {
  const event = await emitJobPresenceEvent(input(source), new CapturePort());
  return (event.payload as { status: CoarseJobPresenceStatus }).status;
}

async function emitterRejection(
  action: () => Promise<unknown>,
): Promise<JobPresenceEmitterRejected> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof JobPresenceEmitterRejected);
    return error;
  }
  assert.fail("expected job presence emitter rejection");
}

const TASK_STATUS_CASES: readonly [AgentTaskStatus, CoarseJobPresenceStatus][] = [
  ["created", "queued"],
  ["planning", "queued"],
  ["queued", "queued"],
  ["running", "running"],
  ["ready", "done"],
  ["ready_with_partial_candidates", "done"],
  ["failed", "failed"],
  ["timed_out", "failed"],
  ["cancelled", "failed"],
];

for (const [sourceStatus, expected] of TASK_STATUS_CASES) {
  test(`task ${sourceStatus} maps to coarse ${expected}`, async () => {
    assert.equal(await emittedStatus({ kind: "task", task: task(sourceStatus) }), expected);
  });
}

const ATTEMPT_STATUS_CASES: readonly [AgentAttemptStatus, CoarseJobPresenceStatus][] = [
  ["queued", "queued"],
  ["running", "running"],
  ["succeeded", "done"],
  ["failed", "failed"],
  ["timed_out", "failed"],
  ["cancelled", "failed"],
];

for (const [sourceStatus, expected] of ATTEMPT_STATUS_CASES) {
  test(`attempt ${sourceStatus} maps to coarse ${expected}`, async () => {
    assert.equal(
      await emittedStatus({
        kind: "attempt",
        task: task("running"),
        attempt: attempt(sourceStatus),
      }),
      expected,
    );
  });
}

test("identity derives from task while trace metadata remains server-injected", async () => {
  const event = await emitJobPresenceEvent(
    input({ kind: "attempt", task: task("running"), attempt: attempt("running") }, 7),
    new CapturePort(),
  );
  assert.deepEqual(event, {
    eventId: "event-7",
    sequence: 7,
    eventType: "agent.job.presence.changed",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "member-1",
    correlationId: "trace-7",
    causationId: "transition-7",
    payload: {
      jobId: "task-1",
      memberId: "member-1",
      type: "diagram",
      status: "running",
    },
    createdAt: "2026-07-16T00:00:07.000Z",
  });
});

test("payload is exactly four coarse keys and excludes all private source fields", async () => {
  const event = await emitJobPresenceEvent(
    input({ kind: "attempt", task: task("running"), attempt: attempt("succeeded") }),
    new CapturePort(),
  );
  assert.deepEqual(Object.keys(event.payload as object).sort(), [
    "jobId",
    "memberId",
    "status",
    "type",
  ]);
  const serialized = JSON.stringify(event);
  for (const privateValue of [
    "private structured intent",
    "private-prompt-ref",
    "private-provider",
    "private-model",
    "private-input-hash",
  ]) {
    assert.equal(serialized.includes(privateValue), false);
  }
});

test("attempt must belong to the task job", async () => {
  const mismatched = attempt("queued");
  mismatched.taskId = "task-2";
  const error = await emitterRejection(() =>
    emitJobPresenceEvent(
      input({ kind: "attempt", task: task("queued"), attempt: mismatched }),
      new CapturePort(),
    ),
  );
  assert.equal(error.rejection.code, "invalid_value");
  assert.equal(error.rejection.path, "$.source.attempt.taskId");
});

test("input and server-owned context are closed and validated", async () => {
  const extra = { ...input({ kind: "task", task: task("queued") }), extra: true };
  assert.equal(
    (await emitterRejection(() => emitJobPresenceEvent(extra, new CapturePort()))).rejection.path,
    "$.extra",
  );

  const badSequence = input({ kind: "task", task: task("queued") }) as unknown as {
    context: Record<string, unknown>;
  };
  badSequence.context.sequence = -1;
  const sequenceError = await emitterRejection(() =>
    emitJobPresenceEvent(badSequence, new CapturePort()),
  );
  assert.equal(sequenceError.rejection.code, "invalid_value");
  assert.equal(sequenceError.rejection.path, "$.context.sequence");

  const missingTrace = input({ kind: "task", task: task("queued") }) as unknown as {
    context: Record<string, unknown>;
  };
  delete missingTrace.context.causationId;
  assert.equal(
    (await emitterRejection(() => emitJobPresenceEvent(missingTrace, new CapturePort()))).rejection.path,
    "$.context.causationId",
  );
});

test("same-input retry is idempotent and same event id with different data conflicts", async () => {
  const port = new InMemoryPersistenceAdapter();
  const queued = input({ kind: "task", task: task("queued") });
  await emitJobPresenceEvent(queued, port);
  await emitJobPresenceEvent(queued, port);
  assert.equal((await port.listPendingOutboxEvents()).length, 1);

  const changed = input({ kind: "task", task: task("running") });
  await assert.rejects(
    () => emitJobPresenceEvent(changed, port),
    (error: unknown) => {
      assert.ok(error instanceof PersistenceRejected);
      assert.equal(error.rejection.code, "conflicting_record");
      return true;
    },
  );
});

test("two injected sequences project end to end into one advancing task job", async () => {
  const port = new InMemoryPersistenceAdapter();
  await emitJobPresenceEvent(input({ kind: "task", task: task("queued") }, 1), port);
  await emitJobPresenceEvent(input({ kind: "attempt", task: task("running"), attempt: attempt("running") }, 2), port);
  const projection = await projectPresenceFromOutbox(await port.listPendingOutboxEvents());
  assert.deepEqual(projection.projectedEventIds, ["event-1", "event-2"]);
  assert.deepEqual(projection.readModel.getJobPresence("task-1"), {
    jobId: "task-1",
    memberId: "member-1",
    type: "diagram",
    status: "running",
    updatedAt: "2026-07-16T00:00:02.000Z",
  });
});

test("emitter is not an Agent transition plus outbox atomic unit of work", async () => {
  const lifecycleSnapshot = task("running");
  const before = structuredClone(lifecycleSnapshot);
  const port = new CapturePort();
  await emitJobPresenceEvent(
    input({ kind: "task", task: lifecycleSnapshot }),
    port,
  );
  assert.deepEqual(lifecycleSnapshot, before);
  assert.equal(port.events.length, 1);
});

test("returned event is defensive against port mutation", async () => {
  let captured: OutboxEvent | undefined;
  const port: JobPresenceOutboxPort = {
    async appendOutboxEvent(event): Promise<void> {
      captured = event;
      (event.payload as { status: string }).status = "failed";
    },
  };
  const returned = await emitJobPresenceEvent(
    input({ kind: "task", task: task("queued") }),
    port,
  );
  assert.notEqual(returned, captured);
  assert.equal((returned.payload as { status: string }).status, "queued");
  assert.equal((captured?.payload as { status: string }).status, "failed");
});
