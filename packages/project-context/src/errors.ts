export type ContextRejectionCode =
  | "invalid_contract"
  | "forbidden_field"
  | "invalid_revision"
  | "invalid_reference";

export interface ContextRejection {
  code: ContextRejectionCode;
  message: string;
  path?: string;
}

export class ContextContractRejected extends Error {
  readonly rejection: ContextRejection;

  constructor(rejection: ContextRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "ContextContractRejected";
    this.rejection = rejection;
  }
}

export function rejectContext(
  code: ContextRejectionCode,
  message: string,
  path?: string,
): never {
  throw new ContextContractRejected(path ? { code, message, path } : { code, message });
}
