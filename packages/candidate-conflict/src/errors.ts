export type ConflictClassifierRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface ConflictClassifierRejection {
  code: ConflictClassifierRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class ConflictClassifierRejected extends Error {
  readonly rejection: ConflictClassifierRejection;

  constructor(rejection: ConflictClassifierRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "ConflictClassifierRejected";
    this.rejection = rejection;
  }
}

export function rejectConflictClassifier(
  code: ConflictClassifierRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new ConflictClassifierRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
