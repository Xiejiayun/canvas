export type IntakeRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface IntakeRejection {
  code: IntakeRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class IntakeRejected extends Error {
  readonly rejection: IntakeRejection;

  constructor(rejection: IntakeRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "IntakeRejected";
    this.rejection = rejection;
  }
}

export function rejectIntake(
  code: IntakeRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new IntakeRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
