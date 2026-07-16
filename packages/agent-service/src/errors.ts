// Structured rejections for the agent-task application service (DESIGN.md §9).
// Domain outcomes that a caller can act on (a rebase conflict returned to the
// candidate) are RESULTS, not throws. Only contract/state-machine violations that
// indicate a programming error or an untrusted-input breach reject here.

export type AgentServiceRejectionCode =
  | "task_not_found"
  | "task_already_terminal"
  | "candidate_set_not_found"
  | "candidate_not_shareable"
  | "board_not_found"
  | "base_snapshot_missing";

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
