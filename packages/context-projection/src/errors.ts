export type ProjectionRejectionCode =
  | "unknown_selected_element"
  | "empty_operation_allowlist"
  | "stale_context_pin"
  | "stale_design_system_pin";

export interface ProjectionRejection {
  code: ProjectionRejectionCode;
  message: string;
  detail?: Record<string, unknown>;
}

export class ProjectionRejected extends Error {
  readonly rejection: ProjectionRejection;

  constructor(rejection: ProjectionRejection) {
    super(`${rejection.code}: ${rejection.message}`);
    this.name = "ProjectionRejected";
    this.rejection = rejection;
  }
}

export function reject(
  code: ProjectionRejectionCode,
  message: string,
  detail?: Record<string, unknown>,
): never {
  throw new ProjectionRejected(
    detail === undefined ? { code, message } : { code, message, detail },
  );
}
