export interface UndoRedoTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class UndoRedoTransportRejected extends Error {
  readonly rejection: UndoRedoTransportRejection;

  constructor(rejection: UndoRedoTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "UndoRedoTransportRejected";
    this.rejection = rejection;
  }
}

export function rejectUndoRedoTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new UndoRedoTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
