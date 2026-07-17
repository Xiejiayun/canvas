// Closed lifecycle rejection taxonomy. The pure state machine and service never
// throw ad-hoc errors: every rejection carries one of these stable codes so the
// eventual PostgreSQL facade and HTTP transport can map them without inspecting
// message strings.

export type AgentLifecycleRejectionCode =
  | "not_found"
  | "expected_status_mismatch"
  | "expected_version_mismatch"
  | "lease_fenced"
  | "lease_active"
  | "invalid_transition"
  | "idempotency_conflict"
  | "completion_payload_conflict"
  | "corrupt_record";

export interface AgentLifecycleRejection {
  code: AgentLifecycleRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class AgentLifecycleRejected extends Error {
  readonly rejection: AgentLifecycleRejection;

  constructor(rejection: AgentLifecycleRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "AgentLifecycleRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: AgentLifecycleRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new AgentLifecycleRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
