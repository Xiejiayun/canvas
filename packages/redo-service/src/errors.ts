export type RedoRejectionCode =
  | "invalid_input"
  | "forbidden_field"
  | "redo_target_not_found"
  | "redo_target_not_supported"
  | "redo_not_undone"
  | "redo_forbidden"
  | "redo_conflict";

export interface RedoRejection {
  code: RedoRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class RedoRejected extends Error {
  readonly rejection: RedoRejection;

  constructor(rejection: RedoRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "RedoRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: RedoRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new RedoRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
