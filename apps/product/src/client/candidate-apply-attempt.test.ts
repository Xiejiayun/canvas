import { expect, it, vi } from "vitest";
import { createCandidateApplyAttempt } from "./candidate-apply-attempt";
import type { LifecycleApi } from "./lifecycle-api";

it("keeps the Apply request after a lost response and the receipt after a failed workspace refresh", async () => {
  const result = { status: "applied" as const, transactionId: "one-transaction", appliedRevisionIds: ["r2"] };
  const applyCandidate = vi.fn<LifecycleApi["applyCandidate"]>().mockRejectedValueOnce(new Error("response lost")).mockResolvedValue(result);
  const attempt = createCandidateApplyAttempt({ applyCandidate }, "board", "candidate", { idempotencyKey: "same-id", expectedBaseBoardSequence: 4 });
  await expect(attempt.run()).rejects.toThrow("response lost");
  await expect(attempt.run().then(() => { throw new Error("refresh failed"); })).rejects.toThrow("refresh failed");
  expect(await attempt.run()).toEqual(result);
  expect(applyCandidate).toHaveBeenCalledTimes(2);
  expect(applyCandidate.mock.calls[0]).toEqual(applyCandidate.mock.calls[1]);
});

it("shares a pending apply rather than submitting a duplicate click", async () => {
  let resolve!: (value: { status: "applied"; transactionId: string; appliedRevisionIds: string[] }) => void;
  const applyCandidate = vi.fn<LifecycleApi["applyCandidate"]>(() => new Promise(done => { resolve = done; }));
  const attempt = createCandidateApplyAttempt({ applyCandidate }, "board", "candidate", { idempotencyKey: "id", expectedBaseBoardSequence: 2 });
  const first = attempt.run(), second = attempt.run();
  expect(first).toBe(second);
  resolve({ status: "applied", transactionId: "tx", appliedRevisionIds: [] });
  await first;
  expect(applyCandidate).toHaveBeenCalledOnce();
});
