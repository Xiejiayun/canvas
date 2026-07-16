export type BoardReadModelRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value"
  | "sequence_gap"
  | "sequence_regression";

export interface BoardReadModelRejection {
  code: BoardReadModelRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class BoardReadModelRejected extends Error {
  readonly rejection: BoardReadModelRejection;

  constructor(rejection: BoardReadModelRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "BoardReadModelRejected";
    this.rejection = rejection;
  }
}

export function rejectBoardReadModel(
  code: BoardReadModelRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new BoardReadModelRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
