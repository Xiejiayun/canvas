// Structured rejection for agent-contract validation. Agent task/attempt/candidate
// payloads arrive as untrusted JSON (from clients and provider workers), so every
// contract is validated at the boundary before it is trusted. A rejection is
// all-or-nothing: an invalid contract is never partially accepted.

export type AgentRejectionCode =
  | "invalid_contract_shape"
  | "invalid_field_value"
  | "missing_required_field"
  | "unsupported_enum_value"
  | "forbidden_field"
  | "missing_base_reference";

export interface AgentRejection {
  code: AgentRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class ContractRejected extends Error {
  readonly rejection: AgentRejection;
  constructor(rejection: AgentRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "ContractRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: AgentRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new ContractRejected(
    detail ? { code, message, detail } : { code, message },
  );
}
