export type AgentLifecycleValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "unauthorized_phase";

export class AgentLifecycleValidationError extends Error {
  constructor(
    readonly code: AgentLifecycleValidationCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "AgentLifecycleValidationError";
  }
}
