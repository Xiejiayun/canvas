import { describe, expect, it } from "vitest";
import { createMobilePrototype, normalizeWorkspaceSnapshot, type WorkspaceSnapshot, type WorkspaceSnapshotInput } from "./model";
import { createInitialWorkspaceState, prototypeMutationTarget, workspaceReducer } from "./workspace-state";
import { prototypeDocumentForContext } from "./product-adapter";

function fixture(): WorkspaceSnapshot {
  const resource = createMobilePrototype("X", "Shared content", { x: 32, y: 24 });
  return {
    projectId: "project", boardId: "board", boardRevision: 7, projectName: "Placements", intent: "", conversations: [],
    frames: [{ id: "frame", name: "Frame", x: 100, y: 100, width: 500, height: 1000, locked: false, collapsed: false, bookmarked: false, childElementIds: ["A"] }],
    prototypes: ["A", "B", "C"].map((id) => ({ ...structuredClone(resource), id, boardElementId: id, artifactId: "X", artifactRevisionId: id === "B" ? "r2" : "r1", artifactHeadRevisionId: "r2", elementRevision: 3, ...(id === "A" ? { frameId: "frame" } : {}) })),
  };
}

describe("placement identity", () => {
  it("migrates old resource IDs into distinct placement IDs and survives JSON reload", () => {
    const old: WorkspaceSnapshotInput = { ...fixture(), prototypes: fixture().prototypes.map(({ artifactId, ...prototype }) => { expect(artifactId).toBe("X"); return { ...prototype, id: "X" }; }) };
    const migrated = normalizeWorkspaceSnapshot(old);
    expect(migrated.prototypes.map((prototype) => [prototype.id, prototype.artifactId, prototype.artifactRevisionId])).toEqual([["A", "X", "r1"], ["B", "X", "r2"], ["C", "X", "r1"]]);
    expect(normalizeWorkspaceSnapshot(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
    expect(old.prototypes.map((prototype) => prototype.id)).toEqual(["X", "X", "X"]);
    for (const prototype of migrated.prototypes) expect(prototypeDocumentForContext(prototype).prototypeId).toBe("X");
  });

  it("assigns stable unique local identities and quarantines conflicting old Board identities", () => {
    const prototype = createMobilePrototype("local", "Local", { x: 0, y: 0 });
    const old: WorkspaceSnapshotInput = { ...fixture(), prototypes: [prototype, structuredClone(prototype), { ...prototype, boardElementId: "conflict" }, { ...prototype, boardElementId: "conflict" }] };
    const migrated = normalizeWorkspaceSnapshot(old);
    expect(new Set(migrated.prototypes.map((item) => item.id)).size).toBe(4);
    expect(migrated.prototypes.slice(2).every((item) => item.boardElementId === undefined && item.placementIdentityUnresolved)).toBe(true);
    expect(normalizeWorkspaceSnapshot(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated);
  });

  it("retains authoritative overlaps, pins, and Frame coordinates on load and refresh", () => {
    const snapshot = fixture();
    let state = createInitialWorkspaceState(snapshot);
    expect(state.prototypes).toEqual(snapshot.prototypes);
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
    expect(state.prototypes).toEqual(snapshot.prototypes);
    expect(state.frames[0]?.childElementIds).toEqual(["A"]);
  });

  it("isolates selection, page, node edits, movement, deletion, duplication and undo", () => {
    let state = createInitialWorkspaceState(fixture());
    const before = structuredClone(state.prototypes);
    const a = before[0]!;
    if (a.kind !== "mobile") throw new Error("Expected mobile fixture");
    const page = a.pages[0]!, node = page.nodes.find((item) => item.kind === "text")!;
    state = workspaceReducer(state, { type: "selectNode", prototypeId: "A", pageId: page.id, nodeId: node.id, additive: false });
    state = workspaceReducer(state, { type: "updateSelectedNode", fields: { text: "A only" } });
    expect(state.prototypes.slice(1)).toEqual(before.slice(1));
    expect(state.pendingSavePrototypeIds).toEqual(["A"]);
    expect(state.selection).toEqual({ prototypeId: "A", pageId: page.id, nodeIds: [node.id] });
    state = workspaceReducer(state, { type: "undo" });
    expect(state.prototypes).toEqual(before);
    state = workspaceReducer(state, { type: "setActivePage", prototypeId: "A", pageId: a.pages[1]!.id });
    expect(state.prototypes.slice(1)).toEqual(before.slice(1));
    state = workspaceReducer(state, { type: "movePrototype", prototypeId: "B", x: 900, y: 800 });
    expect(state.prototypes[2]).toEqual(before[2]);
    state = workspaceReducer(state, { type: "undo" });
    expect(state.prototypes[1]).toEqual(before[1]);
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: "C" });
    state = workspaceReducer(state, { type: "duplicateSelection", idSuffix: "copy" });
    expect(state.prototypes.at(-1)).toMatchObject({ id: "C:copy", artifactId: "X:copy", variantOf: "X" });
    expect(state.prototypes.at(-1)?.boardElementId).toBeUndefined();
    expect(state.prototypes.at(-1)?.artifactRevisionId).toBeUndefined();
    expect(state.prototypes.at(-1)?.elementRevision).toBeUndefined();
    state = workspaceReducer(state, { type: "undo" });
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: "C" });
    state = workspaceReducer(state, { type: "deleteSelection" });
    expect(state.prototypes.map((item) => item.id)).toEqual(["A", "B"]);
    state = workspaceReducer(state, { type: "undo" });
    expect(state.prototypes.map((item) => [item.id, item.artifactRevisionId])).toEqual([["A", "r1"], ["B", "r2"], ["C", "r1"]]);
  });

  it("applies a saved revision to its captured placement after selection changes", () => {
    let state = createInitialWorkspaceState(fixture());
    state = workspaceReducer(state, { type: "movePrototype", prototypeId: "B", x: 500, y: 0 });
    const target = prototypeMutationTarget(state, state.prototypes[1]!);
    const editSequence = state.editSequenceByPrototype["B"]!;
    state = workspaceReducer(state, { type: "saveDraftStarted", prototypeId: "B", editSequence, target });
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: "A" });
    state = workspaceReducer(state, { type: "saveDraftResolved", prototypeId: "B", editSequence, target, prototype: { ...state.prototypes[1]!, artifactRevisionId: "r3", artifactHeadRevisionId: "r3", elementRevision: 4, status: "kept" }, boardId: "board", boardRevision: 8 });
    expect(state.selection.prototypeId).toBe("A");
    expect(state.prototypes.map((item) => item.artifactRevisionId)).toEqual(["r1", "r3", "r1"]);
    expect(state.prototypes.map((item) => item.artifactHeadRevisionId)).toEqual(["r3", "r3", "r3"]);
    state = workspaceReducer(state, { type: "undo" });
    expect(state.prototypes[1]).toMatchObject({ x: 32, y: 24, artifactRevisionId: "r3", elementRevision: 4 });
    expect(state.prototypes[0]?.artifactRevisionId).toBe("r1");
  });

  it("ignores success and failure from removed placements and prior sessions", () => {
    let state = createInitialWorkspaceState(fixture());
    state = workspaceReducer(state, { type: "movePrototype", prototypeId: "B", x: 500, y: 0 });
    const prototype = state.prototypes[1]!, target = prototypeMutationTarget(state, prototype), editSequence = state.editSequenceByPrototype["B"]!;
    state = workspaceReducer(state, { type: "saveDraftStarted", prototypeId: "B", editSequence, target });
    const resolved = { type: "saveDraftResolved" as const, prototypeId: "B", editSequence, target, prototype: { ...prototype, artifactRevisionId: "r3" } };
    const reloaded = workspaceReducer(workspaceReducer(state, { type: "returnHome" }), { type: "sessionLoaded", snapshot: fixture() });
    expect(reloaded.sessionId).not.toBe(state.sessionId);
    expect(workspaceReducer(reloaded, resolved)).toBe(reloaded);
    expect(workspaceReducer(reloaded, { type: "saveDraftFailed", prototypeId: "B", editSequence, target })).toBe(reloaded);
    expect(workspaceReducer(reloaded, { type: "prototypeMutationFailed", target })).toBe(reloaded);
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: "B" });
    state = workspaceReducer(state, { type: "deleteSelection" });
    expect(state.saveInFlight).toBeUndefined();
    expect(workspaceReducer(state, resolved)).toBe(state);
    expect(workspaceReducer(state, { type: "keepSelected", target, artifactRevisionId: "r3" })).toBe(state);
    expect(workspaceReducer(state, { type: "revertSelected", target })).toBe(state);
  });

  it("keeps and discards the captured placement without changing a newly selected sibling", () => {
    let state = createInitialWorkspaceState(fixture());
    const target = prototypeMutationTarget(state, state.prototypes[0]!);
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: "C" });
    const kept = workspaceReducer(state, { type: "keepSelected", target, artifactRevisionId: "r3" });
    expect(kept.prototypes.map((item) => item.artifactRevisionId)).toEqual(["r3", "r2", "r1"]);
    const discarded = workspaceReducer(state, { type: "revertSelected", target });
    expect(discarded.prototypes.map((item) => item.id)).toEqual(["B", "C"]);
    expect(discarded.selection.prototypeId).toBe("C");
  });

  it("rejects stale targets after a pin change or a concurrent edit", () => {
    const state = createInitialWorkspaceState(fixture());
    const target = prototypeMutationTarget(state, state.prototypes[0]!);
    const pinned = { ...state, prototypes: state.prototypes.map((prototype) => prototype.id === "A" ? { ...prototype, artifactRevisionId: "r3" } : prototype) };
    expect(workspaceReducer(pinned, { type: "keepSelected", target, artifactRevisionId: "r4" })).toBe(pinned);
    expect(workspaceReducer(pinned, { type: "revertSelected", target })).toBe(pinned);
    const edited = workspaceReducer(state, { type: "renamePrototype", value: "A changed during Keep" });
    expect(workspaceReducer(edited, { type: "keepSelected", target, artifactRevisionId: "r4" })).toBe(edited);
    expect(workspaceReducer(edited, { type: "revertSelected", target })).toBe(edited);
    expect(edited.pendingSavePrototypeIds).toEqual(["A"]);
  });
});
