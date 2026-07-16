export type ProviderBridgeRejectionCode =
  | "capability_not_allowed"
  | "provider_timed_out"
  | "provider_cancelled"
  | "provider_transport_failed"
  | "invalid_provider_output"
  | "cost_limit_exceeded";

export interface ProviderBridgeRejection {
  code: ProviderBridgeRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class ProviderBridgeRejected extends Error {
  readonly rejection: ProviderBridgeRejection;

  constructor(rejection: ProviderBridgeRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "ProviderBridgeRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: ProviderBridgeRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new ProviderBridgeRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
