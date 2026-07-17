import type {
  ApplyResult,
  CandidateApplyAtomicDeps,
  CandidateApplyAtomicPort,
} from "@societas/candidate-apply";

export interface CandidateApplyVerticalPorts {
  atomicApply: CandidateApplyAtomicPort;
}

export type CandidateApplyVerticalDeps = CandidateApplyAtomicDeps;

export type CandidateApplyVerticalResult = ApplyResult;
