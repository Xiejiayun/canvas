import type {
  CandidateApplyVerticalDeps,
  CandidateApplyVerticalPorts,
  CandidateApplyVerticalResult,
} from "./types.js";

export async function applyCandidateSetVertical(
  input: unknown,
  ports: CandidateApplyVerticalPorts,
  deps: CandidateApplyVerticalDeps,
): Promise<CandidateApplyVerticalResult> {
  return await ports.atomicApply.applyCandidateSet(input, deps);
}
