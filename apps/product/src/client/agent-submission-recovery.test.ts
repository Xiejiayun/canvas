import { describe, expect, it, vi } from "vitest";
import { createAgentSubmissionRecovery, prepareAgentSubmission, type AgentTaskObservation } from "./agent-submission-recovery";
import { submissionRecoveryScopeKey, type SubmissionRecoveryCheckpoint, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store";
import type { CreateTaskInput, DurableTaskAttempt } from "./lifecycle-api";

const now = "2026-11-06T00:00:00.000Z";
const scope = { actorId: "owner", projectId: "project", boardId: "board" };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const pins = [{ label: "原设计", boardElementId: "element", artifactRevisionId: "revision-original" }];
const input: CreateTaskInput = {
  capability: "prototype-edit", idempotencyKey: "original-request", contextRevisionId: "context-original", baseBoardRevision: 7, visibility: "private",
  structuredIntent: { goal: "保留原需求与图片", scope: "prototype", artifactReferences: pins, imageReferences: [{ revisionId: "uploaded-image", name: "reference.png", role: "reference" }] },
  selectionProjection: { selectedElementIds: ["element"], selectedArtifactRevisionId: "revision-original", selectedSemanticObjectIds: [], pinnedContextRevisionId: "context-original", allowedOperationTypes: ["replaceArtifactRevision"] },
};
const draft = { prompt: "保留原需求与图片", images: [{ revisionId: "uploaded-image", name: "reference.png", role: "reference" as const, mediaType: "image/png" as const, base64: png, width: 1, height: 1 }], artifactReferences: pins };
const receipt: DurableTaskAttempt = {
  task: { task: { id: "task-original", actorId: "agent", requestedByActorId: scope.actorId, projectId: scope.projectId, boardId: scope.boardId, capability: input.capability, structuredIntent: input.structuredIntent, selectionProjection: input.selectionProjection, contextRevisionId: input.contextRevisionId, baseBoardRevision: 7, visibility: "private", status: "running", createdAt: now }, version: 1, currentAttemptNumber: 1, queuedAt: now, updatedAt: now },
  attempt: { attempt: { id: "attempt-original", taskId: "task-original", attemptNumber: 1, providerId: "fixture", modelOrAgentId: "fixture", capabilityContractVersion: "v1", status: "running", inputProjectionHash: "fixture" }, leaseVersion: 1, queuedAt: now, lease: { leaseToken: "must-not-be-retained", leaseVersion: 1, leaseOwner: "worker", leaseExpiresAt: now, heartbeatAt: now } },
};

// This protocol double tests admission/observation control flow. Durable browser
// transactions are covered separately by SubmissionRecoveryStore.browser.test.
async function fixture() {
  const records = new Map<string, SubmissionRecoveryRecord>();
  let failedPhase: SubmissionRecoveryCheckpoint["phase"] | undefined;
  const key = (scope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(scope), id]);
  const store: SubmissionRecoveryStore = {
    async prepare(value) {
      const record: SubmissionRecoveryRecord = { ...structuredClone(value), schemaVersion: 1, revision: 1, createdAt: now, updatedAt: now, checkpoint: { phase: "prepared" } };
      records.set(key(value.scope, value.id), record); return structuredClone(record);
    },
    async read(scope, id) { return structuredClone(records.get(key(scope, id))); },
    async list(scope) { return { records: [...records.values()].filter(record => submissionRecoveryScopeKey(record.scope) === submissionRecoveryScopeKey(scope)).map(record => structuredClone(record)), unreadable: 0 }; },
    async advance(scope, id, revision, checkpoint) {
      if (checkpoint.phase === failedPhase) { failedPhase = undefined; throw new Error("Controlled receipt storage failure"); }
      const record = records.get(key(scope, id));
      if (record === undefined || record.revision !== revision) throw new Error("Stale checkpoint");
      const next = { ...record, revision: revision + 1, checkpoint: structuredClone(checkpoint) };
      records.set(key(scope, id), next); return structuredClone(next);
    },
    async removeCompleted() { throw new Error("No automatic deletion is allowed"); }, close() {},
  };
  await prepareAgentSubmission(store, scope, input, draft);
  const createTask = vi.fn(async () => structuredClone(receipt));
  const authorize = vi.fn((active: SubmissionRecoveryScope) => { expect(active).toEqual(scope); });
  return { store, createTask, authorize, failNext(phase: SubmissionRecoveryCheckpoint["phase"]) { failedPhase = phase; } };
}

