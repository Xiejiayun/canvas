import type { PrototypeGenerationProgress } from "./generation-progress";

type Progress = Pick<PrototypeGenerationProgress, "steps" | "warnings">;
export type GenerationCompletionKind = "complete" | "review" | "warning" | "manual" | "stopped" | "incomplete";

/** Derive terminal presentation from recorded checks, never a cached display label. */
export function generationCompletion(progress: Progress) {
  const notices = progress.warnings ?? [];
  const manual = notices.some(warning => warning.code === "generation_native_manual_takeover");
  const requiredChecks = ["native-create", "native-validate", "native-render", "native-quality"];
  if (progress.steps.some(step => step.id === "scene-plan" || step.id === "scene-geometry")) requiredChecks.push("scene-plan", "scene-geometry");
  const nativeReviewRecorded = requiredChecks.every(id => progress.steps.some(step => step.id === id && step.status === "complete"));
  const isReviewNotice = (warning: typeof notices[number]) => warning.code === "generation_native_human_review_required"
    && (warning.stepId === undefined || warning.stepId === "native-quality") && nativeReviewRecorded;
  const reviewRequired = notices.some(isReviewNotice);
  const warnings = notices.filter(warning => !isReviewNotice(warning)).map(warning => warning.code === "generation_native_human_review_required"
    ? { ...warning, message: "Review status is unconfirmed. Check this draft before using it." }
    : warning);
  const kind: GenerationCompletionKind = manual ? "manual"
    : progress.steps.some(step => step.status === "failed") ? "stopped"
    : progress.steps.some(step => step.status === "pending" || step.status === "active") ? "incomplete"
    : warnings.length > 0 || progress.steps.some(step => step.status === "skipped") ? "warning"
    : reviewRequired ? "review" : "complete";
  const labels: Record<GenerationCompletionKind, string> = {
    complete: "Completed", review: "Ready for your review", warning: "Completed with warnings",
    manual: "Saved for manual editing", stopped: "Generation stopped", incomplete: "Generation incomplete",
  };
  return { kind, label: labels[kind], warnings, reviewRequired };
}
