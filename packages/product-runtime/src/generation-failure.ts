const FAILURE_MESSAGES = {
  generation_provider_failed: "The configured generation provider could not produce a valid draft.",
  generation_timeout: "The generation request timed out. Try again or increase the generation timeout.",
  generation_provider_timeout: "The generation provider timed out before completing the request. Try again or increase the timeout.",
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
  generation_scene_plan_invalid: "The 3D plan did not contain consistent parts, dimensions and evidence. Check the specification and try again.",
  generation_scene_evidence_required: "The requested model, dimensions or fit could not be verified. Supply the missing specifications or explicitly allow an illustrative model.",
  generation_scene_geometry_failed: "Measured geometry still differs from the 3D plan. Review the reported dimensions, counts or connections before continuing.",
  generation_artifact_invalid: "The generation provider did not return a valid editable artifact.",
  generation_visual_review_unavailable: "The App could not be visually inspected. The isolated browser runner is unavailable or returned invalid evidence. Try again when it is ready.",
  generation_visual_review_failed: "The App has unresolved visual or interaction defects after review. Refine the request or retry generation.",
  generation_native_render_unavailable: "The native rendering check is unavailable. Resume to retry with any saved draft when the renderer is ready.",
  generation_native_resource_unavailable: "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
  generation_native_render_failed: "The native draft did not pass rendering checks after repair. Resume to retry with any saved draft.",
  generation_native_quality_unverified: "Basic rendering checks do not verify brief accuracy, visual quality or physical dimensions. Review the draft before using it.",
  generation_native_manual_takeover: "Manual editing was requested. Unfinished checks have not been completed; review the draft before relying on it.",
  generation_native_quality_unavailable: "The native image review could not finish. Resume to retry with the saved draft and a model that supports images.",
  generation_native_quality_failed: "The native draft still has visual or brief-matching defects after repair. Resume to retry with the saved draft.",
  generation_native_human_review_required: "AI image review passed. Review the draft before using it; factual accuracy and physical dimensions are not certified.",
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
const ERROR_CATEGORIES = ["authentication", "authorization", "quota", "rate_limit", "context_limit", "provider", "transport", "configuration", "validation", "missing_artifact", "timeout", "cancelled", "cleanup", "unknown"] as const;
const OPERATIONS = ["token_read", "client_start", "session_create", "session_send", "session_event", "runtime_ping", "native_submit", "native_validate", "native_resource_stage", "native_resource_read", "native_appearance_read", "native_geometry_read", "native_commit", "workflow_submit", "cleanup"] as const;
const PROVIDER_ERROR_CODES = ["user_weekly_rate_limited", "user_global_rate_limited", "rate_limited", "user_model_rate_limited", "integration_rate_limited", "quota_exceeded", "session_quota_exceeded", "billing_not_configured", "artifact_upload_quota", "artifact_upload_expired", "resource_not_found", "artifact_resource_missing", "artifact_resource_integrity", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET"] as const;
const VALIDATION_CODES = ["invalid_envelope", "invalid_operations_json", "invalid_operations", "duplicate_submission"] as const;
export type NativeValidationCode = typeof VALIDATION_CODES[number];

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
  errorCategory?: typeof ERROR_CATEGORIES[number];
  operation?: typeof OPERATIONS[number];
  providerErrorCode?: typeof PROVIDER_ERROR_CODES[number];
  validationCode?: NativeValidationCode;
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
  // These strings come from external runtimes too. A length/character check is
  // insufficient: a credential or user content can look like an identifier.
  for (const [key, allowed] of [["errorCategory", ERROR_CATEGORIES], ["operation", OPERATIONS], ["providerErrorCode", PROVIDER_ERROR_CODES], ["validationCode", VALIDATION_CODES]] as const) {
    const field = value[key];
    if (typeof field === "string" && (allowed as readonly string[]).includes(field)) Object.assign(result, { [key]: field });
  }
  return result;
}

/** Read structured status/codes only, including Node fetch's bounded cause chain.
 * Never parse messages, stacks, URLs, request IDs, or serialized provider data. */
export function generationErrorMetadata(error: unknown): Pick<GenerationFailureDiagnostic, "errorCategory" | "providerErrorCode" | "httpStatus"> {
  const result: ReturnType<typeof generationErrorMetadata> = {};
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && typeof error === "object" && error !== null && !seen.has(error); depth += 1) {
    seen.add(error);
    const value = error as Record<string, unknown>;
    const status = value["statusCode"] ?? value["status"];
    if (result.httpStatus === undefined && typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) result.httpStatus = status;
    const code = value["errorCode"] ?? value["code"];
    if (result.providerErrorCode === undefined && typeof code === "string" && (PROVIDER_ERROR_CODES as readonly string[]).includes(code)) result.providerErrorCode = code as NonNullable<GenerationFailureDiagnostic["providerErrorCode"]>;
    const category = value["errorType"];
    if (result.errorCategory === undefined && typeof category === "string") {
      if (["authentication", "authorization", "quota", "rate_limit", "context_limit"].includes(category)) result.errorCategory = category as NonNullable<GenerationFailureDiagnostic["errorCategory"]>;
      else if (category === "query") result.errorCategory = "provider";
    }
    error = value["cause"];
  }
  if (result.errorCategory === undefined) {
    if (result.providerErrorCode?.startsWith("E") || result.providerErrorCode?.startsWith("UND_ERR_")) result.errorCategory = "transport";
    else if (result.providerErrorCode?.endsWith("rate_limited") || result.httpStatus === 429) result.errorCategory = "rate_limit";
    else if (["quota_exceeded", "session_quota_exceeded", "billing_not_configured", "artifact_upload_quota"].includes(result.providerErrorCode ?? "") || result.httpStatus === 413) result.errorCategory = "quota";
    else if (["artifact_resource_integrity"].includes(result.providerErrorCode ?? "")) result.errorCategory = "validation";
    else if (["artifact_upload_expired", "resource_not_found", "artifact_resource_missing"].includes(result.providerErrorCode ?? "")) result.errorCategory = "missing_artifact";
    else if (result.httpStatus === 401) result.errorCategory = "authentication";
    else if (result.httpStatus === 403) result.errorCategory = "authorization";
    else if (result.httpStatus !== undefined && result.httpStatus >= 400) result.errorCategory = "provider";
  }
  return result;
}

