import assert from "node:assert/strict";
import test from "node:test";
import type {
  ApplyResult,
  CandidateApplyAtomicDeps,
  CandidateApplyAtomicPort,
} from "@societas/candidate-apply";
import { applyCandidateSetVertical } from "../src/index.js";

const deps: CandidateApplyAtomicDeps = {
  boardId: "board-1",
  commandId: "command-1",
  clientTimestamp: "2026-07-17T00:00:00.000Z",
  boardContext: {
    tenantId: "tenant-1",
    actor: { actorId: "agent-1", actorType: "agent" },
    transactionId: "transaction-1",
    acceptedAt: "2026-07-17T00:00:00.000Z",
    snapshotId: "snapshot-1",
    outboxEventId: "outbox-1",
    outboxSequence: 1,
    correlationId: "correlation-1",
  },
};

class RecordingAtomicApply implements CandidateApplyAtomicPort {
  readonly calls: Array<{ input: unknown; deps: CandidateApplyAtomicDeps }> = [];
  readonly #run: (
    input: unknown,
    deps: CandidateApplyAtomicDeps,
  ) => Promise<ApplyResult>;

  constructor(
    run: (
      input: unknown,
      deps: CandidateApplyAtomicDeps,
    ) => Promise<ApplyResult>,
  ) {
    this.#run = run;
  }

  async applyCandidateSet(
    input: unknown,
    applyDeps: CandidateApplyAtomicDeps,
  ): Promise<ApplyResult> {
    this.calls.push({ input, deps: applyDeps });
    return await this.#run(input, applyDeps);
  }
}

test("forwards the exact input and deps once and returns applied results", async () => {
  const input = { candidateSetId: "set-1" };
  const applied: ApplyResult = {
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: ["revision-1"],
  };
  const atomicApply = new RecordingAtomicApply(async () => applied);

  const result = await applyCandidateSetVertical(input, { atomicApply }, deps);

  assert.strictEqual(result, applied);
  assert.equal(atomicApply.calls.length, 1);
  assert.strictEqual(atomicApply.calls[0]?.input, input);
  assert.strictEqual(atomicApply.calls[0]?.deps, deps);
});

test("returns conflict results unchanged", async () => {
  const conflict: ApplyResult = {
    status: "conflict",
    report: {
      conflicts: [],
    },
  };
  const atomicApply = new RecordingAtomicApply(async () => conflict);

  const result = await applyCandidateSetVertical({}, { atomicApply }, deps);

  assert.strictEqual(result, conflict);
  assert.equal(atomicApply.calls.length, 1);
});

test("awaits the atomic facade before resolving", async () => {
  let release: ((result: ApplyResult) => void) | undefined;
  const delayed = new Promise<ApplyResult>((resolve) => {
    release = resolve;
  });
  const atomicApply = new RecordingAtomicApply(async () => delayed);
  let settled = false;

  const pending = applyCandidateSetVertical({}, { atomicApply }, deps).then(
    (result) => {
      settled = true;
      return result;
    },
  );
  await Promise.resolve();
  assert.equal(settled, false);

  const applied: ApplyResult = {
    status: "applied",
    transactionId: "transaction-1",
    appliedRevisionIds: [],
  };
  assert.ok(release !== undefined);
  release(applied);

  assert.strictEqual(await pending, applied);
  assert.equal(settled, true);
  assert.equal(atomicApply.calls.length, 1);
});

test("propagates unknown operational errors unchanged", async () => {
  const operationalError = new Error("database unavailable");
  const atomicApply = new RecordingAtomicApply(async () => {
    throw operationalError;
  });

  await assert.rejects(
    applyCandidateSetVertical({}, { atomicApply }, deps),
    (error: unknown) => error === operationalError,
  );
  assert.equal(atomicApply.calls.length, 1);
});
