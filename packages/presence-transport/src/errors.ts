export interface PresenceTransportRejection {
  code: "invalid_request";
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class PresenceTransportRejected extends Error {
  readonly rejection: PresenceTransportRejection;

  constructor(rejection: PresenceTransportRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "PresenceTransportRejected";
    this.rejection = rejection;
  }
}

export function rejectPresenceTransport(
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new PresenceTransportRejected(
    detail === undefined
      ? { code: "invalid_request", message, path }
      : { code: "invalid_request", message, path, detail },
  );
}
