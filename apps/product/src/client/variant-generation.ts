import { isHtmlPrototype } from "./model";
import { currentPrototype, type WorkspaceState } from "./workspace-state";

export function variantGenerationUnavailableReason(state: WorkspaceState): string | undefined {
  const selected = currentPrototype(state);
  if (state.stage !== "workspace" || state.projectId === undefined || selected?.artifactRevisionId === undefined || selected.artifactRevisionId.startsWith("development:")) {
    return "Select a saved result before creating variants.";
  }
  if (selected.kind === "blank") {
    return "Blank surfaces cannot generate variants directly; create an App, Diagram, Poster, or 3D Scene first.";
  }
  if ((selected.kind === "mobile" || selected.kind === "web") && !isHtmlPrototype(selected)) {
    return "Legacy structured UI prototypes do not support cross-model HTML variants; create a new App first.";
  }
  if (state.busyGenerationIds.length > 0) return "Wait for the current generation before creating variants.";
  if (state.syncStatus === "error" || state.saveErrorPrototypeIds.length > 0) return "Save or reload the failed changes before creating variants.";
  if (state.hasLocalOnlyChanges || state.syncStatus === "offline") return "Save or reload Canvas changes before creating variants.";
  if (state.syncStatus !== "saved" || state.pendingSavePrototypeIds.length > 0 || state.saveInFlight !== undefined) {
    return "Wait until Canvas changes are saved before creating variants.";
  }
  return undefined;
}

export function variantSourceStillCurrent(before: WorkspaceState, after: WorkspaceState): boolean {
  const source = currentPrototype(before), selected = currentPrototype(after);
  return source !== undefined && selected !== undefined
    && before.sessionId === after.sessionId && before.stage === after.stage
    && before.projectId === after.projectId && before.boardId === after.boardId
    && before.boardRevision === after.boardRevision && before.contextRevisionId === after.contextRevisionId
    && source.id === selected.id && source.artifactId === selected.artifactId
    && source.artifactRevisionId === selected.artifactRevisionId
    && before.editSequenceByPrototype[source.id] === after.editSequenceByPrototype[source.id];
}
