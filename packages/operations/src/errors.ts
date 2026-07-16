// Structured rejection results. A command is all-or-nothing: any error rejects the
// whole command with no partial state (DESIGN.md §7.3, invariant §20.5).

export type RejectionCode =
  | "precondition_failed"
  | "invalid_dependency"
  | "invariant_violation"
  | "unsupported_operation"
  | "unsupported_precondition"
  | "forbidden_field"
  | "invalid_field_value"
  | "unknown_element_write"
  | "non_monotonic_sequence"
  | "conflicting_transaction"
  | "unsupported_inverse"
  | "undo_conflict";

export interface Rejection {
  code: RejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class CommandRejected extends Error {
  readonly rejection: Rejection;
  constructor(rejection: Rejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "CommandRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: RejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new CommandRejected(detail ? { code, message, detail } : { code, message });
}
