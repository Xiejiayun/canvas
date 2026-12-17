import type { ProjectContextRevision } from "@societas/project-context";
import { nextClientId } from "./client-id";
import { isHtmlPrototype, type Prototype, type UiNode } from "./model";

export function nodeTemplate(kind: UiNode["kind"], existingCount = 0): UiNode {
  const image = kind === "image";
  const text = kind === "text";
  const step = existingCount % 8;
  return {
    id: nextClientId(kind), kind, label: text ? "New text" : image ? "Asset" : "New shape",
    x: 72 + step * 28, y: 92 + step * 24, width: text ? 240 : image ? 220 : 180, height: text ? 54 : image ? 150 : 110,
    fill: image ? "#e8edf7" : text ? "transparent" : "#e8e3f8", color: "#1f2430",
    text: image ? undefined : text ? "Edit this text" : "Editable shape", borderRadius: 14,
  };
}

export function existingSurfaceNodeCount(selected: Prototype | undefined, selectedPageId?: string): number {
  if (selected === undefined) return 0;
  if (selected.kind === "blank" || selected.kind === "diagram") return selected.nodes.length;
  if ((selected.kind === "mobile" || selected.kind === "web") && !isHtmlPrototype(selected)) {
    const pageId = selectedPageId ?? selected.activePageId;
    return selected.pages.find((page) => page.id === pageId)?.nodes.length ?? 0;
  }
  return 0;
}

export type WorkspaceView = "canvas" | "workflow";

export type WorkspaceShortcutAction =
  | "close-details"
  | "escape"
  | "focus-prototype"
  | "delete-selection"
  | "tool-select"
  | "place-comment"
  | "focus-prompt"
  | "open-organizer"
  | "undo"
  | "redo"
  | "duplicate-selection";

export interface WorkspaceShortcutContext {
  view: WorkspaceView;
  htmlEditorOpen: boolean;
  anyOverlayOpen: boolean;
  hasOpenDetails: boolean;
  readOnly: boolean;
  canComment: boolean;
  hasSelectedPrototype: boolean;
  isEditableTarget: boolean;
  isInteractiveControlTarget: boolean;
}

export function resolveWorkspaceShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  context: WorkspaceShortcutContext,
): WorkspaceShortcutAction | undefined {
  if (context.view !== "canvas") return undefined;
  const key = event.key.toLowerCase();
  const hasPrimaryModifier = event.metaKey || event.ctrlKey;
  if (context.htmlEditorOpen) {
    if (hasPrimaryModifier && key === "k") return "focus-prompt";
    return undefined;
  }
  if (context.isEditableTarget) return undefined;
  if (event.key === "Escape") {
    return context.hasOpenDetails ? "close-details" : "escape";
  }
  if (hasPrimaryModifier && key === "k") return "focus-prompt";
  if (hasPrimaryModifier && key === "f") return "open-organizer";
  if (context.anyOverlayOpen) return undefined;
  if (event.key === "Enter") {
    if (context.isInteractiveControlTarget || !context.hasSelectedPrototype) return undefined;
    return "focus-prototype";
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    if (context.readOnly || context.isInteractiveControlTarget) return undefined;
    return "delete-selection";
  }
  if (!hasPrimaryModifier && !event.altKey && key === "v") return "tool-select";
  if (context.canComment && !hasPrimaryModifier && !event.altKey && key === "c") return "place-comment";
  if (!context.readOnly && hasPrimaryModifier && key === "z") return event.shiftKey ? "redo" : "undo";
  if (!context.readOnly && hasPrimaryModifier && key === "y") return "redo";
  if (!context.readOnly && hasPrimaryModifier && key === "d") return "duplicate-selection";
  return undefined;
}

export type ProjectMemoryDraft = Pick<
  ProjectContextRevision,
  "projectGoals" | "targetAudiences" | "brandVoice" | "semanticRationale" | "accessibilityPolicy" | "forbiddenPatterns"
> & { designSystemRevisionId?: string };

export interface MemoryRawDrafts {
  projectGoals: string;
  targetAudiences: string;
  brandVoice: string;
  forbiddenPatterns: string;
  rationaleSources: Record<string, string>;
}

export function parseMemoryLines(value: string): string[] {
  return [...new Set(value.split("\n").map((item) => item.trim()).filter((item) => item.length > 0))];
}

export function parseMemoryCommaSeparated(value: string): string[] {
  return [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
}

export function initialMemoryRawDrafts(draft: ProjectMemoryDraft | undefined): MemoryRawDrafts {
  if (draft === undefined) {
    return { projectGoals: "", targetAudiences: "", brandVoice: "", forbiddenPatterns: "", rationaleSources: {} };
  }
  return {
    projectGoals: draft.projectGoals.join("\n"),
    targetAudiences: draft.targetAudiences.join("\n"),
    brandVoice: draft.brandVoice.join("\n"),
    forbiddenPatterns: draft.forbiddenPatterns.join("\n"),
    rationaleSources: Object.fromEntries(draft.semanticRationale.map((entry) => [entry.id, entry.sourceRefs.join(", ")])),
  };
}

export function materializeMemoryDraft(draft: ProjectMemoryDraft, raw: MemoryRawDrafts): ProjectMemoryDraft {
  return {
    ...draft,
    projectGoals: parseMemoryLines(raw.projectGoals),
    targetAudiences: parseMemoryLines(raw.targetAudiences),
    brandVoice: parseMemoryLines(raw.brandVoice),
    forbiddenPatterns: parseMemoryLines(raw.forbiddenPatterns),
    semanticRationale: draft.semanticRationale.map((entry) => ({
      ...entry,
      sourceRefs: raw.rationaleSources[entry.id] === undefined ? entry.sourceRefs : parseMemoryCommaSeparated(raw.rationaleSources[entry.id]!),
    })),
  };
}
