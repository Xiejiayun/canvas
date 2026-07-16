export interface CommandTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class CommandTransportRejected extends Error {
  readonly rejection: CommandTransportRejection;

  constructor(rejection: CommandTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "CommandTransportRejected";
    this.rejection = rejection;
  }
}

export function rejectCommandTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new CommandTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
