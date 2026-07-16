export type RebasePreviewRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "invalid_value";

export interface RebasePreviewRejection {
  code: RebasePreviewRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class RebasePreviewRejected extends Error {
  readonly rejection: RebasePreviewRejection;

  constructor(rejection: RebasePreviewRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "RebasePreviewRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: RebasePreviewRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new RebasePreviewRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
