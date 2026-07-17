import type { ApplyResult } from "@societas/candidate-apply";
import type {
  CandidateApplyVerticalDeps,
  CandidateApplyVerticalPorts,
} from "@societas/candidate-apply-vertical";
import type { ConflictReport } from "@societas/candidate-conflict";

export type {
  CandidateApplyVerticalDeps,
} from "@societas/candidate-apply-vertical";

export interface CandidateApplyTransportRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface DecodedCandidateApplyRequest {
  boardId: string;
  candidateSetId: string;
  input: {
    idempotencyKey: string;
    expectedBaseBoardSequence: number;
  };
}

export interface CandidateApplyTransportPorts {
  facadePorts: CandidateApplyVerticalPorts;
  depsFor(request: DecodedCandidateApplyRequest): CandidateApplyVerticalDeps;
}

export interface FacadeRejectionBody {
  code: string;
  message: string;
  path?: string;
  detail?: Record<string, unknown>;
}

export type AppliedResult = Extract<ApplyResult, { status: "applied" }>;

export interface AcceptedCandidateApplyResponse {
  statusCode: 200;
  body: { result: AppliedResult };
}

export interface ConflictedCandidateApplyResponse {
  statusCode: 409;
  body: { report: ConflictReport };
}

export interface InvalidCandidateApplyResponse {
  statusCode: 400;
  body: { rejection: FacadeRejectionBody };
}

export interface RejectedCandidateApplyResponse {
  statusCode: 422;
  body: { rejection: FacadeRejectionBody };
}

export type CandidateApplyTransportResponse =
  | AcceptedCandidateApplyResponse
  | ConflictedCandidateApplyResponse
  | InvalidCandidateApplyResponse
  | RejectedCandidateApplyResponse;
