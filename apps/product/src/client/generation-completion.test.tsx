import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CanvasAssistant } from "./WorkspaceShell";
import { generationCompletion } from "./generation-completion";
import { parseGenerationProgress, type PrototypeGenerationProgress } from "./generation-progress";
import { createWebPrototype, generationProgressFields } from "./model";
import { initialOperatorState } from "./operator-state";
import { createInitialWorkspaceState, workspaceReducer, type WorkspaceState } from "./workspace-state";

const now = "2026-11-04T00:00:00.000Z";
const nativeSteps = ["native-create", "native-validate", "native-render", "native-quality"];
function reviewed(): PrototypeGenerationProgress {
  return parseGenerationProgress({ steps: nativeSteps.map(id => ({ id, label: id, status: "complete" })), sources: [],
    warnings: [{ code: "generation_native_human_review_required", message: "Untrusted provider wording", stepId: "native-quality" }] });
}
function history(progress: PrototypeGenerationProgress) {
  return workspaceReducer(createInitialWorkspaceState(), { type: "conversationAdded", entry: { id: "review", role: "assistant", text: "Created an editable draft.", createdAt: now, generationProgress: progress } });
}
function render(state: WorkspaceState) {
  return renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
}

describe("native generation review presentation", () => {
  it("preserves Scene evidence, assumptions and failed measurements without implying approval", () => {
    const progress = parseGenerationProgress({ ...reviewed(), steps: [
      { id: "scene-research", label: "已取得 1 条公开参考来源", status: "complete" },
      { id: "scene-plan", label: "建模计划：桌腿 × 4。假设（未核实）：腿宽 50 mm", status: "complete" },
      ...reviewed().steps,
      { id: "scene-geometry", label: "几何不符：整体 X 应为 550 mm，实测 1100 mm", status: "failed" },
    ], sources: [{ title: "Controlled specification", url: "https://catalog.example.com/table" }] });
    const markup = render(history(progress));
    expect(generationCompletion(progress)).toMatchObject({ kind: "stopped", reviewRequired: false });
    expect(markup).toContain("假设（未核实）：腿宽 50 mm");
    expect(markup).toContain("实测 1100 mm");
    expect(markup).toContain("https://catalog.example.com/table");
    expect(markup).not.toContain("AI image review passed.");
  });

  it("presents a recorded review as ready for human review, with the reminder outside warnings", () => {
    const progress = reviewed(), before = structuredClone(progress);
    expect(generationCompletion(progress)).toMatchObject({ kind: "review", warnings: [], reviewRequired: true });
    expect(generationProgressFields(progress).generationLabel).toBe("Ready for your review");
    const markup = render(history(progress));
    expect(markup.match(/Ready for your review/g)).toHaveLength(2);
    expect(markup).toContain('aria-label="Review before use"');
    expect(markup).toContain("Your final acceptance is still needed");
    expect(markup).not.toContain('aria-label="Generation warnings"');
    expect(markup).not.toContain("Completed with warnings");
    expect(markup).not.toContain("Untrusted provider wording");
    expect(progress).toEqual(before);
  });

  it.each(nativeSteps.flatMap(id => ["skipped", "failed", "active", "pending", "missing"].map(status => ({ id, status }))))("does not claim review completion with $id $status", ({ id, status }) => {
    const progress = reviewed();
    progress.steps = status === "missing" ? progress.steps.filter(step => step.id !== id)
      : progress.steps.map(step => step.id === id ? { ...step, status: status as typeof step.status } : step);
    const completion = generationCompletion(progress), markup = render(history(progress));
    expect(completion.reviewRequired).toBe(false);
    expect(completion.kind).not.toBe("review");
    expect(markup).not.toContain("Ready for your review");
    expect(markup).not.toContain("AI image review passed.");
    expect(markup).toContain("Review status is unconfirmed.");
    expect(markup).toContain('aria-label="Generation warnings"');
  });

  it("keeps genuine limitations alongside the review reminder", () => {
    const progress = reviewed();
    progress.warnings!.push({ code: "generation_web_search_incomplete", stepId: "search", message: "Web search did not complete." });
    progress.steps.push({ id: "search", label: "Search references", status: "skipped" });
    const markup = render(history(progress));
    expect(generationCompletion(progress)).toMatchObject({ kind: "warning", reviewRequired: true });
    expect(markup).toContain("Completed with warnings");
    expect(markup).toContain("Web search did not complete.");
    expect(markup).toContain('aria-label="Review before use"');
    expect(markup).not.toContain("Ready for your review");
  });

  it("requires the review notice to refer to the native quality check", () => {
    const progress = reviewed();
    progress.warnings![0]!.stepId = "search";
    const markup = render(history(progress));
    expect(generationCompletion(progress)).toMatchObject({ kind: "warning", reviewRequired: false });
    expect(markup).toContain("Review status is unconfirmed.");
    expect(markup).not.toContain("AI image review passed.");
  });

  it("accepts legacy unbound review notices only with all native checks complete", () => {
    const progress = reviewed();
    delete progress.warnings![0]!.stepId;
    expect(generationCompletion(progress)).toMatchObject({ kind: "review", reviewRequired: true });
    progress.steps = [];
    expect(generationCompletion(progress)).toMatchObject({ kind: "warning", reviewRequired: false });
    expect(render(history(progress))).not.toContain("AI image review passed.");
  });

  it("retains manual takeover and its failed check rather than marking the task reviewed", () => {
    const progress = reviewed();
    progress.steps[3]!.status = "failed";
    progress.warnings = [{ code: "generation_native_manual_takeover", message: "Unfinished checks have not been completed." }];
    const markup = render(history(progress));
    expect(generationCompletion(progress).kind).toBe("manual");
    expect(markup.match(/Saved for manual editing/g)).toHaveLength(2);
    expect(markup).toContain('class="failed"');
    expect(markup).not.toContain("Ready for your review");
    expect(markup).toContain("Unfinished checks have not been completed.");
  });

  it("preserves normal completion without inventing a native review", () => {
    const progress: PrototypeGenerationProgress = { steps: [{ id: "write", label: "Write draft", status: "complete" }], sources: [] };
    expect(generationCompletion(progress)).toMatchObject({ kind: "complete", reviewRequired: false });
    expect(render(history(progress))).not.toContain("AI image review passed");
  });

  it("keeps progress, terminal projection and restored history consistent", () => {
    const progress = reviewed();
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: progress });
    expect(render(state)).toContain("Working");
    state = workspaceReducer(state, { type: "generationResolved", placeholderId: "pending", prototype: createWebPrototype("draft", "Draft", { x: 0, y: 0 }),
      prompt: { id: "prompt", role: "user", text: "Create a draft", createdAt: now }, response: { id: "answer", role: "assistant", text: "Created", createdAt: now } });
    expect(state.prototypes[0]).toMatchObject({ generationLabel: "Ready for your review", generationProgress: 100 });
    const restored = createInitialWorkspaceState({ projectId: "local", projectName: "Review", intent: "", prototypes: state.prototypes.map(prototype => ({ ...prototype, generationLabel: "Completed with warnings" })), conversations: state.conversations });
    expect(render(restored)).toContain("Ready for your review");
    expect(render(restored)).not.toContain("Completed with warnings");
    expect(restored.conversations.at(-1)?.generationProgress).toEqual(progress);
  });

  it("does not mark an incomplete terminal projection as fully complete", () => {
    const progress = reviewed(); progress.steps[3]!.status = "pending";
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: progress });
    state = workspaceReducer(state, { type: "generationResolved", placeholderId: "pending", prototype: createWebPrototype("draft", "Draft", { x: 0, y: 0 }),
      prompt: { id: "prompt", role: "user", text: "Create", createdAt: now }, response: { id: "answer", role: "assistant", text: "Saved", createdAt: now } });
    expect(state.prototypes[0]).toMatchObject({ generationLabel: "Generation incomplete", generationProgress: 75 });
    expect(render(state)).toContain("Generation incomplete");
  });
});
