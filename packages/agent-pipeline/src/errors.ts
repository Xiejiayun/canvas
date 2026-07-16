// Structured rejections for the candidate→apply orchestration (DESIGN.md §9). The
// pipeline never throws bare Errors for domain outcomes: a rebase conflict is a
// *result*, not a crash, so callers can route it back to the candidate. Only
// contract/programming violations reject here.

export type PipelineRejectionCode =
  | "invalid_provider_output"
  | "empty_candidate_set"
  | "base_mismatch";

export interface PipelineRejection {
  code: PipelineRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class PipelineRejected extends Error {
  readonly rejection: PipelineRejection;

  constructor(rejection: PipelineRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "PipelineRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: PipelineRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new PipelineRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
