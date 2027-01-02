import { createUiReferencePrototype, evaluateUiPrototype, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { describe, expect, it } from "vitest";

import { createBlankPrototype, createDiagramPrototype, createMobilePrototype, createWebPrototype, type WorkspaceSnapshot } from "./model";
import { desktopSessionSnapshot } from "./desktop-session-snapshot";
import { generationOutputSelection } from "./generation-output";
import { prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import { AUTOMATIC_LAYOUT_MAX_ROW_WIDTH, canReloadFailedInitialGeneration, createInitialWorkspaceState, nextAutomaticPrototypeAnchor, prototypeMutationTarget, scopedPromptTargetError, workspaceReducer, type WorkspaceState } from "./workspace-state";

function mutationTargetFor(state: WorkspaceState, prototypeId = state.selection.prototypeId) {
  const prototype = state.prototypes.find((candidate) => candidate.id === prototypeId);
  if (prototype === undefined) throw new Error(`Missing placement ${prototypeId}`);
  return state.saveInFlight !== undefined && state.saveInFlight.prototypeId === prototypeId ? state.saveInFlight.target : prototypeMutationTarget(state, prototype);
}

function snapshot(): WorkspaceSnapshot {
  return {
    projectId: "project-1",
    projectName: "A24 client",
    intent: "Build a marketplace",
    prototypes: [createMobilePrototype("mobile-1", "Build a marketplace", { x: 0, y: 0 })],
    conversations: [],
  };
}

function durableSnapshot(): WorkspaceSnapshot {
  const value = snapshot();
  const prototype = value.prototypes[0];
  if (prototype === undefined) throw new Error("Expected prototype fixture");
  prototype.artifactRevisionId = "revision-1";
  prototype.artifactCreatedAt = "2026-07-31T08:00:00.000Z";
  prototype.artifactUpdatedAt = "2026-07-31T08:00:00.000Z";
  return value;
}

describe("workspace reducer", () => {
  it("marks a desktop snapshot saved when SQLite returns the same content with a different property order", () => {
    const initial = createInitialWorkspaceState({ ...durableSnapshot(), boardId: "local-board", boardRevision: 3 });
    const baseSnapshot = desktopSessionSnapshot(initial);
    const { boardId, boardRevision, ...fields } = baseSnapshot;
    const saved: WorkspaceSnapshot = { ...fields, boardId, boardRevision,
      prototypes: fields.prototypes.map(({ id, ...prototype }) => ({ ...prototype, id })),
    };
    expect(saved).toEqual(baseSnapshot);
    expect(JSON.stringify(saved)).not.toBe(JSON.stringify(baseSnapshot));
    const result = workspaceReducer({ ...initial, syncStatus: "local", hasLocalOnlyChanges: true }, {
      type: "desktopSnapshotSaved", snapshot: saved, baseSnapshot, expectedSessionId: initial.sessionId,
    });
    expect(result.syncStatus).toBe("saved");
    expect(result.hasLocalOnlyChanges).toBe(false);
    expect(desktopSessionSnapshot(result)).toEqual(baseSnapshot);
  });

  it("keeps a newer desktop edit unsaved when an older save receipt arrives", () => {
    const initial = createInitialWorkspaceState({ ...durableSnapshot(), boardId: "local-board", boardRevision: 3 });
    const baseSnapshot = desktopSessionSnapshot(initial);
    const editing = { ...initial, projectName: "New unsaved title", hasLocalOnlyChanges: true };
    const result = workspaceReducer(editing, { type: "desktopSnapshotSaved", snapshot: baseSnapshot, baseSnapshot, expectedSessionId: initial.sessionId });
    expect(result.projectName).toBe("New unsaved title");
    expect(result.syncStatus).toBe("local");
    expect(result.hasLocalOnlyChanges).toBe(true);
  });

  it("ignores a retained-generation snapshot superseded while its read was pending", () => {
    const original = { ...durableSnapshot(), boardId: "board-1", boardRevision: 8, contextRevisionId: "context-8" };
    const initial = createInitialWorkspaceState(original);
    const retained = workspaceReducer(initial, { type: "generationStarted", placeholderId: "retained", anchor: { x: 2000, y: 0 }, label: "Original", retainedSubmission: true });
    const failed = workspaceReducer(retained, { type: "generationFailed", placeholderId: "retained", message: "Receipt unavailable" });
    const result = { ...createMobilePrototype("result", "Original result", { x: 2000, y: 0 }), artifactRevisionId: "result-r1", generationId: "generation", generationPlaceholderId: "retained" };
    const latest = workspaceReducer(failed, { type: "workspaceReconciled", basePrototypes: failed.prototypes, snapshot: {
      ...original, boardRevision: 10, contextRevisionId: "context-10", projectName: "Updated project",
      prototypes: [...original.prototypes, { ...result, title: "Revised original result", artifactRevisionId: "result-r2" }],
      frames: [{ id: "frame-1", name: "New group", x: 0, y: 0, width: 900, height: 1900, locked: false, collapsed: false, bookmarked: false, childElementIds: [] }],
    } });
    const editing = workspaceReducer(latest, { type: "movePrototype", prototypeId: original.prototypes[0]!.id, x: 120, y: 140 });
    for (const boardRevision of [9, undefined]) {
      const observed = workspaceReducer(editing, { type: "generationSubmissionObserved", sessionId: editing.sessionId, placeholderId: "retained", basePrototypes: failed.prototypes,
        open: { generationId: "generation", selectionAtStart: editing.selection },
        snapshot: { ...original, boardRevision, prototypes: [...original.prototypes, result] },
      });
      expect(observed).toBe(editing);
      expect(observed).toMatchObject({ boardRevision: 10, contextRevisionId: "context-10", projectName: "Updated project", pendingSavePrototypeIds: [original.prototypes[0]!.id] });
      expect(observed.frames[0]?.name).toBe("New group");
      expect(observed.prototypes.find(prototype => prototype.id === result.id)?.artifactRevisionId).toBe("result-r2");
    }
  });

  it("keeps a locally retained failed submission visible without blocking saved Canvas navigation", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const action = { type: "generationStarted" as const, placeholderId: "retained", anchor: { x: 800, y: 0 }, label: "Original request", retainedSubmission: true };
    const running = workspaceReducer(initial, action);
    expect(workspaceReducer(running, action)).toBe(running);
    const failed = workspaceReducer(running, { type: "generationFailed", placeholderId: "retained", message: "Receipt unavailable" });
    expect(failed.syncStatus).toBe("saved"); expect(failed.prototypes.at(-1)).toMatchObject({ status: "failed", generationLabel: "Receipt unavailable", retainedSubmissionId: "retained" });
    const replaying = workspaceReducer(failed, action);
    expect(replaying.prototypes).toHaveLength(2); expect(replaying.busyGenerationIds).toEqual(["retained"]);
    const completed = workspaceReducer(replaying, { type: "generationResolved", placeholderId: "retained", prototype: { ...createMobilePrototype("created", "Result", { x: 800, y: 0 }), artifactRevisionId: "created-revision", generationId: "generation" }, prompt: { id: "prompt", role: "user", text: "Original", createdAt: "now" }, response: { id: "response", role: "assistant", text: "Created", createdAt: "now" } });
    expect(completed.prototypes.at(-1)?.retainedSubmissionId).toBeUndefined(); expect(completed.prototypes.at(-1)?.generationPlaceholderId).toBe("retained");
  });

  it("preserves a newer selection when a retained generation completes after the user moves on", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const started = workspaceReducer(initial, { type: "generationStarted", placeholderId: "retained", anchor: { x: 800, y: 0 }, label: "Original", retainedSubmission: true });
    const action = { type: "generationResolved" as const, placeholderId: "retained", prototype: createMobilePrototype("created", "Result", { x: 800, y: 0 }),
      prompt: { id: "prompt", role: "user" as const, text: "Original", createdAt: "now" },
      response: { id: "result", role: "assistant" as const, text: "Created", createdAt: "now" } };
    expect(workspaceReducer(started, action).selection.prototypeId).toBe("created");
    for (const prototypeId of [initial.prototypes[0]!.id, undefined]) {
      const changed = workspaceReducer(started, { type: "selectPrototype", prototypeId });
      const done = workspaceReducer(changed, action);
      expect(done.selection).toEqual(changed.selection);
      expect(done.busyGenerationIds).toEqual([]);
      expect(done.prototypes.at(-1)?.id).toBe("created");
    }
  });

  it("retires unconfirmed placeholders only after a complete listing for the active session", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const start = { type: "generationStarted" as const, placeholderId: "original", anchor: { x: 800, y: 0 }, label: "Original", retainedSubmission: true };
    const running = workspaceReducer(initial, start);
    const listed = { type: "generationSubmissionsListed" as const, sessionId: initial.sessionId, unconfirmedIds: [] };
    expect(workspaceReducer(running, listed)).toBe(running);
    const failed = workspaceReducer(running, { type: "generationFailed", placeholderId: "original", message: "Unconfirmed" });
    expect(workspaceReducer(failed, { ...listed, sessionId: "other" })).toBe(failed);
    expect(workspaceReducer(failed, { ...listed, unconfirmedIds: ["original"] })).toBe(failed);
    const selected = workspaceReducer(failed, { type: "selectPrototype", prototypeId: "original" });
    const moved = workspaceReducer(selected, { type: "movePrototype", prototypeId: "original", x: 900, y: 20 });
    const focused = workspaceReducer(moved, { type: "focusPrototype", prototypeId: "original" });
    const retired = workspaceReducer(focused, listed);
    expect(retired.prototypes).toEqual(initial.prototypes);
    expect(retired.selection).toEqual({ nodeIds: [] });
    expect(retired.promptScope).toBe("canvas");
    expect(retired.focusedPrototypeId).toBeUndefined();
    expect(retired.past).toEqual([]);
    expect(retired.syncStatus).toBe("saved");
    expect(workspaceReducer(retired, { type: "undo" }).prototypes).toEqual(initial.prototypes);
    const undone = workspaceReducer(moved, { type: "undo" });
    expect(undone.future).toHaveLength(1);
    expect(workspaceReducer(undone, listed).future).toEqual([]);
    expect(workspaceReducer({ ...failed, promptScope: "generate-here" }, listed).promptScope).toBe("generate-here");
  });

  it("preserves saved work, newer selections and unrelated edits when retiring a local failure", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const running = workspaceReducer(initial, { type: "generationStarted", placeholderId: "old", anchor: { x: 800, y: 0 }, label: "Original", retainedSubmission: true });
    const failed = workspaceReducer(running, { type: "generationFailed", placeholderId: "old", message: "Unconfirmed" });
    const edited = workspaceReducer(failed, { type: "movePrototype", prototypeId: "mobile-1", x: 70, y: 30 });
    const selected = workspaceReducer(edited, { type: "selectPrototype", prototypeId: "mobile-1" });
    const placeholder = failed.prototypes.at(-1)!;
    const others = [
      { ...placeholder, id: "saved", retainedSubmissionId: "saved", artifactRevisionId: "revision-2" },
      { ...placeholder, id: "admitted", retainedSubmissionId: "admitted", generationId: "generation-1" },
      { ...placeholder, id: "partial", retainedSubmissionId: "partial", generationPages: [{ id: "page", title: "Home", entrypoint: "index.html", status: "complete" as const }] },
      { ...placeholder, id: "independent", retainedSubmissionId: undefined },
    ];
    const next = workspaceReducer({ ...selected, prototypes: [...selected.prototypes, ...others] }, { type: "generationSubmissionsListed", sessionId: initial.sessionId, unconfirmedIds: [] });
    expect(next.prototypes).toEqual([selected.prototypes[0], ...others]);
    expect(next.selection).toEqual(selected.selection);
    expect(next.pendingSavePrototypeIds).toEqual(["mobile-1"]);
    expect(next.past).toHaveLength(1);
    expect(next.past[0]!.prototypes).toEqual(initial.prototypes);
    expect(workspaceReducer(next, { type: "undo" }).prototypes.some(prototype => prototype.id === "old")).toBe(false);
  });

  it("replaces the transient retained placeholder with the original saved run and its failed checks", () => {
    const original = { ...durableSnapshot(), boardId: "board-1", boardRevision: 1 };
    const running = workspaceReducer(createInitialWorkspaceState(original), { type: "generationStarted", placeholderId: "retained", anchor: { x: 800, y: 0 }, label: "Original", retainedSubmission: true });
    const snapshot: WorkspaceSnapshot = { ...original, prototypes: [...original.prototypes, { ...createBlankPrototype("retained", "Saved run", { x: 800, y: 0 }), status: "interrupted", generationId: "generation", generationPlaceholderId: "retained", generationRecovery: { intent: "Original", status: "failed", canResume: true, hasCheckpoint: true, createdAt: "now" }, generationSteps: [{ id: "verify", label: "Verify", status: "failed" }] }] };
    const loaded = workspaceReducer(running, { type: "generationSubmissionObserved", sessionId: running.sessionId, placeholderId: "retained", snapshot, basePrototypes: original.prototypes });
    expect(loaded.busyGenerationIds).toEqual([]); expect(loaded.prototypes).toHaveLength(2); expect(loaded.syncStatus).toBe("saved");
    expect(loaded.prototypes.at(-1)).toMatchObject({ generationRecovery: { status: "failed", canResume: true }, generationSteps: [{ id: "verify", status: "failed" }] });
    const opened = workspaceReducer(loaded, { type: "generationSubmissionObserved", sessionId: loaded.sessionId, placeholderId: "retained", snapshot, basePrototypes: loaded.prototypes,
      open: { generationId: "generation", selectionAtStart: loaded.selection } });
    expect(opened).toMatchObject({ focusedPrototypeId: "retained", focusRequestId: 1, selection: { prototypeId: "retained", nodeIds: [] } });
  });

  it("focuses the confirmed result only for a current explicit open, preserving newer selection and prompt intent", () => {
    const original = { ...durableSnapshot(), boardId: "board-1", boardRevision: 1 };
    const initial = workspaceReducer(createInitialWorkspaceState(original), { type: "setPromptScope", scope: "generate-here" });
    const result = { ...createMobilePrototype("result", "Original result", { x: 2000, y: 0 }), artifactRevisionId: "result-r1", generationId: "generation" };
    const observed = { type: "generationSubmissionObserved" as const, sessionId: initial.sessionId, placeholderId: "retained", basePrototypes: initial.prototypes,
      snapshot: { ...original, boardRevision: 2, prototypes: [...original.prototypes, result] } };
    const open = { generationId: "generation", selectionAtStart: initial.selection };
    const opened = workspaceReducer(initial, { ...observed, open });
    expect(opened).toMatchObject({ focusedPrototypeId: "result", focusRequestId: 1, selection: { prototypeId: "result", nodeIds: [] }, promptScope: "generate-here" });
    expect(workspaceReducer(opened, { ...observed, open: { ...open, selectionAtStart: opened.selection } }).focusRequestId).toBe(2);
    expect(workspaceReducer(initial, { ...observed, open, sessionId: "other" })).toBe(initial);
    expect(workspaceReducer(initial, observed).selection).toBe(initial.selection);
    expect(workspaceReducer(initial, { ...observed, open: { ...open, generationId: "missing" } }).selection).toBe(initial.selection);
    const editing = workspaceReducer(initial, { type: "selectNode", prototypeId: "mobile-1", nodeId: "mobile-1:page:1:node:2", additive: false });
    expect(workspaceReducer(editing, { ...observed, open: { ...open, selectionAtStart: editing.selection } })).toMatchObject({
      promptScope: "prototype", selection: { prototypeId: "result", nodeIds: [] },
    });
    const local = { ...initial, prototypes: [...initial.prototypes, { ...result, generationId: "different" }] };
    expect(workspaceReducer(local, { ...observed, open }).selection).toBe(initial.selection);
    const cleared = workspaceReducer(initial, { type: "selectPrototype" });
    const reselected = workspaceReducer(cleared, { type: "selectPrototype", prototypeId: initial.selection.prototypeId });
    for (const current of [cleared, reselected]) {
      const updated = workspaceReducer(current, { ...observed, open });
      expect(updated.selection).toBe(current.selection);
      expect(updated.focusRequestId).toBe(0);
      expect(updated.boardRevision).toBe(2);
    }
    expect(workspaceReducer(cleared, observed).selection).toBe(cleared.selection);
  });

  it("keeps one message when the same task result is observed again, while retaining later attempts", () => {
    const entry = { id: "agent-result:task:1", role: "assistant" as const, text: "Prepared one candidate", createdAt: "now" };
    const state = workspaceReducer(createInitialWorkspaceState(snapshot()), { type: "conversationAdded", entry });
    expect(workspaceReducer(state, { type: "conversationAdded", entry: { ...entry, createdAt: "later" } })).toBe(state);
    const next = workspaceReducer(state, { type: "conversationAdded", entry: { ...entry, id: "agent-result:task:2" } });
    expect(next.conversations.map(message => message.id)).toEqual([entry.id, "agent-result:task:2"]);
  });

  it("updates the board revision together with a newly generated artifact", () => {
    const state = workspaceReducer(createInitialWorkspaceState({ ...snapshot(), boardId: "board-1", boardRevision: 1, contextRevisionId: "context-1" }), {
      type: "generationStarted", placeholderId: "pending", anchor: { x: 800, y: 0 }, label: "Second diagram",
    });
    const prototype = { ...createMobilePrototype("second", "Second artifact", { x: 800, y: 0 }), id: "element-2", boardElementId: "element-2", artifactRevisionId: "revision-2" };
    const completed = workspaceReducer(state, {
      type: "generationResolved", placeholderId: "pending", prototype,
      boardId: "board-1", boardRevision: 2, contextRevisionId: "context-2",
      prompt: { id: "prompt", role: "user", text: "Generate another artifact", createdAt: "now" },
      response: { id: "reply", role: "assistant", text: "Created", createdAt: "now" },
    });
    expect(completed).toMatchObject({ boardId: "board-1", boardRevision: 2, contextRevisionId: "context-2", selection: { prototypeId: "element-2" } });
    expect(completed.prototypes.find((item) => item.id === "element-2")).toMatchObject({ artifactId: "second", boardElementId: "element-2", artifactRevisionId: "revision-2" });
    expect(completed.busyGenerationIds).toEqual([]);
  });

  it("keeps the newest board revision when concurrent generations finish out of order", () => {
    let state = createInitialWorkspaceState({ ...snapshot(), boardId: "board-1", boardRevision: 1, contextRevisionId: "context-1" });
    for (const placeholderId of ["pending-2", "pending-3"]) state = workspaceReducer(state, { type: "generationStarted", placeholderId, anchor: { x: 800, y: 0 }, label: placeholderId });
    for (const revision of [3, 2]) state = workspaceReducer(state, {
      type: "generationResolved", placeholderId: `pending-${revision}`, prototype: createMobilePrototype(`result-${revision}`, "Generated", { x: 800, y: 0 }),
      boardId: "board-1", boardRevision: revision, contextRevisionId: `context-${revision}`,
      prompt: { id: `prompt-${revision}`, role: "user", text: "Generate", createdAt: "now" },
      response: { id: `reply-${revision}`, role: "assistant", text: "Created", createdAt: "now" },
    });
    expect(state).toMatchObject({ boardId: "board-1", boardRevision: 3, contextRevisionId: "context-3" });
    expect(state.prototypes.map((item) => item.id)).toEqual(["mobile-1", "result-2", "result-3"]);
    expect(state.busyGenerationIds).toEqual([]);
  });

  it("ignores a generation result from another board even if its placeholder matches", () => {
    const state = workspaceReducer(createInitialWorkspaceState({ ...snapshot(), boardId: "current-board", boardRevision: 1 }), {
      type: "generationStarted", placeholderId: "pending", anchor: { x: 800, y: 0 }, label: "Generate",
    });
    expect(workspaceReducer(state, {
      type: "generationResolved", placeholderId: "pending", prototype: createMobilePrototype("foreign", "Other board", { x: 800, y: 0 }),
      boardId: "other-board", boardRevision: 5, contextRevisionId: "other-context",
      prompt: { id: "prompt", role: "user", text: "Generate", createdAt: "now" },
      response: { id: "reply", role: "assistant", text: "Created", createdAt: "now" },
    })).toBe(state);
  });

  it("rejects a previous board response during the new canvas creation window", () => {
    const creating = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending-B", anchor: { x: 0, y: 0 } });
    const lateA = workspaceReducer(creating, { type: "workspaceReconciled", snapshot: { ...snapshot(), boardId: "A" } });
    expect(lateA).toBe(creating);
    const bound = workspaceReducer(lateA, { type: "canvasCreated", placeholderId: "pending-B", projectId: "project-1", boardId: "B" });
    expect(bound.boardId).toBe("B");
    expect(bound.busyGenerationIds).toEqual(["pending-B"]);
    const home = workspaceReducer(bound, { type: "returnHome" });
    const reopened = workspaceReducer(home, { type: "openSession" });
    expect(reopened.prototypes[0]?.id).toBe("pending-B");
    const loaded = workspaceReducer(reopened, { type: "workspaceLoaded", placeholderId: "pending-B", snapshot: { ...snapshot(), boardId: "B" } });
    expect(loaded.prototypes.map((p) => p.id)).toEqual(snapshot().prototypes.map((p) => p.id));
  });

  it("cannot restore a previous canvas from a late creation result after navigation", () => {
    const creating = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "old-pending", anchor: { x: 0, y: 0 } });
    const fresh = workspaceReducer(creating, { type: "newSession" });
    const opened = workspaceReducer(fresh, { type: "sessionLoaded", snapshot: { ...snapshot(), boardId: "other-board" } });
    expect(workspaceReducer(opened, { type: "workspaceLoaded", placeholderId: "old-pending", snapshot: snapshot() })).toBe(opened);
  });

  it("clears old board identity and undo history before creating another canvas", () => {
    const current = createInitialWorkspaceState({ ...snapshot(), boardId: "old-board", boardRevision: 9 });
    current.past = [{ prototypes: current.prototypes, prototypeIds: current.prototypes.map((p) => p.id), label: "Old edit" }];
    const next = workspaceReducer(current, { type: "enterWorkspace", placeholderId: "new-pending", anchor: { x: 0, y: 0 } });
    expect(next.boardId).toBeUndefined();
    expect(next.boardRevision).toBeUndefined();
    expect(next.past).toEqual([]);
    expect(workspaceReducer(next, { type: "undo" }).prototypes).toEqual(next.prototypes);
  });

  it("isolates conversations and completed TODOs when creating a canvas directly from home", () => {
    const previousSnapshot: WorkspaceSnapshot = {
      ...snapshot(),
      boardId: "accounting-board",
      intent: "Design an iOS accounting app",
      conversations: [
        { id: "accounting-prompt", role: "user", text: "Design an iOS accounting app", createdAt: "2026-09-15T08:00:00.000Z" },
        { id: "accounting-response", role: "assistant", text: "Created an editable Draft.", createdAt: "2026-09-15T08:01:00.000Z", generationProgress: { steps: [{ id: "accounting-home", label: "Build the accounting home screen", status: "complete" }], sources: [] } },
      ],
    };
    const original = structuredClone(previousSnapshot);
    const home = workspaceReducer(createInitialWorkspaceState(previousSnapshot), { type: "returnHome" });
    expect(workspaceReducer(home, { type: "openSession" }).conversations).toEqual(original.conversations);

    const intent = "Design a website for an independent coffee brand";
    const prompted = workspaceReducer(home, { type: "setIntent", value: intent });
    const creating = workspaceReducer(prompted, { type: "enterWorkspace", placeholderId: "coffee-pending", anchor: { x: 0, y: 0 }, kind: "web" });
    expect(creating.projectName).toBe(intent.slice(0, 42));
    expect(creating.conversations).toEqual([]);
    expect(creating.prototypes[0]?.generationSteps).toBeUndefined();

    const bound = workspaceReducer(creating, { type: "canvasCreated", placeholderId: "coffee-pending", projectId: "project-1", boardId: "coffee-board" });
    const progress = { steps: [{ id: "coffee-home", label: "Build the coffee brand homepage", status: "active" as const }], sources: [] };
    const working = workspaceReducer(bound, { type: "generationProgressed", placeholderId: "coffee-pending", phase: progress });
    expect(working.conversations).toEqual([]);
    expect(working.prototypes[0]?.generationSteps).toEqual(progress.steps);
    expect(workspaceReducer(working, { type: "workspaceFailed", placeholderId: "coffee-pending", message: "Generation failed" }).conversations).toEqual([]);

    const coffeeSnapshot: WorkspaceSnapshot = {
      ...snapshot(),
      boardId: "coffee-board",
      intent,
      conversations: [
        { id: "coffee-prompt", role: "user", text: intent, createdAt: "2026-09-15T08:02:00.000Z" },
        { id: "coffee-response", role: "assistant", text: "Created a coffee website.", createdAt: "2026-09-15T08:03:00.000Z" },
      ],
    };
    const completed = workspaceReducer(working, { type: "workspaceLoaded", placeholderId: "coffee-pending", snapshot: coffeeSnapshot });
    expect(completed.conversations.map((entry) => entry.id)).toEqual(["coffee-prompt", "coffee-response"]);
    expect(completed.conversations[1]?.generationProgress?.steps.map((step) => step.id)).toEqual(["coffee-home"]);
    expect(previousSnapshot).toEqual(original);
  });

  it.each([
    ["architecture", "Architecture diagram", { width: 1120, height: 640 }],
    ["web", "Web App", { width: 1200, height: 760 }],
    ["mobile", "Mobile App", { width: 390, height: 844 }],
    ["scene", "3D Scene", { width: 960, height: 640 }],
  ] as const)("reserves a %s surface before the model returns its content", (kind, title, size) => {
    const state = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 }, kind });
    expect(state.prototypes[0]).toMatchObject({ title, placeholderKind: kind, status: "generating", ...size });
    expect(state.prototypes[0]?.generationSteps).toBeUndefined();
  });

  it("derives a concise, intent-specific surface title instead of a generic prototype label", () => {
    const prompted = workspaceReducer(
      createInitialWorkspaceState(),
      { type: "setIntent", value: "创建一个跑步app，参考Nike Running的风格" },
    );
    const mobile = workspaceReducer(prompted, { type: "enterWorkspace", placeholderId: "run-app", anchor: { x: 0, y: 0 }, kind: "mobile" });
    expect(mobile.prototypes[0]).toMatchObject({ title: "跑步App", placeholderKind: "mobile", status: "generating" });

    const englishPrompt = workspaceReducer(
      createInitialWorkspaceState(),
      { type: "setIntent", value: "Please create a SaaS billing dashboard, with Stripe metrics" },
    );
    const web = workspaceReducer(englishPrompt, { type: "enterWorkspace", placeholderId: "saas-web", anchor: { x: 0, y: 0 }, kind: "web" });
    expect(web.prototypes[0]).toMatchObject({ title: "SaaS billing dashboard", placeholderKind: "web", status: "generating" });
  });

  it("uses the planned surface size when reserving space beside existing content", () => {
    const state = createInitialWorkspaceState(snapshot());
    const size = { width: 1200, height: 760 };
    const anchor = nextAutomaticPrototypeAnchor(state.prototypes, { x: 100, y: 100 }, size);
    const pending = workspaceReducer(state, { type: "generationStarted", placeholderId: "pending", anchor, label: "Web App", size, kind: "web" });
    expect(pending.prototypes.at(-1)).toMatchObject({ title: "Web App", placeholderKind: "web", ...anchor, ...size });
    expect(pending.prototypes[0]).toEqual(state.prototypes[0]);
  });

  it("applies local edits to the original surface and undoes without restoring the progress placeholder", () => {
    const loaded = createInitialWorkspaceState(snapshot());
    const basePrototype = structuredClone(loaded.prototypes[0]!);
    const edited = structuredClone(basePrototype);
    edited.title = "Edited title";
    edited.sourceFiles = [{ path: "src/page.tsx", content: "saved source" }];
    const started = workspaceReducer(loaded, { type: "generationStarted", placeholderId: "pending-edit", anchor: { x: 800, y: 0 }, label: "Editing" });
    const moved = workspaceReducer(started, { type: "movePrototype", prototypeId: basePrototype.id, x: 87, y: 42 });
    const completed = workspaceReducer(moved, { type: "artifactEditResolved", placeholderId: "pending-edit", basePrototype, prototype: edited, prompt: { id: "prompt", role: "user", text: "Edit title", createdAt: "now" }, response: { id: "result", role: "assistant", text: "Updated", createdAt: "now" } });
    expect(completed.prototypes).toHaveLength(1);
    expect(completed.prototypes[0]).toMatchObject({ id: basePrototype.id, x: 87, y: 42, title: "Edited title", sourceFiles: edited.sourceFiles });
    expect(completed.busyGenerationIds).toEqual([]);
    const undone = workspaceReducer(completed, { type: "undo" });
    expect(undone.prototypes).toHaveLength(1);
    expect(undone.prototypes[0]).toMatchObject({ id: basePrototype.id, title: basePrototype.title, x: 87, y: 42 });
    expect(workspaceReducer(undone, { type: "redo" }).prototypes).toEqual(completed.prototypes);
    expect(workspaceReducer(undone, { type: "undo" }).prototypes.map((prototype) => prototype.id)).toEqual([basePrototype.id]);
  });

  it("keeps newer local edits when a stale model result arrives", () => {
    const loaded = createInitialWorkspaceState(snapshot());
    const basePrototype = structuredClone(loaded.prototypes[0]!);
    const started = workspaceReducer(loaded, { type: "generationStarted", placeholderId: "pending-edit", anchor: { x: 800, y: 0 }, label: "Editing" });
    const changed = { ...started, prototypes: started.prototypes.map((prototype) => prototype.id === basePrototype.id ? { ...prototype, title: "Newer manual title" } : prototype) };
    const completed = workspaceReducer(changed, { type: "artifactEditResolved", placeholderId: "pending-edit", basePrototype, prototype: { ...basePrototype, title: "Stale model title" }, prompt: { id: "prompt", role: "user", text: "Edit", createdAt: "now" }, response: { id: "result", role: "assistant", text: "Updated", createdAt: "now" } });
    expect(completed.prototypes).toHaveLength(1);
    expect(completed.prototypes[0]?.title).toBe("Newer manual title");
    expect(completed.conversations.at(-1)?.text).toContain("changed while the edit was running");
    expect(completed.busyGenerationIds).toEqual([]);
  });

  it("retains prompt-specific TODOs and sources through rendering and completion", () => {
    const progress = { steps: [{ id: "github-docs", label: "Read the GitHub architecture docs", status: "complete" as const }], sources: [{ title: "GitHub docs", url: "https://docs.github.com/" }] };
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    const planned = workspaceReducer(started, { type: "generationProgressed", placeholderId: "pending", phase: progress });
    const rendering = workspaceReducer(planned, { type: "generationProgressed", placeholderId: "pending", phase: "rendering" });
    expect(rendering.prototypes[0]?.generationSteps).toEqual(progress.steps);
    const completed = workspaceReducer(rendering, { type: "generationResolved", placeholderId: "pending", prototype: createMobilePrototype("result", "Docs", { x: 0, y: 0 }), prompt: { id: "question", role: "user", text: "Research GitHub", createdAt: "now" }, response: { id: "answer", role: "assistant", text: "Done", createdAt: "now" } });
    expect(completed.prototypes[0]?.generationSources).toEqual(progress.sources);
    expect(completed.conversations[1]?.generationProgress).toEqual(progress);
    const late = workspaceReducer(completed, { type: "generationProgressed", placeholderId: "pending", phase: { ...progress, sources: [] } });
    expect(late.prototypes).toEqual(completed.prototypes);
  });

  it("preserves completed TODOs and source evidence on a failed step", () => {
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const planned = workspaceReducer(started, { type: "generationProgressed", placeholderId: "pending", phase: { steps: [{ id: "search", label: "Search", status: "complete" }, { id: "draw", label: "Draw", status: "active" }], sources: [{ title: "Docs", url: "https://docs.github.com" }] } });
    const failed = workspaceReducer(planned, { type: "workspaceFailed", placeholderId: "pending", message: "Generation failed" });
    expect(failed.prototypes[0]?.generationSteps?.map((step) => step.status)).toEqual(["complete", "failed"]);
    expect(failed.prototypes[0]?.generationSources).toHaveLength(1);
    expect(failed.busyGenerationIds).toEqual([]);
  });

  it("keeps optional-step warnings through lifecycle updates, completion and history", () => {
    const progress = { steps: [{ id: "search", label: "Search references", status: "skipped" as const }, { id: "build", label: "Build the draft", status: "complete" as const }], sources: [], warnings: [{ code: "generation_web_search_incomplete" as const, message: "Web search did not complete. Online information could not be verified.", stepId: "search" }] };
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: progress });
    expect(state.prototypes[0]).toMatchObject({ generationProgress: 100, generationLabel: "Completed with warnings" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: "rendering" });
    expect(state.prototypes[0]?.generationWarnings).toEqual(progress.warnings);
    state = workspaceReducer(state, { type: "generationResolved", placeholderId: "pending", prototype: createMobilePrototype("result", "Draft", { x: 0, y: 0 }), prompt: { id: "question", role: "user", text: "Build a draft", createdAt: "now" }, response: { id: "answer", role: "assistant", text: "Done", createdAt: "now" } });
    expect(state.prototypes[0]).toMatchObject({ status: "draft", generationWarnings: progress.warnings, generationLabel: "Completed with warnings" });
    expect(state.conversations.at(-1)?.generationProgress).toEqual(progress);
    expect(state.busyGenerationIds).toEqual([]);
  });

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

  it("starts a new local session without mutating the previous snapshot", () => {
    const previous = createInitialWorkspaceState(snapshot());
    const fresh = workspaceReducer(previous, { type: "newSession" });

    expect(fresh.stage).toBe("entry");
    expect(fresh.projectId).toBeUndefined();
    expect(fresh.prototypes).toEqual([]);
    expect(previous.prototypes).toHaveLength(1);
  });

  it("ignores a late workspace load after creation has entered the active workspace", () => {
    const active = workspaceReducer(createInitialWorkspaceState(), {
      type: "enterWorkspace",
      placeholderId: "pending-1",
      anchor: { x: 0, y: 0 },
    });

    expect(workspaceReducer(active, { type: "sessionLoaded", snapshot: snapshot() })).toBe(active);
  });

  it.each(["understanding", "structuring", "validating", "rendering"] as const)("keeps the %s lifecycle phase out of the TODO plan", (phase) => {
    const initial = createInitialWorkspaceState(snapshot());
    const started = workspaceReducer(initial, { type: "generationStarted", placeholderId: "pending", anchor: { x: 900, y: 0 }, label: "Generating Diagram" });
    const progressed = workspaceReducer(started, { type: "generationProgressed", placeholderId: "pending", phase });
    const pending = progressed.prototypes.find((prototype) => prototype.id === "pending");

    expect(started.prototypes.at(-1)?.generationSteps).toBeUndefined();
    expect(pending?.generationLabel).toBeTruthy();
    expect(pending?.generationSteps).toBeUndefined();
    expect(pending?.generationProgress).toBeUndefined();

    const failed = workspaceReducer(progressed, { type: "generationFailed", placeholderId: "pending", message: "Schema mismatch" });
    const failedPrototype = failed.prototypes.find((prototype) => prototype.id === "pending");
    expect(failedPrototype).toMatchObject({ status: "failed", generationLabel: "Schema mismatch" });
    expect(failedPrototype?.generationSteps).toBeUndefined();
    expect(failedPrototype?.generationProgress).toBeUndefined();
    expect(failed.busyGenerationIds).toEqual([]);
    expect(failed.syncStatus).toBe("local");
  });

  it("does not report saving before the first artifact is generated", () => {
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 }, kind: "mobile" });
    expect(started.syncStatus).toBe("saved");
    const bound = workspaceReducer(started, { type: "canvasCreated", placeholderId: "pending", projectId: "project-1", boardId: "board-1" });
    expect(bound.syncStatus).toBe("saved");

    const durable = createInitialWorkspaceState(durableSnapshot());
    const generating = workspaceReducer(durable, { type: "generationStarted", placeholderId: "pending-2", anchor: { x: 900, y: 0 }, label: "Mobile prototype" });
    expect(generating.syncStatus).toBe("saved");

    const localEdited = workspaceReducer(durable, { type: "movePrototype", prototypeId: durable.prototypes[0]!.id, x: 100, y: 120 });
    const generatingWithUnsavedEdit = workspaceReducer(localEdited, { type: "generationStarted", placeholderId: "pending-3", anchor: { x: 900, y: 0 }, label: "Mobile prototype" });
    expect(generatingWithUnsavedEdit.syncStatus).toBe("local");
  });

  it("waits for the model plan during initial creation and records no invented history without one", () => {
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    expect(started.prototypes[0]?.generationSteps).toBeUndefined();
    const completed = workspaceReducer(started, { type: "generationResolved", placeholderId: "pending", prototype: createMobilePrototype("result", "Booking", { x: 0, y: 0 }), prompt: { id: "prompt", role: "user", text: "Create a booking app", createdAt: "now" }, response: { id: "answer", role: "assistant", text: "Done", createdAt: "now" } });
    expect(completed.prototypes[0]?.generationSteps).toBeUndefined();
    expect(completed.conversations[1]?.generationProgress).toBeUndefined();
  });

  it("preserves the active intent-specific task when generic lifecycle events arrive", () => {
    const progress = { steps: [{ id: "booking", label: "设计预约时段选择和确认流程", status: "active" as const }], sources: [] };
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: progress });
    for (const phase of ["structuring", "validating", "rendering"] as const) {
      state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase });
      expect(state.prototypes[0]?.generationSteps).toEqual(progress.steps);
      expect(state.prototypes[0]?.generationLabel).toBe(progress.steps[0]!.label);
      expect(state.prototypes[0]?.generationProgress).toBe(0);
    }
  });

  it("keeps the workspace usable after initial generation fails", () => {
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const failed = workspaceReducer(started, { type: "workspaceFailed", placeholderId: "pending", message: "Invalid model output" });

    expect(failed.busyGenerationIds).toEqual([]);
    expect(failed.syncStatus).toBe("local");
  });

  it("can reopen a failed initial generation after recovery polling loads the empty Board revision", () => {
    const empty: WorkspaceSnapshot = { projectId: "project-1", boardId: "board-1", boardRevision: 0, contextRevisionId: "context-1", projectName: "Failed canvas", intent: "Build a marketplace", prototypes: [], frames: [], conversations: [] };
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const bound = workspaceReducer(started, { type: "canvasCreated", placeholderId: "pending", projectId: empty.projectId, boardId: empty.boardId! });
    const failed = workspaceReducer(bound, { type: "workspaceFailed", placeholderId: "pending", message: "Generation failed before saving" });
    expect(canReloadFailedInitialGeneration(failed)).toBe(true);
    const polled = workspaceReducer(failed, { type: "workspaceReconciled", snapshot: empty, basePrototypes: failed.prototypes });
    expect(polled.boardRevision).toBe(0);
    expect(polled.prototypes[0]?.status).toBe("failed");
    const home = workspaceReducer(polled, { type: "returnHome" });
    expect(canReloadFailedInitialGeneration(home)).toBe(true);
    const reloaded = workspaceReducer(workspaceReducer(home, { type: "newSession" }), { type: "sessionLoaded", snapshot: empty });
    const reopened = workspaceReducer(reloaded, { type: "openSession" });
    expect(reopened).toMatchObject({ stage: "workspace", boardId: empty.boardId, boardRevision: 0, prototypes: [], syncStatus: "saved" });
  });

  it("restarts a failed Home placeholder only in its original workspace, preserving the session", () => {
    const initial = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const bound = workspaceReducer(initial, { type: "canvasCreated", placeholderId: "pending", projectId: "project-1", boardId: "board-1" });
    const failed = workspaceReducer(bound, { type: "workspaceFailed", placeholderId: "pending", message: "Generation failed" });
    const retry = { type: "generationStarted" as const, placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Retry", retryHomeOnBoard: "board-1" };
    const restarted = workspaceReducer(failed, retry);
    expect(restarted).toMatchObject({ sessionId: failed.sessionId, boardId: "board-1", busyGenerationIds: ["pending"], prototypes: [{ id: "pending", status: "generating" }] });
    expect(workspaceReducer(restarted, retry)).toBe(restarted);
    expect(workspaceReducer(failed, { ...retry, retryHomeOnBoard: "board-2" })).toBe(failed);
    const saved = { ...failed, prototypes: failed.prototypes.map(prototype => ({ ...prototype, artifactRevisionId: "saved" })) };
    expect(workspaceReducer(saved, retry)).toBe(saved);
    const populated = { ...failed, prototypes: durableSnapshot().prototypes };
    const continued = workspaceReducer(populated, retry);
    expect(continued.sessionId).toBe(populated.sessionId);
    expect(continued.prototypes.slice(0, -1)).toEqual(populated.prototypes);
    expect(continued.prototypes.at(-1)?.id).toBe("pending");
  });

  it("does not discard durable generation recovery or unsaved edits when reopening", () => {
    const started = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const bound = workspaceReducer(started, { type: "canvasCreated", placeholderId: "pending", projectId: "project-1", boardId: "board-1" });
    const failed = workspaceReducer(bound, { type: "workspaceFailed", placeholderId: "pending", message: "Generation failed" });
    for (const metadata of [
      { artifactRevisionId: "saved-revision" },
      { boardElementId: "saved-element" },
      { generationRecovery: { intent: "Build pages", status: "failed" as const, canResume: true, createdAt: "2026-09-15T00:00:00.000Z" } },
    ]) expect(canReloadFailedInitialGeneration({ ...failed, prototypes: failed.prototypes.map(prototype => ({ ...prototype, ...metadata })) })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, prototypes: [...failed.prototypes, ...durableSnapshot().prototypes] })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, hasLocalOnlyChanges: true })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, busyGenerationIds: ["pending"] })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, pendingSavePrototypeIds: ["pending"] })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, saveInFlight: { prototypeId: "pending", editSequence: 1, target: mutationTargetFor(failed, "pending") } })).toBe(false);
    expect(canReloadFailedInitialGeneration({ ...failed, saveErrorPrototypeIds: ["pending"] })).toBe(false);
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

  it("undoes and redoes only the edited artifact after an unrelated Candidate Apply and selection change", () => {
    const initialSnapshot = durableSnapshot();
    initialSnapshot.boardId = "board-1";
    initialSnapshot.boardRevision = 1;
    const first = initialSnapshot.prototypes[0]!;
    first.boardElementId = "element-a";
    first.id = "element-a";
    const second = { ...createMobilePrototype("artifact-b", "Artifact B", { x: 2000, y: 0 }), id: "element-b", boardElementId: "element-b", artifactRevisionId: "b-r1" };
    initialSnapshot.prototypes.push(second);
    let state = createInitialWorkspaceState(initialSnapshot);
    state = workspaceReducer(state, { type: "renamePrototype", value: "Manual A" });
    const editSequence = state.editSequenceByPrototype[first.id]!;
    state = workspaceReducer(state, { type: "saveDraftStarted", target: mutationTargetFor(state, first.id), prototypeId: first.id, editSequence });
    state = workspaceReducer(state, { type: "saveDraftResolved", target: mutationTargetFor(state, first.id), prototypeId: first.id, editSequence, prototype: { ...state.prototypes[0]!, artifactRevisionId: "a-r2", version: 2 }, boardRevision: 2 });
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: second.id });
    state = workspaceReducer(state, {
      type: "artifactRevisionsReconciled", basePrototypes: [second],
      snapshot: { ...initialSnapshot, boardRevision: 3, prototypes: [state.prototypes[0]!, { ...second, title: "Applied B", artifactRevisionId: "b-r2", version: 2 }] },
      response: { id: "applied-b", role: "assistant", text: "Applied B", createdAt: "now" },
    });
    const appliedSecond = state.prototypes[1]!;
    const undone = workspaceReducer(state, { type: "undo" });
    expect(undone.prototypes[0]).toMatchObject({ title: first.title, artifactRevisionId: "a-r2", version: 2 });
    expect(undone.prototypes[1]).toBe(appliedSecond);
    expect(undone.pendingSavePrototypeIds).toEqual([first.id]);
    expect(undone.selection.prototypeId).toBe(second.id);
    const undoSequence = undone.editSequenceByPrototype[first.id]!;
    const savingUndo = workspaceReducer(undone, { type: "saveDraftStarted", target: mutationTargetFor(undone, first.id), prototypeId: first.id, editSequence: undoSequence });
    const savedUndo = workspaceReducer(savingUndo, { type: "saveDraftResolved", target: mutationTargetFor(savingUndo, first.id), prototypeId: first.id, editSequence: undoSequence, prototype: { ...undone.prototypes[0]!, artifactRevisionId: "a-r3", version: 3 } });
    const redone = workspaceReducer(workspaceReducer(savedUndo, { type: "selectPrototype" }), { type: "redo" });
    expect(redone.prototypes[0]).toMatchObject({ title: "Manual A", artifactRevisionId: "a-r3", version: 3 });
    expect(redone.prototypes[1]).toEqual(appliedSecond);
    expect(redone.pendingSavePrototypeIds).toEqual([first.id]);
    expect(redone.editSequenceByPrototype[second.id]).toBeUndefined();
  });

  it("scopes history membership changes without removing unrelated current surfaces", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const original = initial.prototypes[0]!;
    const duplicated = workspaceReducer(initial, { type: "duplicateSelection", idSuffix: "copy" });
    const copy = duplicated.prototypes[1]!;
    const later = createMobilePrototype("later", "Created later", { x: 4000, y: 0 });
    const current = { ...duplicated, prototypes: [...duplicated.prototypes, later] };
    const undone = workspaceReducer(current, { type: "undo" });
    expect(undone.prototypes.map((prototype) => prototype.id)).toEqual([original.id, later.id]);
    expect(undone.prototypes[1]).toBe(later);
    const redone = workspaceReducer(undone, { type: "redo" });
    expect(redone.prototypes.map((prototype) => prototype.id)).toEqual([original.id, copy.id, later.id]);
    expect(redone.prototypes[2]).toBe(later);
    const selected = workspaceReducer(redone, { type: "selectPrototype", prototypeId: original.id });
    const deleted = workspaceReducer(selected, { type: "deleteSelection" });
    const restored = workspaceReducer(deleted, { type: "undo" });
    expect(restored.prototypes.map((prototype) => prototype.id)).toEqual([original.id, copy.id, later.id]);
    expect(restored.prototypes[2]).toBe(later);
  });

  it("keeps or reverts the selected draft", () => {
    const initial = createInitialWorkspaceState(snapshot());
    const kept = workspaceReducer(initial, { type: "keepSelected", target: mutationTargetFor(initial) });
    const reverted = workspaceReducer(initial, { type: "revertSelected", target: mutationTargetFor(initial) });

    expect(kept.prototypes[0]?.status).toBe("kept");
    expect(kept.syncStatus).toBe("local");
    expect(reverted.prototypes).toEqual([]);
    expect(reverted.syncStatus).toBe("saved");
    expect(reverted.selection).toEqual({ nodeIds: [] });
  });

  it("queues durable edits and transitions local to saving to saved", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const prototype = initial.prototypes[0];
    if (prototype?.kind !== "mobile") throw new Error("Expected mobile fixture");
    const page = prototype.pages[0];
    const node = page?.nodes[0];
    if (page === undefined || node === undefined) throw new Error("Expected page fixture");
    const selected = workspaceReducer(initial, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: node.id, additive: false });
    const edited = workspaceReducer(selected, { type: "updateSelectedNode", fields: { text: "Durable edit" } });
    const sequence = edited.editSequenceByPrototype[prototype.id];
    if (sequence === undefined) throw new Error("Expected edit sequence");
    const saving = workspaceReducer(edited, { type: "saveDraftStarted", target: mutationTargetFor(edited, prototype.id), prototypeId: prototype.id, editSequence: sequence });
    const savedPrototype = { ...saving.prototypes[0]!, artifactRevisionId: "revision-2", artifactUpdatedAt: "2026-07-31T08:01:00.000Z", version: 2 };
    const saved = workspaceReducer(saving, { type: "saveDraftResolved", target: mutationTargetFor(saving, prototype.id), prototypeId: prototype.id, editSequence: sequence, prototype: savedPrototype, boardId: "board-1", boardRevision: 4, contextRevisionId: "context-4" });

    expect(edited.syncStatus).toBe("local");
    expect(edited.pendingSavePrototypeIds).toEqual([prototype.id]);
    expect(saving.syncStatus).toBe("saving");
    expect(saved.syncStatus).toBe("saved");
    expect(saved.pendingSavePrototypeIds).toEqual([]);
    expect(saved.prototypes[0]).toMatchObject({ artifactRevisionId: "revision-2", version: 2 });
    expect(saved).toMatchObject({ boardId: "board-1", boardRevision: 4, contextRevisionId: "context-4" });
  });

  it("does not queue durable saves for selection or no-op mutations", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const prototype = initial.prototypes[0];
    if (prototype?.kind !== "mobile") throw new Error("Expected mobile fixture");
    const page = prototype.pages[0];
    const node = page?.nodes[0];
    if (page === undefined || node === undefined) throw new Error("Expected page fixture");

    const selected = workspaceReducer(initial, {
      type: "selectNode",
      prototypeId: prototype.id,
      pageId: page.id,
      nodeId: node.id,
      additive: false,
    });
    const unchangedPlacement = workspaceReducer(selected, {
      type: "movePrototype",
      prototypeId: prototype.id,
      x: prototype.x,
      y: prototype.y,
    });
    const unchangedNode = workspaceReducer(selected, {
      type: "moveNode",
      prototypeId: prototype.id,
      pageId: page.id,
      nodeId: node.id,
      x: node.x,
      y: node.y,
    });
    const unchangedField = workspaceReducer(selected, {
      type: "updateNode",
      prototypeId: prototype.id,
      pageId: page.id,
      nodeId: node.id,
      fields: { fill: node.fill },
    });

    expect(selected.pendingSavePrototypeIds).toEqual([]);
    expect(unchangedPlacement).toBe(selected);
    expect(unchangedNode).toBe(selected);
    expect(unchangedField).toBe(selected);
  });

  it("keeps a newer edit pending when an older save resolves", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const prototype = initial.prototypes[0];
    if (prototype === undefined) throw new Error("Expected prototype fixture");
    const moved = workspaceReducer(initial, { type: "movePrototype", prototypeId: prototype.id, x: 100, y: 120 });
    const firstSequence = moved.editSequenceByPrototype[prototype.id]!;
    const saving = workspaceReducer(moved, { type: "saveDraftStarted", target: mutationTargetFor(moved, prototype.id), prototypeId: prototype.id, editSequence: firstSequence });
    const movedAgain = workspaceReducer(saving, { type: "movePrototype", prototypeId: prototype.id, x: 200, y: 240 });
    const savedPrototype = { ...moved.prototypes[0]!, artifactRevisionId: "revision-2", version: 2 };
    const resolved = workspaceReducer(movedAgain, { type: "saveDraftResolved", target: mutationTargetFor(movedAgain, prototype.id), prototypeId: prototype.id, editSequence: firstSequence, prototype: savedPrototype });

    expect(resolved.prototypes[0]).toMatchObject({ x: 200, y: 240, artifactRevisionId: "revision-2", version: 2 });
    expect(resolved.pendingSavePrototypeIds).toEqual([prototype.id]);
    expect(resolved.editSequenceByPrototype[prototype.id]).toBe(firstSequence + 1);
    expect(resolved.syncStatus).toBe("local");
  });

  it("only selects and focuses a new placement when the original selection is still current", () => {
    const initial = createInitialWorkspaceState({ ...snapshot(), boardRevision: 3 });
    const placed = createBlankPrototype("new-card", "New", { x: 400, y: 0 });
    const action = {
      type: "workspaceReconciled" as const,
      snapshot: { ...snapshot(), boardRevision: 4, prototypes: [...initial.prototypes, placed] },
      basePrototypes: initial.prototypes,
      newPlacement: { prototypeId: placed.id, focus: true, selectionAtStart: initial.selection },
    };
    expect(workspaceReducer(initial, action)).toMatchObject({
      selection: { prototypeId: placed.id, nodeIds: [] }, focusedPrototypeId: placed.id, promptScope: "prototype",
    });
    const dropped = workspaceReducer(initial, { ...action, newPlacement: { ...action.newPlacement, focus: false } });
    expect(dropped.selection.prototypeId).toBe(placed.id);
    expect(dropped.focusedPrototypeId).toBe(initial.focusedPrototypeId);

    const cleared = workspaceReducer(initial, { type: "selectPrototype" });
    const reselected = workspaceReducer(cleared, { type: "selectPrototype", prototypeId: initial.selection.prototypeId });
    for (const current of [cleared, reselected]) {
      const refreshed = workspaceReducer(current, action);
      expect(refreshed.prototypes.map((item) => item.id)).toContain(placed.id);
      expect(refreshed.selection).toEqual(current.selection);
      expect(refreshed.promptScope).toBe(current.promptScope);
      expect(refreshed.focusedPrototypeId).toBe(current.focusedPrototypeId);
    }
    expect(workspaceReducer(initial, { ...action, snapshot: { ...action.snapshot, boardRevision: 2 } })).toBe(initial);
  });

  it("reconciles Agent-applied placement and durable board metadata", () => {
    const durable = durableSnapshot();
    durable.boardId = "board-1";
    durable.boardRevision = 3;
    durable.contextRevisionId = "context-3";
    durable.prototypes[0]!.boardElementId = "element-1";
    const initial = createInitialWorkspaceState(durable);
    const locallyMoved = workspaceReducer(initial, {
      type: "movePrototype",
      prototypeId: durable.prototypes[0]!.id,
      x: 100,
      y: 120,
    });
    const reconciledSnapshot = structuredClone(durable);
    reconciledSnapshot.boardRevision = 4;
    reconciledSnapshot.contextRevisionId = "context-4";
    reconciledSnapshot.prototypes[0]!.x = 32;
    reconciledSnapshot.prototypes[0]!.y = 24;

    const reconciled = workspaceReducer(locallyMoved, {
      type: "workspaceReconciled",
      snapshot: reconciledSnapshot,
    });

    expect(reconciled).toMatchObject({
      boardId: "board-1",
      boardRevision: 4,
      contextRevisionId: "context-4",
      syncStatus: "saved",
      pendingSavePrototypeIds: [],
    });
    expect(reconciled.prototypes[0]).toMatchObject({
      boardElementId: "element-1",
      x: 32,
      y: 24,
    });
  });

  it.each([false, true])("keeps a second generation when an earlier workspace refresh resolves (completed=%s)", (completedBeforeRefresh) => {
    const snapshot = durableSnapshot();
    const initial = createInitialWorkspaceState(snapshot);
    const generated = { ...createMobilePrototype("second", "Second generation", { x: 900, y: 0 }), artifactRevisionId: "second-revision", id: "second-element", boardElementId: "second-element" };
    const resolved = {
      type: "generationResolved" as const, placeholderId: "pending-second", prototype: generated,
      prompt: { id: "second-prompt", role: "user" as const, text: "Create another App", createdAt: "now" },
      response: { id: "second-response", role: "assistant" as const, text: "Created second App", createdAt: "now" },
    };
    let state = workspaceReducer(initial, { type: "generationStarted", placeholderId: "pending-second", anchor: { x: 900, y: 0 }, label: "Second generation" });
    if (completedBeforeRefresh) state = workspaceReducer(state, resolved);
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot, basePrototypes: initial.prototypes });
    if (!completedBeforeRefresh) {
      expect(state.prototypes.map((prototype) => prototype.id)).toEqual(["mobile-1", "pending-second"]);
      expect(state.busyGenerationIds).toEqual(["pending-second"]);
      state = workspaceReducer(state, resolved);
    }
    expect(state.prototypes.map((prototype) => prototype.id)).toEqual(["mobile-1", "second-element"]);
    expect(state.prototypes[1]).toMatchObject({ title: generated.title, pages: generated.pages });
    expect(state.busyGenerationIds).toEqual([]);
    expect(state.selection.prototypeId).toBe("second-element");
  });

  it("keeps concurrent edits and their save state when a workspace refresh resolves", () => {
    const snapshot = durableSnapshot();
    const initial = createInitialWorkspaceState(snapshot);
    const edited = workspaceReducer(initial, { type: "movePrototype", prototypeId: "mobile-1", x: 500, y: 600 });
    const sequence = edited.editSequenceByPrototype["mobile-1"]!;
    const saving = workspaceReducer(edited, { type: "saveDraftStarted", target: mutationTargetFor(edited, "mobile-1"), prototypeId: "mobile-1", editSequence: sequence });
    const state = { ...saving, saveErrorPrototypeIds: ["mobile-1"], hasLocalOnlyChanges: true };
    const reconciled = workspaceReducer(state, { type: "workspaceReconciled", snapshot, basePrototypes: initial.prototypes });
    expect(reconciled.prototypes[0]).toEqual(state.prototypes[0]);
    expect(reconciled.pendingSavePrototypeIds).toEqual(state.pendingSavePrototypeIds);
    expect(reconciled.editSequenceByPrototype).toEqual(state.editSequenceByPrototype);
    expect(reconciled.saveInFlight).toEqual(state.saveInFlight);
    expect(reconciled.saveErrorPrototypeIds).toEqual(state.saveErrorPrototypeIds);
    expect(reconciled.hasLocalOnlyChanges).toBe(true);
  });

  it("keeps unsaved content that already existed when a workspace refresh began", () => {
    const snapshot = durableSnapshot();
    const initial = createInitialWorkspaceState(snapshot);
    const edited = workspaceReducer(initial, { type: "movePrototype", prototypeId: "mobile-1", x: 500, y: 600 });
    const reconciled = workspaceReducer(edited, { type: "workspaceReconciled", snapshot, basePrototypes: edited.prototypes });
    expect(reconciled.prototypes[0]).toEqual(edited.prototypes[0]);
    expect(reconciled.pendingSavePrototypeIds).toEqual(["mobile-1"]);
  });

  it.each([undefined, "development:local"])("retains an existing local artifact without a durable save queue (%s)", (artifactRevisionId) => {
    const snapshot = durableSnapshot();
    const local = { ...createBlankPrototype("local", "Local content", { x: 4000, y: 0 }, { width: 720, height: 480 }), ...(artifactRevisionId === undefined ? {} : { artifactRevisionId }) };
    const initial = createInitialWorkspaceState({ ...snapshot, prototypes: [...snapshot.prototypes, local] });
    const reconciled = workspaceReducer(initial, { type: "workspaceReconciled", snapshot, basePrototypes: initial.prototypes });
    expect(initial.pendingSavePrototypeIds).toEqual([]);
    expect(reconciled.prototypes.find((prototype) => prototype.id === "local")).toEqual(initial.prototypes.find((prototype) => prototype.id === "local"));
    expect(reconciled.syncStatus).toBe("local");
  });

  it("accepts authoritative content after page navigation while keeping a valid active page", () => {
    const snapshot = durableSnapshot();
    const initial = createInitialWorkspaceState(snapshot);
    const prototype = initial.prototypes[0]!;
    if (prototype.kind !== "mobile") throw new Error("Expected mobile fixture");
    const activePageId = prototype.pages[1]!.id;
    const navigated = workspaceReducer(initial, { type: "setActivePage", prototypeId: prototype.id, pageId: activePageId });
    const revised = { ...prototype, artifactRevisionId: "restored-revision", version: 2, title: "Restored content" };
    const reconciled = workspaceReducer(navigated, { type: "workspaceReconciled", basePrototypes: initial.prototypes, snapshot: { ...snapshot, prototypes: [revised] } });
    expect(reconciled.prototypes[0]).toMatchObject({ artifactRevisionId: revised.artifactRevisionId, title: revised.title, activePageId });
    expect(reconciled.pendingSavePrototypeIds).toEqual([]);
  });

  it("retains the local deletion marker when a stale refresh still contains the deleted object", () => {
    const snapshot = durableSnapshot();
    const initial = createInitialWorkspaceState(snapshot);
    const deleted = workspaceReducer(initial, { type: "deleteSelection" });
    const reconciled = workspaceReducer(deleted, { type: "workspaceReconciled", snapshot, basePrototypes: initial.prototypes });
    expect(reconciled.prototypes).toEqual([]);
    expect(reconciled.hasLocalOnlyChanges).toBe(true);
    expect(reconciled.syncStatus).toBe("local");
  });

  it("does not retarget a removed placement or undo a newer selection on refresh", () => {
    const before = durableSnapshot();
    const removed = before.prototypes[0]!;
    const remaining = { ...createBlankPrototype("other", "Other", { x: 900, y: 0 }), artifactRevisionId: "revision-2" };
    before.prototypes.push(remaining);
    const initial = createInitialWorkspaceState(before);
    expect(initial.selection.prototypeId).toBe(removed.id);
    const focused = workspaceReducer(initial, { type: "focusPrototype", prototypeId: removed.id });
    const editing = workspaceReducer(focused, { type: "setPromptScope", scope: "prototype" });
    const refresh = {
      type: "workspaceReconciled" as const,
      basePrototypes: initial.prototypes,
      snapshot: { ...before, prototypes: [remaining] },
    };

    const updated = workspaceReducer(editing, refresh);
    expect(updated.prototypes.map((item) => item.id)).toEqual([remaining.id]);
    expect(updated.selection).toEqual({ nodeIds: [] });
    expect(updated.focusedPrototypeId).toBeUndefined();
    expect(scopedPromptTargetError(updated)).toContain("Select an artifact to edit");

    const cleared = workspaceReducer(editing, { type: "selectPrototype" });
    expect(workspaceReducer(cleared, refresh).selection).toBe(cleared.selection);
    const switched = workspaceReducer(editing, { type: "focusPrototype", prototypeId: remaining.id });
    const afterSwitch = workspaceReducer(switched, refresh);
    expect(afterSwitch.selection).toBe(switched.selection);
    expect(afterSwitch.focusedPrototypeId).toBe(remaining.id);
  });

  it("accepts authoritative deletions without restoring concurrent local deletions", () => {
    const snapshot = durableSnapshot();
    const remote = { ...createMobilePrototype("remote-deleted", "Remote deletion", { x: 900, y: 0 }), artifactRevisionId: "remote-revision" };
    snapshot.prototypes.push(remote);
    const initial = createInitialWorkspaceState(snapshot);
    const deleted = workspaceReducer(initial, { type: "revertSelected", target: mutationTargetFor(initial) });
    const reconciled = workspaceReducer(deleted, {
      type: "workspaceReconciled", basePrototypes: initial.prototypes,
      snapshot: { ...snapshot, prototypes: [snapshot.prototypes[0]!] },
    });
    expect(reconciled.prototypes).toEqual([]);
    expect(reconciled.selection).toEqual({ nodeIds: [] });
  });

  it.each([
    { projectId: "another-project" },
    { boardId: "another-board" },
    { boardRevision: 2 },
  ])("ignores a workspace response outside the current board version: %j", (changes) => {
    const snapshot = { ...durableSnapshot(), boardId: "board-1", boardRevision: 3 };
    const initial = createInitialWorkspaceState(snapshot);
    expect(workspaceReducer(initial, {
      type: "workspaceReconciled", basePrototypes: initial.prototypes,
      snapshot: { ...snapshot, ...changes, prototypes: [] },
    })).toBe(initial);
  });

  it("ignores a completed generation after its workspace was replaced", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const started = workspaceReducer(initial, { type: "generationStarted", placeholderId: "pending", anchor: { x: 900, y: 0 }, label: "Generating" });
    const fresh = workspaceReducer(started, { type: "newSession" });
    expect(workspaceReducer(fresh, {
      type: "generationResolved", placeholderId: "pending", prototype: createMobilePrototype("late", "Late result", { x: 900, y: 0 }),
      prompt: { id: "late-prompt", role: "user", text: "Old request", createdAt: "now" },
      response: { id: "late-response", role: "assistant", text: "Created", createdAt: "now" },
    })).toBe(fresh);
  });

  it("applies an artifact revision without importing or rearranging unrelated board surfaces", () => {
    const snapshot = durableSnapshot();
    snapshot.boardId = "board-1";
    snapshot.boardRevision = 3;
    snapshot.contextRevisionId = "context-3";
    snapshot.projectName = "Independent QA session";
    const qa = snapshot.prototypes[0]!;
    qa.boardElementId = "qa-element";
    qa.id = "qa-element";
    qa.x = 87;
    qa.y = 42;
    qa.generationSources = [{ title: "GitHub", url: "https://github.com/github/copilot-sdk" }];
    if (qa.kind !== "mobile") throw new Error("Expected UI fixture");
    const selectedNodeId = qa.pages[0]!.nodes[1]!.id;
    const initial = createInitialWorkspaceState(snapshot);
    const selected = { ...initial, selection: { prototypeId: qa.id, nodeIds: [selectedNodeId] }, focusedPrototypeId: qa.id, viewport: { x: 25, y: 30, zoom: 0.8 } };
    const older = { ...createMobilePrototype("older", "Older board surface", { x: 0, y: 0 }), id: "older-element", boardElementId: "older-element", artifactRevisionId: "older-revision" };
    const revised = structuredClone({ ...qa, artifactRevisionId: "revision-4", version: 4, title: "Edited QA artifact", x: 0, y: 0, sourceFiles: [{ path: "qa-notes.txt", content: "updated source" }] });
    revised.pages[0]!.nodes[1]!.text = "Applied node text";
    delete revised.generationSources;
    const reconciled = workspaceReducer(selected, {
      type: "artifactRevisionsReconciled",
      snapshot: { ...snapshot, projectName: older.title, boardRevision: 4, contextRevisionId: "context-4", prototypes: [older, revised] },
      basePrototypes: [qa],
      response: { id: "applied", role: "assistant", text: "Applied the reviewed Candidate to the Canvas.", createdAt: "now" },
    });

    expect(reconciled.prototypes).toHaveLength(1);
    expect(reconciled.prototypes[0]).toMatchObject({ id: qa.id, boardElementId: "qa-element", artifactRevisionId: "revision-4", version: 4, title: "Edited QA artifact", x: 87, y: 42, pages: revised.pages, sourceFiles: revised.sourceFiles, generationSources: qa.generationSources });
    expect(reconciled).toMatchObject({ projectName: "Independent QA session", intent: selected.intent, boardRevision: 4, contextRevisionId: "context-4", selection: selected.selection, focusedPrototypeId: qa.id, viewport: selected.viewport, syncStatus: "saved" });
    expect(reconciled.frames).toEqual(selected.frames);
    expect(reconciled.conversations.at(-1)?.id).toBe("applied");
  });

  it("ignores artifact Apply responses for another session, board, or an older board sequence", () => {
    const snapshot = durableSnapshot();
    snapshot.boardId = "board-1";
    snapshot.boardRevision = 4;
    snapshot.prototypes[0]!.boardElementId = "element-1";
    snapshot.prototypes[0]!.id = "element-1";
    const initial = createInitialWorkspaceState(snapshot);
    const action = { type: "artifactRevisionsReconciled" as const, snapshot, basePrototypes: snapshot.prototypes, response: { id: "applied", role: "assistant" as const, text: "Applied", createdAt: "now" } };
    for (const state of [
      { ...initial, projectId: "another-project" },
      { ...initial, boardId: "another-board" },
      { ...initial, boardRevision: 5 },
      createInitialWorkspaceState(),
      { ...initial, prototypes: [{ ...snapshot.prototypes[0]!, id: "another-artifact", boardElementId: "another-element" }] },
    ]) expect(workspaceReducer(state, action)).toBe(state);
  });

  it("keeps newer local edits and prevents a stale pending save from replacing applied revision state", () => {
    const snapshot = durableSnapshot();
    snapshot.boardId = "board-1";
    snapshot.boardRevision = 3;
    const qa = snapshot.prototypes[0]!;
    qa.boardElementId = "qa-element";
    qa.id = "qa-element";
    const initial = createInitialWorkspaceState(snapshot);
    const edited = workspaceReducer(initial, { type: "renamePrototype", value: "New local edit" });
    const sequence = edited.editSequenceByPrototype[qa.id]!;
    const saving = workspaceReducer(edited, { type: "saveDraftStarted", target: mutationTargetFor(edited, qa.id), prototypeId: qa.id, editSequence: sequence });
    const reconciled = workspaceReducer(saving, {
      type: "artifactRevisionsReconciled",
      snapshot: { ...snapshot, boardRevision: 4, prototypes: [{ ...qa, artifactRevisionId: "revision-4", title: "Applied candidate" }] },
      basePrototypes: [qa],
      response: { id: "applied", role: "assistant", text: "Applied the reviewed Candidate to the Canvas.", createdAt: "now" },
    });
    expect(reconciled.prototypes[0]).toMatchObject({ title: "New local edit", artifactRevisionId: qa.artifactRevisionId });
    expect(reconciled.pendingSavePrototypeIds).toEqual([qa.id]);
    expect(reconciled.saveErrorPrototypeIds).toEqual([qa.id]);
    expect(reconciled.saveInFlight).toBeUndefined();
    expect(reconciled.syncStatus).toBe("error");
    expect(reconciled.conversations.at(-1)?.text).toContain("local edits were kept");
    expect(workspaceReducer(reconciled, { type: "saveDraftResolved", target: mutationTargetFor(reconciled, qa.id), prototypeId: qa.id, editSequence: sequence, prototype: { ...qa, artifactRevisionId: "stale-save" } })).toBe(reconciled);
  });

  it("retains unrelated pending edits and the active page while applying only targeted revisions", () => {
    const snapshot = durableSnapshot();
    snapshot.boardId = "board-1";
    snapshot.boardRevision = 3;
    const qa = snapshot.prototypes[0]!;
    qa.boardElementId = "qa-element";
    qa.id = "qa-element";
    if (qa.kind !== "mobile") throw new Error("Expected UI fixture");
    qa.activePageId = qa.pages.at(-1)!.id;
    const other = { ...createMobilePrototype("other", "Other session surface", { x: 2000, y: 0 }), artifactRevisionId: "other-r1", id: "other-element", boardElementId: "other-element" };
    snapshot.prototypes.push(other);
    const initial = createInitialWorkspaceState(snapshot);
    const edited = workspaceReducer(initial, { type: "movePrototype", prototypeId: other.id, x: 2400, y: 100 });
    const reconciled = workspaceReducer(edited, {
      type: "artifactRevisionsReconciled",
      snapshot: { ...snapshot, boardRevision: 4, prototypes: [{ ...qa, activePageId: qa.pages[0]!.id, artifactRevisionId: "qa-r4" }, other] },
      basePrototypes: [qa],
      response: { id: "applied", role: "assistant", text: "Applied", createdAt: "now" },
    });
    expect(reconciled.prototypes[0]).toMatchObject({ artifactRevisionId: "qa-r4", activePageId: qa.activePageId });
    expect(reconciled.prototypes[1]).toEqual(edited.prototypes[1]);
    expect(reconciled.pendingSavePrototypeIds).toEqual([other.id]);
    expect(reconciled.editSequenceByPrototype).toEqual(edited.editSequenceByPrototype);
    expect(reconciled.syncStatus).toBe("local");
  });

  it("acknowledges an unrelated delayed save without rolling back board metadata after scoped Apply", () => {
    const snapshot = durableSnapshot();
    snapshot.boardId = "board-1";
    snapshot.boardRevision = 4;
    snapshot.contextRevisionId = "context-4";
    const qa = snapshot.prototypes[0]!;
    qa.boardElementId = "qa-element";
    qa.id = "qa-element";
    const other = { ...createMobilePrototype("other", "Other surface", { x: 2000, y: 0 }), artifactRevisionId: "other-r1", id: "other-element", boardElementId: "other-element" };
    snapshot.prototypes.push(other);
    const initial = createInitialWorkspaceState(snapshot);
    const edited = workspaceReducer(initial, { type: "movePrototype", prototypeId: other.id, x: 2400, y: 100 });
    const sequence = edited.editSequenceByPrototype[other.id]!;
    const saving = workspaceReducer(edited, { type: "saveDraftStarted", target: mutationTargetFor(edited, other.id), prototypeId: other.id, editSequence: sequence });
    const reconciled = workspaceReducer(saving, {
      type: "artifactRevisionsReconciled",
      snapshot: { ...snapshot, boardRevision: 6, contextRevisionId: "context-6", prototypes: [{ ...qa, artifactRevisionId: "qa-r6" }, other] },
      basePrototypes: [qa],
      response: { id: "applied", role: "assistant", text: "Applied", createdAt: "now" },
    });
    for (const boardId of ["board-1", undefined]) {
      const acknowledged = workspaceReducer(reconciled, {
        type: "saveDraftResolved", target: mutationTargetFor(reconciled, other.id), prototypeId: other.id, editSequence: sequence,
        prototype: { ...other, artifactRevisionId: "other-r2", version: 2 },
        boardId, boardRevision: 5, contextRevisionId: "context-5",
      });
      expect(acknowledged).toMatchObject({ boardId: "board-1", boardRevision: 6, contextRevisionId: "context-6", pendingSavePrototypeIds: [], syncStatus: "saved" });
      expect(acknowledged.saveInFlight).toBeUndefined();
      expect(acknowledged.prototypes[0]?.artifactRevisionId).toBe("qa-r6");
      expect(acknowledged.prototypes[1]).toMatchObject({ x: 2400, y: 100, artifactRevisionId: "other-r2", version: 2 });
    }
    const newer = workspaceReducer(reconciled, {
      type: "saveDraftResolved", target: mutationTargetFor(reconciled, other.id), prototypeId: other.id, editSequence: sequence,
      prototype: { ...other, artifactRevisionId: "other-r3", version: 3 },
      boardId: "board-1", boardRevision: 7, contextRevisionId: "context-7",
    });
    expect(newer).toMatchObject({ boardRevision: 7, contextRevisionId: "context-7", pendingSavePrototypeIds: [], syncStatus: "saved" });
  });

  it("surfaces failed durable saves and retries only after another edit", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const prototype = initial.prototypes[0];
    if (prototype === undefined) throw new Error("Expected prototype fixture");
    const moved = workspaceReducer(initial, { type: "movePrototype", prototypeId: prototype.id, x: 100, y: 120 });
    const sequence = moved.editSequenceByPrototype[prototype.id]!;
    const saving = workspaceReducer(moved, { type: "saveDraftStarted", target: mutationTargetFor(moved, prototype.id), prototypeId: prototype.id, editSequence: sequence });
    const failed = workspaceReducer(saving, { type: "saveDraftFailed", target: mutationTargetFor(saving, prototype.id), prototypeId: prototype.id, editSequence: sequence });
    const retried = workspaceReducer(failed, { type: "movePrototype", prototypeId: prototype.id, x: 140, y: 160 });

    expect(failed.syncStatus).toBe("error");
    expect(failed.pendingSavePrototypeIds).toEqual([prototype.id]);
    expect(retried.syncStatus).toBe("local");
    expect(retried.pendingSavePrototypeIds).toEqual([prototype.id]);
    expect(retried.saveErrorPrototypeIds).toEqual([]);
  });

  it("keeps unsupported whole-prototype duplication explicitly local", () => {
    const initial = createInitialWorkspaceState(durableSnapshot());
    const duplicated = workspaceReducer(initial, { type: "duplicateSelection", idSuffix: "copy-1" });
    const copy = duplicated.prototypes[1];

    expect(copy?.artifactRevisionId).toBeUndefined();
    expect(duplicated.hasLocalOnlyChanges).toBe(true);
    expect(duplicated.syncStatus).toBe("local");
  });

  it("offsets recovered prototypes whose persisted placements overlap", () => {
    const first = createMobilePrototype("mobile-1", "First", { x: 0, y: 0 });
    const second = createMobilePrototype("mobile-2", "Second", { x: 0, y: 0 });
    const state = createInitialWorkspaceState({ ...snapshot(), prototypes: [first, second] });

    expect(state.prototypes[0]?.x).toBe(0);
    expect(state.prototypes[1]?.x).toBeGreaterThan(first.pages.length * 390);
    expect(state.prototypes[1]?.y).toBe(0);
  });

  it("preserves Frame-relative placements while normalizing only Canvas-root surfaces", () => {
    const first = createMobilePrototype("mobile-1", "First", { x: 40, y: 72 });
    const second = createMobilePrototype("mobile-2", "Second", { x: 40, y: 72 });
    first.frameId = "frame-1";
    second.frameId = "frame-1";
    const state = createInitialWorkspaceState({
      ...snapshot(),
      prototypes: [first, second],
      frames: [{ id: "frame-1", name: "Launch", x: 100, y: 80, width: 900, height: 1_900, locked: false, collapsed: false, bookmarked: false, childElementIds: [first.id, second.id] }],
    });

    expect(state.frames[0]?.name).toBe("Launch");
    expect(state.prototypes.map((prototype) => ({ x: prototype.x, y: prototype.y }))).toEqual([{ x: 40, y: 72 }, { x: 40, y: 72 }]);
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

  it("preserves untouched prototype identity during an object move", () => {
    const target = createMobilePrototype("mobile-1", "Target", { x: 0, y: 0 });
    const untouched = createMobilePrototype("mobile-2", "Untouched", { x: 500, y: 0 });
    const page = target.pages[0];
    const node = page?.nodes[0];
    if (page === undefined || node === undefined) throw new Error("Expected mobile fixture");
    const initial = createInitialWorkspaceState({ ...snapshot(), prototypes: [target, untouched] });

    const moved = workspaceReducer(initial, {
      type: "moveNode",
      prototypeId: target.id,
      pageId: page.id,
      nodeId: node.id,
      x: node.x + 40,
      y: node.y + 24,
    });

    expect(moved.prototypes[0]).not.toBe(initial.prototypes[0]);
    expect(moved.prototypes[1]).toBe(initial.prototypes[1]);
    expect(moved.past.at(-1)?.prototypes).toEqual(initial.prototypes);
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

  it("converts added UI shape nodes into valid containers, initializes presentation on color edits, and guards non-container roots", () => {
    const web = createWebPrototype("web-1", "Dashboard", { x: 0, y: 0 });
    const page = web.pages[0]!;
    page.rootNodeIds = ["leaf-root"];
    page.nodes = [
      { id: "leaf-root", kind: "text", label: "Heading", text: "Heading", x: 24, y: 24, width: 200, height: 40, fill: "transparent", color: "#111111" },
    ];
    let state = createInitialWorkspaceState({ ...snapshot(), prototypes: [web] });
    state = workspaceReducer(state, {
      type: "addNode",
      node: { id: "card-shape", kind: "shape", label: "Card", x: 40, y: 90, width: 320, height: 180, fill: "#eaf1ec", color: "#161c18", borderRadius: 16 },
    });

    const updatedWeb = state.prototypes[0]!;
    if (updatedWeb.kind !== "web") throw new Error("Expected web prototype");
    const addedShape = updatedWeb.pages[0]!.nodes.find((node) => node.id === "card-shape")!;
    expect(addedShape.kind).toBe("container");
    expect(addedShape.layout).toBe("free");
    expect(addedShape.parentId).toBeUndefined();
    expect(updatedWeb.pages[0]!.rootNodeIds).toContain("card-shape");
    expect(addedShape.presentation).toMatchObject({ background: "#eaf1ec", color: "#161c18", radius: 16 });

    state = workspaceReducer(state, {
      type: "updateSelectedNode",
      fields: { fill: "#dce8df", color: "#1f3a2e" },
    });
    const recoloredWeb = state.prototypes[0]!;
    if (recoloredWeb.kind !== "web") throw new Error("Expected web prototype");
    const recoloredShape = recoloredWeb.pages[0]!.nodes.find((node) => node.id === "card-shape")!;
    expect(recoloredShape.presentation).toMatchObject({ background: "#dce8df", color: "#1f3a2e", radius: 16 });

    const serialized = prototypeDocumentForContext(recoloredWeb);
    expect(() => validatePrototypeArtifactDocument(serialized)).not.toThrow();
    if (serialized.kind !== "ui") throw new Error("Expected UI document");
    const report = evaluateUiPrototype(serialized);
    expect(report.findings.some((finding) => finding.pageId === page.id && finding.code === "action-target")).toBe(false);
    expect(serialized.pages[page.id]?.nodes["card-shape"]?.type).toBe("container");
  });

  it("ignores mobile device frames on web prototypes and preserves tall page height on responsive mobile prototypes", () => {
    const web = createWebPrototype("web-1", "Web app", { x: 0, y: 0 });
    const webState = createInitialWorkspaceState({ ...snapshot(), prototypes: [web] });
    expect(workspaceReducer(webState, { type: "setDeviceFrame", prototypeId: web.id, deviceFrame: "iphone-16" })).toBe(webState);

    const responsiveDoc = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "resp-mobile", now: "2026-09-13T10:00:00.000Z" });
    const firstPageId = responsiveDoc.pageOrder[0]!;
    responsiveDoc.pages[firstPageId]!.height = 1320;
    const responsiveMobile = prototypeFromRevisionResponse({ revisionId: "r-1", revisionNumber: 1, status: "draft", document: responsiveDoc });
    const mobileState = createInitialWorkspaceState({ ...snapshot(), prototypes: [responsiveMobile] });
    const framed = workspaceReducer(mobileState, { type: "setDeviceFrame", prototypeId: responsiveMobile.id, deviceFrame: "iphone-16" });
    const updatedMobile = framed.prototypes[0]!;
    if (updatedMobile.kind !== "mobile") throw new Error("Expected mobile prototype");
    expect(updatedMobile.deviceFrame).toBe("iphone-16");
    expect(updatedMobile.pages[0]!.height).toBe(1320);
  });

  it("authors valid lifeline nodes and message connectors on sequence diagrams, expands bounds on drag, and preserves multiline labels", () => {
    const diagram = createDiagramPrototype("seq-1", "Checkout sequence", { x: 0, y: 0 });
    diagram.diagramType = "sequence";
    diagram.nodes = [];
    diagram.edges = [];

    let state = createInitialWorkspaceState({ ...snapshot(), prototypes: [diagram] });
    state = workspaceReducer(state, {
      type: "addNode",
      node: { id: "buyer", kind: "text", label: "Buyer", text: "Buyer", x: 80, y: 60, width: 140, height: 60, fill: "#fff", color: "#111" },
    });
    state = workspaceReducer(state, {
      type: "addNode",
      node: { id: "gateway", kind: "shape", label: "Gateway", text: "Gateway", x: 340, y: 60, width: 140, height: 60, fill: "#fff", color: "#111" },
    });
    state = workspaceReducer(state, { type: "selectNode", prototypeId: "seq-1", nodeId: "buyer", additive: false });
    state = workspaceReducer(state, { type: "selectNode", prototypeId: "seq-1", nodeId: "gateway", additive: true });
    state = workspaceReducer(state, { type: "connectSelection", edgeId: "msg-1" });

    const authored = state.prototypes[0]!;
    if (authored.kind !== "diagram") throw new Error("Expected diagram");
    expect(authored.nodes.map((node) => node.semanticType)).toEqual(["lifeline", "lifeline"]);
    expect(authored.nodes.every((node) => node.shape === "lifeline" && node.height >= 260)).toBe(true);
    expect(authored.edges).toMatchObject([{ id: "msg-1", sourceId: "buyer", targetId: "gateway", kind: "message", dashed: false }]);
    expect(() => validatePrototypeArtifactDocument(prototypeDocumentForContext(authored))).not.toThrow();

    // Selecting an edge keeps promptScope at prototype without false target errors
    const edgeSelected = workspaceReducer(state, { type: "selectNode", prototypeId: "seq-1", nodeId: "msg-1", additive: false });
    expect(edgeSelected.promptScope).toBe("prototype");
    expect(scopedPromptTargetError(edgeSelected)).toBeUndefined();

    // Updating diagram node preserves newlines and ignores whitespace-only labels
    const nodeSelected = workspaceReducer(edgeSelected, { type: "selectNode", prototypeId: "seq-1", nodeId: "buyer", additive: false });
    const multiline = workspaceReducer(nodeSelected, { type: "updateDiagramNode", nodeId: "buyer", label: "OrderService\n+submit()" });
    const ignoredEmpty = workspaceReducer(multiline, { type: "updateDiagramNode", nodeId: "buyer", label: "   " });
    expect(ignoredEmpty).toBe(multiline);
    expect(multiline.prototypes[0]?.kind === "diagram" && multiline.prototypes[0].nodes[0]?.label).toBe("OrderService\n+submit()");

    // Moving node past right/bottom edges expands diagram width and height
    const moved = workspaceReducer(multiline, { type: "moveNode", prototypeId: "seq-1", nodeId: "gateway", x: 1200, y: 780 });
    const expanded = moved.prototypes[0]!;
    if (expanded.kind !== "diagram") throw new Error("Expected diagram");
    expect(expanded.width).toBeGreaterThanOrEqual(1200 + 140 + 48);
    expect(expanded.height).toBeGreaterThanOrEqual(780 + 260 + 48);
  });

  it("updates diagram connector kind and label and blocks scoped prompts on Blank surfaces", () => {
    const diagram = createDiagramPrototype("arch-1", "Architecture", { x: 0, y: 0 });
    const firstEdge = diagram.edges[0]!;
    let state = createInitialWorkspaceState({ ...snapshot(), prototypes: [diagram] });
    state = workspaceReducer(state, { type: "selectNode", prototypeId: diagram.id, nodeId: firstEdge.id, additive: false });
    state = workspaceReducer(state, { type: "updateDiagramEdge", edgeId: firstEdge.id, kind: "dependency", label: "async HTTP" });
    const updatedDiagram = state.prototypes[0]!;
    if (updatedDiagram.kind !== "diagram") throw new Error("Expected diagram");
    expect(updatedDiagram.edges[0]).toMatchObject({ id: firstEdge.id, kind: "dependency", dashed: true, label: "async HTTP" });

    const blank = createBlankPrototype("blank-1", "Notes", { x: 0, y: 0 });
    let blankState = createInitialWorkspaceState({ ...snapshot(), prototypes: [blank] });
    blankState = workspaceReducer(blankState, {
      type: "addNode",
      node: { id: "note-1", kind: "text", label: "Note", text: "Note", x: 20, y: 20, width: 160, height: 40, fill: "transparent", color: "#111" },
    });
    expect(blankState.promptScope).toBe("canvas");
    expect(scopedPromptTargetError({ ...blankState, promptScope: "prototype" })).toContain("Canvas scope");
    expect(scopedPromptTargetError({ ...blankState, promptScope: "page" })).toContain("Select an existing page");
    expect(scopedPromptTargetError({ ...blankState, promptScope: "selection" })).toContain("Select existing objects");

    expect(generationOutputSelection("diagram", "web")).toEqual({ kind: "diagram" });
    expect(generationOutputSelection("diagram", "sequence")).toEqual({ kind: "sequence" });
  });
});
