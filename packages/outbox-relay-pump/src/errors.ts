export type OutboxRelayPumpRejectionCode =
  | "duplicate_event"
  | "non_monotonic_sequence";

export interface OutboxRelayPumpRejection {
  code: OutboxRelayPumpRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class OutboxRelayPumpRejected extends Error {
  readonly rejection: OutboxRelayPumpRejection;

  constructor(rejection: OutboxRelayPumpRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "OutboxRelayPumpRejected";
    this.rejection = rejection;
  }
}

export function rejectOutboxRelayPump(
  code: OutboxRelayPumpRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new OutboxRelayPumpRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
