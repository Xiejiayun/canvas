export type UndoLineageProjectionRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface UndoLineageProjectionRejection {
  code: UndoLineageProjectionRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class UndoLineageProjectionRejected extends Error {
  readonly rejection: UndoLineageProjectionRejection;

  constructor(rejection: UndoLineageProjectionRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "UndoLineageProjectionRejected";
    this.rejection = rejection;
  }
}

export function rejectUndoLineageProjection(
  code: UndoLineageProjectionRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new UndoLineageProjectionRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
