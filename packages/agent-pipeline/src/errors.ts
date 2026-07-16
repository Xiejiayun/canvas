export type PipelineRejectionCode =
  | "invalid_provider_output"
  | "empty_candidate_set";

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
