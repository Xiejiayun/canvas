export type UndoLineageRejectionCode =
  | "invalid_input"
  | "forbidden_field"
  | "lineage_conflict"
  | "lineage_target_unknown";

export interface UndoLineageRejection {
  code: UndoLineageRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class UndoLineageRejected extends Error {
  readonly rejection: UndoLineageRejection;

  constructor(rejection: UndoLineageRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "UndoLineageRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: UndoLineageRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new UndoLineageRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
