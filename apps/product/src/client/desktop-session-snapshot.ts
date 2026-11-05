import type { WorkspaceState } from "./workspace-state";
import type { WorkspaceSnapshot } from "./model";

export function desktopSessionSnapshot(state: WorkspaceState, includePending = false): WorkspaceSnapshot {
  if (state.projectId === undefined) throw new Error("Wait for the original Canvas to be saved.");
  return { projectId: state.projectId,
    ...(state.boardId === undefined ? {} : { boardId: state.boardId }),
    ...(state.boardRevision === undefined ? {} : { boardRevision: state.boardRevision }),
    ...(state.contextRevisionId === undefined ? {} : { contextRevisionId: state.contextRevisionId }),
    projectName: state.projectName, intent: state.intent,
    prototypes: structuredClone(state.prototypes.filter(prototype => includePending || prototype.retainedSubmissionId === undefined || prototype.artifactRevisionId !== undefined)),
    frames: structuredClone(state.frames), conversations: structuredClone(state.conversations),
  };
}
