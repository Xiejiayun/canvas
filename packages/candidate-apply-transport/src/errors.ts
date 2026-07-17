export interface CandidateApplyTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class CandidateApplyTransportRejected extends Error {
  readonly rejection: CandidateApplyTransportRejection;

  constructor(rejection: CandidateApplyTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "CandidateApplyTransportRejected";
    this.rejection = rejection;
  }
}

export class CandidateApplyTrustedActorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateApplyTrustedActorError";
  }
}

export function rejectCandidateApplyTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new CandidateApplyTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
