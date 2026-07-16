export type PersistenceRejectionCode =
  | "invalid_record"
  | "conflicting_record"
  | "idempotency_key_reused"
  | "record_not_found";

export interface PersistenceRejection {
  code: PersistenceRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class PersistenceRejected extends Error {
  readonly rejection: PersistenceRejection;

  constructor(rejection: PersistenceRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "PersistenceRejected";
    this.rejection = rejection;
  }
}

export function rejectPersistence(
  code: PersistenceRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new PersistenceRejected(detail ? { code, message, detail } : { code, message });
}
