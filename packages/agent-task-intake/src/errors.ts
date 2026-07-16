export type AgentTaskIntakeRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface AgentTaskIntakeRejection {
  code: AgentTaskIntakeRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class AgentTaskIntakeRejected extends Error {
  readonly rejection: AgentTaskIntakeRejection;

  constructor(rejection: AgentTaskIntakeRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "AgentTaskIntakeRejected";
    this.rejection = rejection;
  }
}

export function rejectAgentTaskIntake(
  code: AgentTaskIntakeRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new AgentTaskIntakeRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
