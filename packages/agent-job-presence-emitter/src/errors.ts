export type JobPresenceEmitterRejectionCode =
  | "invalid_type"
  | "missing_required_field"
  | "forbidden_field"
  | "unsupported_value"
  | "invalid_value";

export interface JobPresenceEmitterRejection {
  code: JobPresenceEmitterRejectionCode;
  message: string;
  path: string;
  detail?: Record<string, unknown>;
}

export class JobPresenceEmitterRejected extends Error {
  readonly rejection: JobPresenceEmitterRejection;

  constructor(rejection: JobPresenceEmitterRejection) {
    super(`${rejection.code} at ${rejection.path}: ${rejection.message}`);
    this.name = "JobPresenceEmitterRejected";
    this.rejection = rejection;
  }
}

export function rejectJobPresenceEmitter(
  code: JobPresenceEmitterRejectionCode,
  message: string,
  path: string,
  detail?: Record<string, unknown>,
): never {
  throw new JobPresenceEmitterRejected(
    detail === undefined
      ? { code, message, path }
      : { code, message, path, detail },
  );
}
