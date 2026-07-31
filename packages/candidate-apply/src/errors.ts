export type CandidateApplyRejectionCode =
  | "invalid_input"
  | "forbidden_field"
  | "candidate_set_not_found"
  | "candidate_set_not_ready"
  | "candidate_base_mismatch"
  | "invalid_apply_context"
  | "idempotency_key_reused"
  | "idempotency_result_conflict"
  | "invalid_candidate"
  | "artifact_materializer_unavailable"
  | "artifact_materialization_mismatch"
  | "unclassified_board_conflict";

export interface CandidateApplyRejection {
  code: CandidateApplyRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class CandidateApplyRejected extends Error {
  readonly rejection: CandidateApplyRejection;

  constructor(rejection: CandidateApplyRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "CandidateApplyRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: CandidateApplyRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new CandidateApplyRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
