export type BoardServiceRejectionCode =
  | "board_not_found"
  | "idempotency_key_reused"
  | "invalid_bootstrap";

export interface BoardServiceRejection {
  code: BoardServiceRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class BoardServiceRejected extends Error {
  readonly rejection: BoardServiceRejection;

  constructor(rejection: BoardServiceRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "BoardServiceRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: BoardServiceRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new BoardServiceRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
