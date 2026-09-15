const FAILURE_MESSAGES = {
  generation_provider_failed: "The configured generation provider could not produce a valid draft.",
  generation_timeout: "The generation request timed out. Try again or increase the generation timeout.",
  generation_cancelled: "The generation request was cancelled.",
  generation_configuration_invalid: "Generation settings are invalid. Check the selected model and timeout.",
  generation_model_mismatch: "Use the model selected in the connection settings.",
  generation_provider_not_connected: "The generation provider is not connected. Reconnect and try again.",
  generation_provider_authentication_failed: "The generation provider could not authenticate. Reconnect and try again.",
  generation_provider_startup_failed: "The generation provider could not start. Try again.",
  generation_session_failed: "The generation provider session failed. Try again.",
  generation_plan_invalid: "The generation provider did not create a valid TODO plan.",
  generation_task_incomplete: "The generation provider did not complete the active TODO.",
  generation_web_search_incomplete: "The generation provider's web search did not complete. Check search access and try again.",
  generation_artifact_invalid: "The generation provider did not return a valid editable artifact.",
  generation_visual_review_unavailable: "The App could not be visually inspected. The isolated browser runner is unavailable or returned invalid evidence. Try again when it is ready.",
  generation_visual_review_failed: "The App has unresolved visual or interaction defects after review. Refine the request or retry generation.",
  generation_artifact_missing: "The generation provider did not produce an editable artifact.",
  generation_delegation_incomplete: "Delegated work is still running; the Canvas artifact cannot be finalized.",
  generation_user_input_required: "This generation needs a user answer. Use a Canvas client that supports interactive generation.",
  generation_user_input_cancelled: "The user cancelled the generation question.",
  generation_cleanup_failed: "The generation provider session cleanup failed.",
  generation_response_invalid: "The generation provider did not return the expected response.",
  generation_upstream_rejected: "The generation provider rejected the request. Check provider access and try again.",
} as const;

export type GenerationFailureCode = keyof typeof FAILURE_MESSAGES;
export function isGenerationFailureCode(value: unknown): value is GenerationFailureCode {
  return typeof value === "string" && Object.hasOwn(FAILURE_MESSAGES, value);
}
const STAGES = ["configuration", "authentication", "startup", "workspace", "session", "planning", "task", "artifact_validation", "finalization", "user_input", "cleanup", "request", "response"] as const;
export type GenerationFailureStage = typeof STAGES[number];
const TASK_KINDS = ["analyze", "web-search", "research", "workspace", "review", "artifact"] as const;

export interface GenerationFailureDiagnostic {
  provider: "copilot-sdk" | "openai-compatible";
  model?: string;
  stage: GenerationFailureStage;
  /** One-based index of the active planned task. */
  stepIndex?: number;
  taskKind?: typeof TASK_KINDS[number];
  attempt?: number;
  elapsedMs?: number;
  timeoutMs?: number;
  httpStatus?: number;
}

/** Copy only bounded operational fields; never retain provider payloads or error text. */
export function generationFailureDiagnostic(raw: unknown): GenerationFailureDiagnostic | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const provider = value["provider"];
  const stage = value["stage"];
  if ((provider !== "copilot-sdk" && provider !== "openai-compatible") || typeof stage !== "string" || !(STAGES as readonly string[]).includes(stage)) return undefined;
  const result: GenerationFailureDiagnostic = { provider, stage: stage as GenerationFailureStage };
  const model = value["model"];
  if (typeof model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/u.test(model) && !/^(?:gh[pousr]_|github_pat_|sk[-_])/iu.test(model)) result.model = model;
  const taskKind = value["taskKind"];
  if (typeof taskKind === "string" && (TASK_KINDS as readonly string[]).includes(taskKind)) result.taskKind = taskKind as NonNullable<GenerationFailureDiagnostic["taskKind"]>;
  for (const key of ["stepIndex", "attempt", "elapsedMs", "timeoutMs"] as const) {
    const number = value[key];
    if (typeof number === "number" && Number.isSafeInteger(number) && number >= (key === "elapsedMs" ? 0 : 1)) result[key] = number;
  }
  const httpStatus = value["httpStatus"];
  if (typeof httpStatus === "number" && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599) result.httpStatus = httpStatus;
  return result;
}

export class GenerationFailure extends Error {
  readonly code: GenerationFailureCode;
  readonly diagnostic?: Readonly<GenerationFailureDiagnostic>;

  constructor(code: GenerationFailureCode, diagnostic?: GenerationFailureDiagnostic) {
    const safeCode = isGenerationFailureCode(code) ? code : "generation_provider_failed";
    super(FAILURE_MESSAGES[safeCode]);
    this.name = "GenerationFailure";
    this.code = safeCode;
    const safeDiagnostic = generationFailureDiagnostic(diagnostic);
    if (safeDiagnostic !== undefined) this.diagnostic = Object.freeze(safeDiagnostic);
    Object.freeze(this);
  }
}

export function generationFailureDetails(error: unknown): { code: GenerationFailureCode; message: string; diagnostic?: Readonly<GenerationFailureDiagnostic> } {
  if (error instanceof GenerationFailure) return { code: error.code, message: FAILURE_MESSAGES[error.code], ...(error.diagnostic === undefined ? {} : { diagnostic: error.diagnostic }) };
  return { code: "generation_provider_failed", message: FAILURE_MESSAGES.generation_provider_failed };
}
