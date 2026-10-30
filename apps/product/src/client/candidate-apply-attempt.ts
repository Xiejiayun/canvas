import type { CandidateApplyResult, LifecycleApi } from "./lifecycle-api";

/** A candidate acceptance keeps its identity and receipt until Canvas has refreshed. */
export function createCandidateApplyAttempt(api: Pick<LifecycleApi, "applyCandidate">, boardId: string, candidateSetId: string, input: { idempotencyKey: string; expectedBaseBoardSequence: number }) {
  const body = { ...input };
  let receipt: Extract<CandidateApplyResult, { status: "applied" }> | undefined;
  let pending: Promise<CandidateApplyResult> | undefined;
  return {
    run(): Promise<CandidateApplyResult> {
      if (receipt !== undefined) return Promise.resolve(receipt);
      return pending ??= api.applyCandidate(boardId, candidateSetId, { ...body }).then(result => {
        if (result.status === "applied") receipt = result;
        return result;
      }).finally(() => { pending = undefined; });
    },
  };
}
