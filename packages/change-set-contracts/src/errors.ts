export type ChangeSetValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "capability_missing";

export class ChangeSetValidationError extends Error {
  constructor(
    readonly code: ChangeSetValidationCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "ChangeSetValidationError";
  }
}
