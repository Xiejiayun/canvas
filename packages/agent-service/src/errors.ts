export type AgentServiceRejectionCode =
  | "task_not_found"
  | "task_already_exists"
  | "task_already_terminal"
  | "board_not_found";

export interface AgentServiceRejection {
  code: AgentServiceRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class AgentServiceRejected extends Error {
  readonly rejection: AgentServiceRejection;

  constructor(rejection: AgentServiceRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "AgentServiceRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: AgentServiceRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new AgentServiceRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