function categoryForCode(code: GenerationFailureCode): NonNullable<GenerationFailureDiagnostic["errorCategory"]> {
  if (code === "generation_timeout" || code === "generation_provider_timeout") return "timeout";
  if (code === "generation_cancelled" || code === "generation_user_input_cancelled") return "cancelled";
  if (code === "generation_provider_authentication_failed" || code === "generation_provider_not_connected") return "authentication";
  if (code === "generation_configuration_invalid" || code === "generation_model_mismatch") return "configuration";
  if (code === "generation_artifact_missing") return "missing_artifact";
  if (code === "generation_artifact_invalid" || code === "generation_response_invalid" || code === "generation_plan_invalid") return "validation";
  if (code === "generation_cleanup_failed") return "cleanup";
  if (code === "generation_upstream_rejected") return "provider";
  return "unknown";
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
    if (safeDiagnostic !== undefined) this.diagnostic = Object.freeze({ ...safeDiagnostic,
      errorCategory: safeDiagnostic.errorCategory ?? generationErrorMetadata({ statusCode: safeDiagnostic.httpStatus }).errorCategory ?? categoryForCode(safeCode) });
    Object.freeze(this);
  }
}

export function generationFailureDetails(error: unknown): { code: GenerationFailureCode; message: string; diagnostic?: Readonly<GenerationFailureDiagnostic> } {
  if (error instanceof GenerationFailure) return { code: error.code, message: FAILURE_MESSAGES[error.code], ...(error.diagnostic === undefined ? {} : { diagnostic: error.diagnostic }) };
  return { code: "generation_provider_failed", message: FAILURE_MESSAGES.generation_provider_failed };
}
