import { describe, expect, it } from "vitest";

import { createBlankPrototype, createMobilePrototype, type WorkspaceSnapshot } from "./model";
import { AUTOMATIC_LAYOUT_MAX_ROW_WIDTH, createInitialWorkspaceState, nextAutomaticPrototypeAnchor, workspaceReducer } from "./workspace-state";

function snapshot(): WorkspaceSnapshot {
  return {
    projectId: "project-1",
    projectName: "A24 client",
    intent: "Build a marketplace",
    prototypes: [createMobilePrototype("mobile-1", "Build a marketplace", { x: 0, y: 0 })],
    conversations: [],
  };
}

describe("workspace reducer", () => {
  it("loads session history without auto-opening and supports home navigation", () => {
    const initial = createInitialWorkspaceState();
    const loaded = workspaceReducer(initial, { type: "sessionLoaded", snapshot: snapshot() });
    const opened = workspaceReducer(loaded, { type: "openSession" });
    const home = workspaceReducer(opened, { type: "returnHome" });

    expect(loaded.stage).toBe("entry");
    expect(loaded.projectName).toBe("A24 client");
    expect(loaded.prototypes).toHaveLength(1);
    expect(opened.stage).toBe("workspace");
    expect(opened.focusedPrototypeId).toBe(opened.selection.prototypeId);
    expect(home.stage).toBe("entry");
    expect(home.prototypes).toHaveLength(1);
  });

  it("tracks real generation phases as Todo progress and marks the active failure", () => {
    const initial = createInitialWorkspaceState(snapshot());
    const started = workspaceReducer(initial, { type: "generationStarted", placeholderId: "pending", anchor: { x: 900, y: 0 }, label: "Generating Diagram" });
    const validating = workspaceReducer(started, { type: "generationProgressed", placeholderId: "pending", phase: "validating" });
    const pending = validating.prototypes.find((prototype) => prototype.id === "pending");

    expect(pending).toMatchObject({ generationProgress: 75, generationLabel: "Validating generated content" });
    expect(pending?.generationSteps?.map((step) => step.status)).toEqual(["complete", "complete", "active", "pending"]);

    const failed = workspaceReducer(validating, { type: "generationFailed", placeholderId: "pending", message: "Schema mismatch" });
    const failedPrototype = failed.prototypes.find((prototype) => prototype.id === "pending");
    expect(failedPrototype).toMatchObject({ status: "failed", generationLabel: "Schema mismatch", generationProgress: 75 });
    expect(failedPrototype?.generationSteps?.[2]?.status).toBe("failed");
  });

  it("selects and edits a node with undo and redo", () => {
    const initial = createInitialWorkspaceState(snapshot());
    const prototype = initial.prototypes[0];
    if (prototype?.kind !== "mobile") throw new Error("Expected mobile fixture");
    const page = prototype.pages[0];
    const node = page?.nodes[0];
    if (page === undefined || node === undefined) throw new Error("Expected page node fixture");

    const selected = workspaceReducer(initial, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: node.id, additive: false });
    const edited = workspaceReducer(selected, { type: "updateSelectedNode", fields: { text: "Edited headline" } });
    const undone = workspaceReducer(edited, { type: "undo" });
    const redone = workspaceReducer(undone, { type: "redo" });

    expect(selected.selection.nodeIds).toEqual([node.id]);
    expect(edited.syncStatus).toBe("local");
    expect((edited.prototypes[0]?.kind === "mobile" ? edited.prototypes[0].pages[0]?.nodes[0]?.text : undefined)).toBe("Edited headline");
    expect((undone.prototypes[0]?.kind === "mobile" ? undone.prototypes[0].pages[0]?.nodes[0]?.text : undefined)).toBe(node.text);
    expect((redone.prototypes[0]?.kind === "mobile" ? redone.prototypes[0].pages[0]?.nodes[0]?.text : undefined)).toBe("Edited headline");
  });

  it("keeps or reverts the selected draft", () => {
    const initial = createInitialWorkspaceState(snapshot());
    const kept = workspaceReducer(initial, { type: "keepSelected" });
    const reverted = workspaceReducer(initial, { type: "revertSelected" });

    expect(kept.prototypes[0]?.status).toBe("kept");
    expect(kept.syncStatus).toBe("saved");
    expect(reverted.prototypes).toEqual([]);
    expect(reverted.syncStatus).toBe("saved");
    expect(reverted.selection).toEqual({ nodeIds: [] });
  });

  it("offsets recovered prototypes whose persisted placements overlap", () => {
    const first = createMobilePrototype("mobile-1", "First", { x: 0, y: 0 });
    const second = createMobilePrototype("mobile-2", "Second", { x: 0, y: 0 });
    const state = createInitialWorkspaceState({ ...snapshot(), prototypes: [first, second] });

    expect(state.prototypes[0]?.x).toBe(0);
    expect(state.prototypes[1]?.x).toBeGreaterThan(first.pages.length * 390);
    expect(state.prototypes[1]?.y).toBe(0);
  });

  it("wraps automatic placement below the occupied row at the horizontal boundary", () => {
    const first = createBlankPrototype("blank-1", "First", { x: 0, y: 0 }, { width: 2_500, height: 600 });
    const second = createBlankPrototype("blank-2", "Second", { x: 2_596, y: 0 }, { width: 2_500, height: 600 });
    const anchor = nextAutomaticPrototypeAnchor(
      [first, second],
      { x: AUTOMATIC_LAYOUT_MAX_ROW_WIDTH + 96, y: 0 },
      { width: 1_200, height: 500 },
    );

    expect(anchor.x).toBe(0);
    expect(anchor.y).toBeGreaterThan(600);
  });

  it("normalizes recovered automatic rows into bounded wrapped rows", () => {
    const first = createBlankPrototype("blank-1", "First", { x: 0, y: 0 }, { width: 2_500, height: 600 });
    const second = createBlankPrototype("blank-2", "Second", { x: 2_596, y: 0 }, { width: 2_500, height: 600 });
    const third = createBlankPrototype("blank-3", "Third", { x: 5_192, y: 0 }, { width: 1_200, height: 500 });
    const fourth = createBlankPrototype("blank-4", "Fourth", { x: 6_488, y: 0 }, { width: 1_200, height: 500 });
    const state = createInitialWorkspaceState({ ...snapshot(), prototypes: [first, second, third, fourth] });

    expect(state.prototypes[2]).toMatchObject({ x: 0 });
    expect(state.prototypes[2]?.y).toBeGreaterThan(600);
    expect(state.prototypes[3]).toMatchObject({ x: 1_296, y: state.prototypes[2]?.y });
  });

  it("moves and deletes a semantic container with its full subtree", () => {
    const prototype = createMobilePrototype("mobile-1", "Nested cards", { x: 0, y: 0 });
    const page = prototype.pages[0];
    if (page === undefined) throw new Error("Expected page fixture");
    page.rootNodeIds = ["root"];
    page.nodes = [
      { id: "root", kind: "container", label: "root", x: 0, y: 0, width: 390, height: 844, fill: "#fff", color: "#111", childIds: ["card"] },
      { id: "card", kind: "container", label: "card", parentId: "root", x: 20, y: 100, width: 350, height: 180, fill: "#fff", color: "#111", childIds: ["title"] },
      { id: "title", kind: "text", label: "Title", text: "Title", parentId: "card", x: 40, y: 120, width: 280, height: 40, fill: "transparent", color: "#111", fontSize: 24 },
    ];
    const initial = createInitialWorkspaceState({ ...snapshot(), prototypes: [prototype] });
    const selected = workspaceReducer(initial, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: "card", additive: false });
    const moved = workspaceReducer(selected, { type: "moveNode", prototypeId: prototype.id, pageId: page.id, nodeId: "card", x: 80, y: 160 });
    const movedPage = moved.prototypes[0]?.kind === "mobile" ? moved.prototypes[0].pages[0] : undefined;

    expect(movedPage?.nodes.find((node) => node.id === "card")).toMatchObject({ x: 80, y: 160 });
    expect(movedPage?.nodes.find((node) => node.id === "title")).toMatchObject({ x: 100, y: 180 });

    const deleted = workspaceReducer(moved, { type: "deleteSelection" });
    const deletedPage = deleted.prototypes[0]?.kind === "mobile" ? deleted.prototypes[0].pages[0] : undefined;
    expect(deletedPage?.nodes.map((node) => node.id)).toEqual(["root"]);
    expect(deletedPage?.nodes[0]?.childIds).toEqual([]);
  });

  it("selects a newly added node for immediate editing", () => {
    const initial = createInitialWorkspaceState(snapshot());
    const prototype = initial.prototypes[0];
    if (prototype?.kind !== "mobile") throw new Error("Expected mobile fixture");
    const page = prototype.pages[0];
    if (page === undefined) throw new Error("Expected page fixture");
    const added = workspaceReducer(initial, {
      type: "addNode",
      node: { id: "new-text", kind: "text", label: "New text", text: "Edit this text", x: 72, y: 92, width: 240, height: 54, fill: "transparent", color: "#1f2430" },
    });

    expect(added.selection).toEqual({ prototypeId: prototype.id, pageId: page.id, nodeIds: ["new-text"] });
    expect(added.promptScope).toBe("selection");
    expect(added.prototypes[0]?.kind === "mobile" && added.prototypes[0].pages[0]?.nodes.some((node) => node.id === "new-text")).toBe(true);
  });
});
