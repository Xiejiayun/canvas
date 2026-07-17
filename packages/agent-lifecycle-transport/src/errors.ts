export interface AgentLifecycleTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class AgentLifecycleTransportRejected extends Error {
  readonly rejection: AgentLifecycleTransportRejection;

  constructor(rejection: AgentLifecycleTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "AgentLifecycleTransportRejected";
    this.rejection = rejection;
  }
}

export class AgentLifecycleTrustedDepsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentLifecycleTrustedDepsError";
  }
}

export function rejectAgentLifecycleTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new AgentLifecycleTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
