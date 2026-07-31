import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";
import { CanvasAssistant } from "./WorkspaceShell";
import type { CandidatePreviewResult, CandidateSet, DurableTaskAttempt, LifecycleEvent } from "./lifecycle-api";
import { initialOperatorState } from "./operator-state";
import { createInitialWorkspaceState, workspaceReducer, type WorkspaceState } from "./workspace-state";

const NOW = "2026-07-31T08:00:00.000Z";

function agentUiFixture(): {
  state: WorkspaceState;
  taskAttempt: DurableTaskAttempt;
  candidate: CandidateSet;
  preview: CandidatePreviewResult;
  event: LifecycleEvent;
} {
  const state = createInitialWorkspaceState();
  const candidate: CandidateSet = {
    id: "candidate-1",
    taskId: "task-1",
    baseSnapshotId: "snapshot-3",
    baseBoardSequence: 3,
    visibility: "private",
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: ["candidate-revision-1"],
  };
  const taskAttempt: DurableTaskAttempt = {
    task: {
      task: {
        id: "task-1",
        projectId: "project-1",
        boardId: "board-1",
        actorId: "agent-1",
        capability: "layout",
        structuredIntent: { goal: "Move the selected Prototype" },
        selectionProjection: {
          selectedElementIds: ["element-1"],
          pinnedContextRevisionId: "context-3",
          allowedOperationTypes: ["transformElements"],
        },
        contextRevisionId: "context-3",
        baseBoardRevision: 3,
        visibility: "private",
        status: "ready",
        createdAt: NOW,
      },
      version: 3,
      currentAttemptNumber: 1,
      queuedAt: NOW,
      updatedAt: NOW,
    },
    attempt: {
      attempt: {
        id: "attempt-1",
        taskId: "task-1",
        attemptNumber: 1,
        providerId: "provider-1",
        modelOrAgentId: "model-1",
        capabilityContractVersion: "v1",
        status: "succeeded",
        inputProjectionHash: "projection-1",
        outputManifestHash: "output-1",
        startedAt: NOW,
        finishedAt: NOW,
      },
      leaseVersion: 1,
      queuedAt: NOW,
    },
  };
  const preview: CandidatePreviewResult = {
    candidateSet: candidate,
    revisions: [{
      id: "candidate-revision-1",
      candidateSetId: candidate.id,
      revisionNumber: 1,
      proposedOperations: [{
        operationId: "operation-1",
        schemaVersion: 1,
        type: "transformElements",
        targetElementIds: ["element-1"],
      }],
      proposedArtifactRevisions: [],
      preconditions: [],
      previewRefs: ["semantic-node-1"],
    }],
    preview: {
      candidateSetId: candidate.id,
      baseBoardSequence: 3,
      currentBoardSequence: 3,
      verdict: "clean",
      drifts: [],
    },
    artifactDiffs: [{
      artifactId: "artifact-1",
      baseRevisionId: "artifact-revision-1",
      proposedRevisionId: "artifact-revision-2",
      changedPageIds: ["page-1"],
      changes: [{
        objectId: "semantic-node-1",
        pageId: "page-1",
        objectType: "node",
        change: "modified",
        changedFields: ["x", "y"],
      }],
    }],
  };
  const event: LifecycleEvent = {
    eventId: "event-1",
    sequence: 1,
    eventType: "agent.attempt.completed.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "agent-1",
    correlationId: "task-1",
    causationId: "attempt-1",
    payload: {},
    createdAt: NOW,
  };
  return { state, taskAttempt, candidate, preview, event };
}

describe("A25 product client", () => {
  it("renders session history beside the search-style prompt", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("History");
    expect(markup).toContain("What do you want to make?");
    expect(markup).toContain('aria-label="Creation prompt"');
    expect(markup).toContain("Enter");
    expect(markup).toContain("Examples");
    expect(markup).toContain("Payment architecture");
    expect(markup).toContain("Open Workflow Builder");
    expect(markup).not.toContain("Creative intelligence online");
    expect(markup).not.toContain("Start with a signal");
  });

  it("renders the deterministic renderer workspace from the query switch", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { search: "?rendererSpike=1" } },
    });

    try {
      const markup = renderToStaticMarkup(<App />);
      expect(markup).toContain("Opening Canvas");
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });

  it("keeps Canvas Chat visible with Codex-style generation progress", () => {
    const state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating Diagram" });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Canvas Chat");
    expect(markup).toContain("Working");
    expect(markup).toContain("0 of 4 steps");
    expect(markup).toContain("Understanding the request");
    expect(markup).toContain("Ask Canvas to create or change something");
    expect(markup).not.toContain("Build with Canvas");
  });

  it("renders Agent progress and the reviewable Candidate write set", () => {
    const fixture = agentUiFixture();
    const operator = {
      ...initialOperatorState,
      boardId: "board-1",
      taskId: "task-1",
      selected: fixture.taskAttempt,
      events: [fixture.event],
      candidateSets: [fixture.candidate],
      candidateActions: { [fixture.candidate.id]: { preview: fixture.preview } },
    };
    const markup = renderToStaticMarkup(<CanvasAssistant state={fixture.state} operator={operator} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Agent task");
    expect(markup).toContain("ready · attempt 1");
    expect(markup).toContain("attempt.completed");
    expect(markup).toContain("transformElements · 1 target");
    expect(markup).toContain("1 semantic target · semantic-node-1");
    expect(markup).toContain("1 artifact change · artifact-revision-1 → artifact-revision-2");
    expect(markup).toContain("node · page-1 / semantic-node-1");
    expect(markup).toContain("x, y");
    expect(markup).toContain(">Preview<");
    expect(markup).toContain(">Apply<");

    const conflicted = renderToStaticMarkup(<CanvasAssistant state={fixture.state} operator={{
      ...operator,
      candidateActions: {
        [fixture.candidate.id]: {
          preview: fixture.preview,
          conflict: { conflicts: [{ kind: "base_sequence_drift", operationId: "operation-1", detail: {} }] },
        },
      },
    }} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
    expect(conflicted).toContain(">conflict<");
    expect(conflicted).toContain("Apply blocked by 1 conflict.");
    expect(conflicted).toContain('<button type="button" disabled="">Apply</button>');
  });
});
