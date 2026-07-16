export type RelayRejectionCode = "invalid_configuration" | "relay_already_running";

export class OutboxRelayRejected extends Error {
  readonly code: RelayRejectionCode;

  constructor(code: RelayRejectionCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "OutboxRelayRejected";
    this.code = code;
  }
}
