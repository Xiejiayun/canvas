import { describe, expect, it } from "vitest";
import { createMobilePrototype } from "./model";
import { createInitialWorkspaceState, prototypeMutationTarget, type WorkspaceState } from "./workspace-state";
import { variantGenerationUnavailableReason, variantSourceStillCurrent } from "./variant-generation";

function savedWorkspace(): WorkspaceState {
  const prototype = { ...createMobilePrototype("source", "Museum visit", { x: 0, y: 0 }), artifactRevisionId: "revision-1" };
  return createInitialWorkspaceState({ projectId: "project", boardId: "board", boardRevision: 1, contextRevisionId: "context", projectName: "Museum", intent: "Design a museum visit", prototypes: [prototype], conversations: [] });
}

describe("variant source admission", () => {
  it("accepts a saved source and an equivalent reloaded object", () => {
    const state = savedWorkspace();
    expect(variantGenerationUnavailableReason(state)).toBeUndefined();
    expect(variantSourceStillCurrent(state, structuredClone(state))).toBe(true);
  });
  it.each<[(state: WorkspaceState) => void]>([
    [state => { state.stage = "entry"; }],
    [state => { state.projectId = undefined; }],
    [state => { state.selection.prototypeId = undefined; }],
    [state => { state.prototypes[0]!.artifactRevisionId = undefined; }],
    [state => { state.prototypes[0]!.artifactRevisionId = "development:source"; }],
    [state => { state.busyGenerationIds = ["generation"]; }],
    [state => { state.pendingSavePrototypeIds = ["source"]; }],
    [state => { state.saveInFlight = { prototypeId: "source", editSequence: 0, target: prototypeMutationTarget(state, state.prototypes[0]!) }; }],
    [state => { state.saveErrorPrototypeIds = ["source"]; }],
    [state => { state.hasLocalOnlyChanges = true; }],
    [state => { state.syncStatus = "saving"; }],
    [state => { state.syncStatus = "error"; }],
    [state => { state.syncStatus = "offline"; }],
  ])("rejects sources that cannot represent the saved result (%#)", mutate => {
    const state = savedWorkspace(); mutate(state);
    expect(variantGenerationUnavailableReason(state)).toBeTypeOf("string");
  });
  it.each<[(state: WorkspaceState) => void]>([
    [state => { state.sessionId = "another-session"; }],
    [state => { state.stage = "entry"; }],
    [state => { state.projectId = "another-project"; }],
    [state => { state.boardId = "another-board"; }],
    [state => { state.boardRevision = 2; }],
    [state => { state.contextRevisionId = "context-2"; }],
    [state => { state.selection.prototypeId = undefined; }],
    [state => { state.prototypes[0]!.artifactId = "another-artifact"; }],
    [state => { state.prototypes[0]!.artifactRevisionId = "revision-2"; }],
    [state => { state.editSequenceByPrototype["source"] = 1; }],
  ])("rejects a changed source or context after model discovery (%#)", mutate => {
    const before = savedWorkspace(), after = structuredClone(before); mutate(after);
    expect(variantSourceStillCurrent(before, after)).toBe(false);
  });
});
