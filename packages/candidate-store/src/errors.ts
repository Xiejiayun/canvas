export type CandidateStoreRejectionCode =
  | "invalid_input"
  | "forbidden_field"
  | "candidate_set_not_found"
  | "candidate_revision_not_found"
  | "candidate_set_exists"
  | "candidate_revision_exists"
  | "candidate_not_visible"
  | "candidate_mutation_forbidden"
  | "candidate_set_terminal"
  | "invalid_state_transition"
  | "idempotency_key_reused";

export interface CandidateStoreRejection {
  code: CandidateStoreRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class CandidateStoreRejected extends Error {
  readonly rejection: CandidateStoreRejection;

  constructor(rejection: CandidateStoreRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "CandidateStoreRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: CandidateStoreRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new CandidateStoreRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
