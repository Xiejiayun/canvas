export type UndoRejectionCode =
  | "invalid_input"
  | "forbidden_field"
  | "undo_target_not_found"
  | "undo_board_view_unavailable"
  | "undo_forbidden"
  | "undo_unsupported"
  | "undo_conflict";

export interface UndoRejection {
  code: UndoRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class UndoRejected extends Error {
  readonly rejection: UndoRejection;

  constructor(rejection: UndoRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "UndoRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: UndoRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new UndoRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
