import type { GenerationFailureCode } from "./generation-failure.js";
import type { PrototypeGenerationProgress } from "./prototype-generation-provider.js";

const WARNING_MESSAGES: Partial<Record<GenerationFailureCode, string>> = {
  generation_native_render_unavailable: "Native rendering checks are not configured. This draft has not been checked for blank output or text overflow.",
  generation_native_quality_unverified: "Brief accuracy, visual quality and physical dimensions still need review; basic rendering checks do not certify them.",
  generation_native_manual_takeover: "Manual editing was requested. Unfinished checks have not been completed; review the draft before relying on it.",
  generation_native_human_review_required: "AI image review passed. Your final acceptance is still needed; factual accuracy and physical dimensions are not certified.",
  generation_plan_invalid: "The planning step could not be completed. Generation continued from your original request.",
  generation_task_incomplete: "Part of the planned work could not be completed. This draft may need further changes.",
  generation_web_search_incomplete: "Web search did not complete. Online information could not be verified.",
  generation_visual_review_unavailable: "Visual review was unavailable. This draft has not passed rendered review.",
  generation_visual_review_failed: "Visual review did not pass. Review this draft before relying on it.",
  generation_delegation_incomplete: "Some delegated work was unavailable. Generation continued with the available results.",
  generation_user_input_required: "A clarification could not be answered. Generation continued from the available instructions.",
};

export function generationWarningMessage(code: GenerationFailureCode): string {
  return WARNING_MESSAGES[code] ?? "An optional generation step could not be completed. Generation continued with the available information.";
}

export function addGenerationWarning(progress: PrototypeGenerationProgress, code: GenerationFailureCode, stepId?: string): void {
  const warnings = progress.warnings ??= [];
  if (warnings.length < 32 && !warnings.some(warning => warning.code === code && warning.stepId === stepId)) {
    warnings.push({ code, message: generationWarningMessage(code), ...(stepId === undefined ? {} : { stepId }) });
  }
}

export function generationWarningContext(progress: PrototypeGenerationProgress): string {
  if (!progress.warnings?.length) return "";
  return `Known limitations from earlier steps:\n${progress.warnings.map(warning => `- ${warning.message}`).join("\n")}\nContinue the remaining work using the available information. Do not invent missing sources or claim skipped work or visual review succeeded. Clearly label assumptions and unverified factual claims in the deliverable; do not present inferred architecture as established facts.`;
}
