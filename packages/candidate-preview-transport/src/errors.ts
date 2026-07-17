export interface CandidatePreviewTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class CandidatePreviewTransportRejected extends Error {
  readonly rejection: CandidatePreviewTransportRejection;

  constructor(rejection: CandidatePreviewTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "CandidatePreviewTransportRejected";
    this.rejection = rejection;
  }
}

export function rejectCandidatePreviewTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new CandidatePreviewTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
