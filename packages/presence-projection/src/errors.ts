export type PresenceProjectionRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface PresenceProjectionRejection {
  code: PresenceProjectionRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class PresenceProjectionRejected extends Error {
  readonly rejection: PresenceProjectionRejection;

  constructor(rejection: PresenceProjectionRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "PresenceProjectionRejected";
    this.rejection = rejection;
  }
}

export function rejectPresenceProjection(
  code: PresenceProjectionRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new PresenceProjectionRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
