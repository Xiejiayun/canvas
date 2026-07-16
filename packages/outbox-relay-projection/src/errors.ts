export type OutboxRelayProjectionRejectionCode = "duplicate_event";

export interface OutboxRelayProjectionRejection {
  code: OutboxRelayProjectionRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class OutboxRelayProjectionRejected extends Error {
  readonly rejection: OutboxRelayProjectionRejection;

  constructor(rejection: OutboxRelayProjectionRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "OutboxRelayProjectionRejected";
    this.rejection = rejection;
  }
}

export function rejectOutboxRelayProjection(
  code: OutboxRelayProjectionRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new OutboxRelayProjectionRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
