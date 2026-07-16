export type OutboxProjectionRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface OutboxProjectionRejection {
  code: OutboxProjectionRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class OutboxProjectionRejected extends Error {
  readonly rejection: OutboxProjectionRejection;

  constructor(rejection: OutboxProjectionRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "OutboxProjectionRejected";
    this.rejection = rejection;
  }
}

export function rejectOutboxProjection(
  code: OutboxProjectionRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new OutboxProjectionRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