describe("Agent submission receipt and observation", () => {
  it("pins the readable target to the original selection and preserves older requests without labels", async () => {
    const f = await fixture(), target = { label: "提交时的作品名", boardElementId: "element", artifactRevisionId: "revision-original" };
    const saved = await prepareAgentSubmission(f.store, scope, input, { ...draft, target });
    expect(saved.draft.target).toEqual(target);
    const observeTask = vi.fn(async (): Promise<AgentTaskObservation> => "terminal");
    await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, saved.id);
    expect(f.createTask).toHaveBeenCalledWith(scope.boardId, input);
    for (const changed of [{ ...target, boardElementId: "other" }, { ...target, artifactRevisionId: "newer" }, { ...target, pageId: "another-page" }]) await expect(prepareAgentSubmission(f.store, scope, input, { ...draft, target: changed })).rejects.toThrow(/目标与原任务范围不一致/);
    expect((await prepareAgentSubmission(f.store, scope, input, draft)).draft.target).toBeUndefined();
  });
  it("reopens a completed result from its task ID, retaining completion after a read error", async () => {
    const f = await fixture();
    const observeTask = vi.fn(async (): Promise<AgentTaskObservation> => "terminal");
    const completed = await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, input.idempotencyKey);
    observeTask.mockRejectedValueOnce(new Error("Saved result unavailable"));
    const reopened = createAgentSubmissionRecovery(f.store, { ...f, observeTask });
    const failedRead = await reopened.resume(scope, input.idempotencyKey);
    expect(failedRead.error).toBe("Saved result unavailable");
    expect(failedRead.record).toEqual(completed.record);
    expect((await reopened.resume(scope, input.idempotencyKey)).record).toEqual(completed.record);
    expect(f.createTask).toHaveBeenCalledTimes(1);
    expect(observeTask.mock.calls).toEqual(Array.from({ length: 3 }, () => [scope.boardId, "task-original"]));
  });

  it.each(["interrupted", undefined] as const)("does not complete a confirmed task after an %s observation", async observation => {
    const f = await fixture();
    // undefined models an old void monitor. A missing terminal result must fail
    // closed even if a caller bypasses the new compile-time contract.
    const observeTask = vi.fn(async () => observation as AgentTaskObservation);
    const first = await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, input.idempotencyKey);
    expect(first.record.checkpoint).toMatchObject({ phase: "observing", taskId: "task-original" });
    expect(first.error).toContain("观察已中断");
    observeTask.mockResolvedValue("terminal");
    const recovered = await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, input.idempotencyKey);
    expect(recovered.record.checkpoint.phase).toBe("completed");
    expect(f.createTask).toHaveBeenCalledExactlyOnceWith(scope.boardId, input);
    expect(observeTask.mock.calls).toEqual([[scope.boardId, "task-original"], [scope.boardId, "task-original"]]);
    expect(recovered.record.draft).toEqual(draft);
    expect(JSON.stringify(recovered.record)).not.toContain("must-not-be-retained");
  });

  it("retains a confirmed receipt when event loading fails and observes it from a fresh runner", async () => {
    const f = await fixture();
    const observeTask = vi.fn().mockRejectedValueOnce(new Error("Events unavailable")).mockResolvedValue("terminal");
    const first = await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, input.idempotencyKey);
    expect(first.record.checkpoint).toEqual({ phase: "observing", taskId: "task-original", message: "Events unavailable" });
    await createAgentSubmissionRecovery(f.store, { ...f, observeTask }).resume(scope, input.idempotencyKey);
    expect(f.createTask).toHaveBeenCalledTimes(1); expect(observeTask).toHaveBeenCalledTimes(2);
  });

  it("retries saving a received task ID before observation when local checkpoint writing fails", async () => {
    const f = await fixture(); f.failNext("observing");
    const observeTask = vi.fn(async (): Promise<AgentTaskObservation> => "terminal");
    const runner = createAgentSubmissionRecovery(f.store, { ...f, observeTask });
    await expect(runner.resume(scope, input.idempotencyKey)).rejects.toThrow("Controlled receipt storage failure");
    expect(observeTask).not.toHaveBeenCalled();
    expect((await runner.resume(scope, input.idempotencyKey)).record.checkpoint.phase).toBe("completed");
    expect(f.createTask).toHaveBeenCalledTimes(1); expect(observeTask).toHaveBeenCalledExactlyOnceWith(scope.boardId, "task-original");
  });

  it("commits the task ID before waiting for access and rechecks permission before reading", async () => {
    const f = await fixture();
    const observeTask = vi.fn(async (): Promise<AgentTaskObservation> => "terminal");
    let allowed = true;
    const runner = createAgentSubmissionRecovery(f.store, {
      ...f, observeTask,
      authorize() { if (!allowed) throw new Error("Edit access revoked"); },
      async waitForObservation() {
        expect((await f.store.read(scope, input.idempotencyKey))?.checkpoint).toMatchObject({ phase: "observing", taskId: "task-original" });
        allowed = false;
      },
    });
    const outcome = await runner.resume(scope, input.idempotencyKey);
    expect(outcome.error).toBe("Edit access revoked");
    expect(outcome.record.checkpoint).toMatchObject({ phase: "observing", taskId: "task-original" });
    expect(observeTask).not.toHaveBeenCalled();
    expect(f.createTask).toHaveBeenCalledTimes(1);
  });

  it("keeps observation incomplete if authority changes while reading the task", async () => {
    const f = await fixture(); let currentActor = scope.actorId;
    const authorize = () => { if (currentActor !== scope.actorId) throw new Error("Account changed"); };
    const observeTask = vi.fn(async (): Promise<AgentTaskObservation> => { currentActor = "another-owner"; return "terminal"; });
    const runner = createAgentSubmissionRecovery(f.store, { ...f, authorize, observeTask });
    const first = await runner.resume(scope, input.idempotencyKey);
    expect(first.record.checkpoint).toMatchObject({ phase: "observing", taskId: "task-original" });
    expect(first.error).toBe("Account changed");
    await expect(runner.resume(scope, input.idempotencyKey)).rejects.toThrow("Account changed");
    expect(f.createTask).toHaveBeenCalledTimes(1);
  });

  it("shares a pending observation for repeated activation and leaves interrupted work recoverable", async () => {
    const f = await fixture();
    let resolveObservation!: (observation: AgentTaskObservation) => void;
    const observation = new Promise<AgentTaskObservation>(resolve => { resolveObservation = resolve; });
    const observeTask = vi.fn(() => observation);
    const runner = createAgentSubmissionRecovery(f.store, { ...f, observeTask });
    const first = runner.resume(scope, input.idempotencyKey), second = runner.resume(scope, input.idempotencyKey);
    expect(first).toBe(second);
    resolveObservation("interrupted");
    expect((await first).record.checkpoint.phase).toBe("observing");
    expect(f.createTask).toHaveBeenCalledTimes(1); expect(observeTask).toHaveBeenCalledTimes(1);
  });
});
