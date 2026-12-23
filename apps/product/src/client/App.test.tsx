import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App, IntentEntry, artifactRevisionCandidateTargets, prototypeEditSelection, recommendedPreset, rendererAcceptanceSnapshot, rendererAcceptanceWorkspaceAccess, shouldWarnBeforeWorkspaceUnload } from "./App";
import { AccessRequestScreen, WorkspaceAccessGate, workspaceEntryAccessEqual } from "./WorkspaceAccessGate";
import type { AuthUser } from "./auth-client";
import type { WorkspaceAccess } from "./workspace-access";
import { ArtifactHistoryDrawer, CanvasAssistant, CanvasChatbox, CanvasCommentsDrawer, CanvasToolDock, PreviewModal, ProjectMembersDrawer, WorkspaceRoleBadge, WorkspaceShell } from "./WorkspaceShell";
import type { AgentArtifactResult, AgentOrchestrationRun, CandidatePreviewResult, CandidateSet, DurableTaskAttempt, LifecycleEvent } from "./lifecycle-api";
import { createDiagramPrototype, createMobilePrototype, createPlaceholder, createRendererSpikeSnapshot, createWebPrototype, isNativePrototype } from "./model";
import { generationOutputSelection } from "./generation-output";
import { prepareGenerationSubmission, readGenerationSubmissionRequest } from "./generation-submission-recovery";
import type { SubmissionRecoveryRecord, SubmissionRecoveryStore } from "./submission-recovery-store";
import { initialOperatorState } from "./operator-state";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { ShareLinksDrawer, SharedLinkPage } from "./share-links";
import { scopedPromptTargetError, createInitialWorkspaceState, workspaceReducer, type WorkspaceState } from "./workspace-state";
import { NativeArtifactCard } from "./NativeArtifactPreview";
import { builtinFontsForVersion, createPosterPage, elementBaseV4, initialPosterScene } from "@societas/poster-core";
import { createEmptySpaceDocument } from "@societas/scene-core";
import { buildPromptContextProjection } from "@societas/project-context";
import { createUiReferencePrototype } from "@societas/prototype-artifacts";

const NOW = "2026-07-31T08:00:00.000Z";

describe("authenticated workspace scope", () => {
  const user: AuthUser = { actorId: "google:a", email: "a@example.com", displayName: "User A", authMethod: "google" };
  const access: WorkspaceAccess = { projectId: "personal-a", actor: user, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };

  it("retains the current workspace only while both actor and project match", () => {
    const first = App({ authUser: user, initialWorkspaceAccess: access });
    expect(App({ authUser: { ...user, displayName: "Renamed A" }, initialWorkspaceAccess: { ...access } }).key).toBe(first.key);
    expect(App({ authUser: user, initialWorkspaceAccess: { ...access, projectId: "shared-project" } }).key).not.toBe(first.key);
    const other = { ...user, actorId: "google:b" };
    expect(App({ authUser: other, initialWorkspaceAccess: { ...access, actor: other } }).key).not.toBe(first.key);
    expect(App({}).key).not.toBe(first.key);
    const gate = WorkspaceAccessGate({ user, onSignOut: async () => undefined, children: () => null });
    expect(WorkspaceAccessGate({ user: other, onSignOut: async () => undefined, children: () => null }).key).not.toBe(gate.key);
  });

  it("does not mount account content with missing or another actor's membership", () => {
    const staleSnapshot = { projectId: "personal-a", projectName: "Private A work", intent: "Private prompt", prototypes: [], conversations: [] };
    for (const initialWorkspaceAccess of [undefined, { ...access, actor: { ...user, actorId: "google:b" } }]) {
      const markup = renderToStaticMarkup(<App authUser={user} initialWorkspaceAccess={initialWorkspaceAccess} initialSnapshot={staleSnapshot} />);
      expect(markup).toContain("Checking workspace access");
      expect(markup).not.toContain("Private A work");
      expect(markup).not.toContain("Private prompt");
    }
    const scoped = App({ authUser: user, initialWorkspaceAccess: access, initialSnapshot: { ...staleSnapshot, projectId: "personal-b" } });
    expect(scoped.props.initialSnapshot).toBeUndefined();
  });

  it("compares WorkspaceEntryAccess payloads structurally so identical polls keep object identity", () => {
    const first = {
      projectId: "personal-a",
      membership: { ...access, actor: { ...access.actor }, capabilities: { ...access.capabilities } },
      accessRequests: [{
        projectId: "personal-a",
        requestId: "req-1",
        requesterActorId: user.actorId,
        email: user.email,
        displayName: user.displayName,
        requestedRole: "editor" as const,
        status: "pending" as const,
        createdAt: NOW,
      }],
    };
    const identical = structuredClone(first);
    expect(workspaceEntryAccessEqual(first, identical)).toBe(true);
    expect(workspaceEntryAccessEqual(first, { ...identical, membership: { ...identical.membership, role: "viewer", capabilities: { read: true, edit: false, comment: false, manageMembers: false } } })).toBe(false);
    expect(workspaceEntryAccessEqual(first, { ...identical, accessRequests: [] })).toBe(false);
  });
});

it("shows a failed edit request even when no task could be selected", () => {
  const markup = renderToStaticMarkup(<CanvasAssistant state={createInitialWorkspaceState()} operator={{ ...initialOperatorState, rejection: { code: "model_connection_required", message: "Connect an account model before editing this artifact." } }} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("Connect an account model before editing this artifact.");
});

it("offers resume for saved interrupted generations and explains waiting and ownership", () => {
  const placeholder = createPlaceholder("saved", { x: 0, y: 0 }, "Coffee website");
  placeholder.status = "interrupted";
  placeholder.generationId = "run-saved";
  placeholder.generationLabel = "Your saved progress is available.";
  placeholder.generationSteps = [{ id: "build", label: "Build pages", status: "active" }];
  placeholder.generationRecovery = { intent: "Create coffee pages", status: "interrupted", canResume: true, hasCheckpoint: false, createdAt: NOW };
  const state = createInitialWorkspaceState({ projectId: "project-1", projectName: "Coffee", intent: "Create coffee pages", prototypes: [placeholder], conversations: [{ id: "run-saved:prompt", role: "user", text: "Create coffee pages", createdAt: NOW }] });
  const access: WorkspaceAccess = { projectId: "project-1", actor: { actorId: "owner-1", email: "owner@example.com", displayName: "Owner" }, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const render = () => renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} workspaceAccess={access} dispatch={() => undefined} onPrompt={() => undefined} onResumeGeneration={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
  expect(render()).toContain("Resume generation");
  expect(render()).toContain("Generation interrupted");
  expect(render()).toContain("No generation checkpoint is available; resuming will restart generation.");
  expect(render()).toContain("No page previews have been saved yet.");
  state.prototypes[0]!.generationRecovery!.hasCheckpoint = true;
  expect(render()).toContain("Generation progress is saved. Resuming will use that progress.");
  state.prototypes[0]!.generationRecovery!.hasNativeDraft = true;
  expect(render()).toContain("A native draft is saved. Resume will continue checking or repairing it.");
  expect(render()).not.toContain("resuming will restart generation");
  expect(render()).toContain("Create coffee pages");
  expect(render()).not.toContain("Waiting for the previous run");
  state.prototypes[0]!.generationRecovery = { ...placeholder.generationRecovery, status: "running", canResume: false };
  expect(render()).toContain("Waiting for the previous run to finish or become available to resume");
  expect(render()).not.toContain("Generation stopped");
  expect(render()).not.toContain("Resume generation");
  state.prototypes[0]!.generationRecovery = { ...placeholder.generationRecovery, status: "interrupted", canResume: false };
  expect(render()).toContain("The person who started this generation can resume it.");
  expect(render()).not.toContain("Resume generation");
  state.prototypes[0]!.generationRecovery = { ...placeholder.generationRecovery, status: "failed", canResume: true };
  access.capabilities.edit = false;
  expect(render()).toContain("Generation failed");
  expect(render()).toMatch(/disabled="">Resume generation/);
});

it("offers manual native takeover only for an owned stopped draft and labels its incomplete checks honestly", () => {
  const placeholder = createPlaceholder("saved", { x: 0, y: 0 }, "Saved poster");
  placeholder.status = "interrupted";
  placeholder.generationRecovery = { intent: "Create a poster", status: "failed", canResume: true, hasNativeDraft: true, createdAt: NOW };
  const state = createInitialWorkspaceState({ projectId: "project-1", projectName: "Poster", intent: "Create a poster", prototypes: [placeholder], conversations: [] });
  const access: WorkspaceAccess = { projectId: "project-1", actor: { actorId: "owner", email: "owner@example.com", displayName: "Owner" }, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } };
  const render = () => renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} workspaceAccess={access} dispatch={() => undefined} onPrompt={() => undefined} onResumeGeneration={() => undefined} onTakeOverGeneration={async () => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
  expect(render()).toContain("Open saved draft");
  expect(render()).toContain("Unfinished checks will remain visible");
  access.capabilities.edit = false;
  expect(render()).toMatch(/disabled="">Open saved draft/);
  access.capabilities.edit = true;
  state.prototypes[0]!.generationRecovery!.hasNativeDraft = false;
  expect(render()).not.toContain("Open saved draft");
  state.prototypes[0]!.generationRecovery!.hasNativeDraft = true;
  state.prototypes[0]!.generationRecovery!.canResume = false;
  state.prototypes[0]!.generationRecovery!.status = "running";
  expect(render()).not.toContain("Open saved draft");
  state.prototypes = [];
  state.conversations = [{ id: "manual", role: "assistant", text: "Saved draft", createdAt: NOW, generationProgress: {
    steps: [{ id: "review", label: "Visual review", status: "failed" }], sources: [], warnings: [{ code: "generation_native_manual_takeover", message: "Review this draft." }],
  } }];
  expect(render()).toContain("Saved for manual editing");
  expect(render()).not.toContain("Completed with warnings");
  expect(render()).toContain("0 of 1 step complete");
});

describe("prompt artifact routing", () => {
  it("does not send the derived HTML viewport as a semantic page to the queued edit worker", () => {
    const selected = createWebPrototype("native", "Native App", { x: 0, y: 0 });
    const selection = { prototypeId: selected.id, pageId: selected.activePageId, nodeIds: ["old-node"] };
    expect(prototypeEditSelection(selected, selection)).toEqual({ pageId: selected.activePageId, semanticObjectIds: ["old-node"] });
    selected.html = { entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><h1>Native App</h1>" }] };
    expect(prototypeEditSelection(selected, selection)).toEqual({ semanticObjectIds: [] });
    const state = createInitialWorkspaceState(); state.prototypes = [selected]; state.selection = selection;
    state.promptScope = "page";
    expect(scopedPromptTargetError(state)).toContain("whole App scope");
    state.promptScope = "prototype";
    expect(scopedPromptTargetError(state)).toBeUndefined();
  });
  it("uses scoped reconciliation only for the selected candidate's artifact-revision-only task", () => {
    const { candidate, taskAttempt } = agentUiFixture();
    const task = taskAttempt.task.task;
    expect(artifactRevisionCandidateTargets(candidate, task)).toBeUndefined();
    task.selectionProjection.allowedOperationTypes = ["replaceArtifactRevision"];
    expect(artifactRevisionCandidateTargets(candidate, task)).toEqual(["element-1"]);
    expect(artifactRevisionCandidateTargets({ ...candidate, taskId: "other-task" }, task)).toBeUndefined();
    expect(artifactRevisionCandidateTargets(candidate, undefined)).toBeUndefined();
    for (const operations of [[], ["replaceArtifactRevision", "transformElements"], ["transformElements"]]) {
      task.selectionProjection.allowedOperationTypes = operations;
      expect(artifactRevisionCandidateTargets(candidate, task)).toBeUndefined();
    }
  });

  it("rejects missing and stale edit targets without routing them to artifact creation", () => {
    const state = createInitialWorkspaceState();
    state.prototypes = [];
    state.selection = { nodeIds: [] };
    for (const scope of ["prototype", "page", "selection"] as const) {
      state.promptScope = scope;
      expect(scopedPromptTargetError(state)).toContain("Select an artifact");
    }
    state.promptScope = "canvas";
    expect(scopedPromptTargetError(state)).toBeUndefined();

    const prototype = createWebPrototype("editable", "Dashboard", { x: 0, y: 0 });
    state.prototypes = [prototype];
    state.selection = { prototypeId: prototype.id, nodeIds: [] };
    state.promptScope = "page";
    expect(scopedPromptTargetError(state)).toBeUndefined();
    state.selection.pageId = "removed-page";
    expect(scopedPromptTargetError(state)).toContain("Select an existing page");
    delete state.selection.pageId;
    state.promptScope = "selection";
    expect(scopedPromptTargetError(state)).toContain("Select existing objects");
    state.selection.nodeIds = ["removed-node"];
    expect(scopedPromptTargetError(state)).toContain("Select existing objects");
    state.selection.nodeIds = [prototype.pages[0]!.nodes[0]!.id];
    expect(scopedPromptTargetError(state)).toBeUndefined();
    prototype.status = "generating";
    expect(scopedPromptTargetError(state)).toContain("finish generating");
  });

  it("preserves requested diagrams when the prompt also requests web search", () => {
    expect(recommendedPreset("Use web search to research GitHub Actions, then create an architecture diagram")).toBe("custom");
    expect(recommendedPreset("Search for mobile app authentication and draw a sequence diagram")).toBe("custom");
    expect(recommendedPreset("请联网搜索官方文档并画架构图")).toBe("custom");
    expect(recommendedPreset("Create a mobile wellness app")).toBe("mobile");
    expect(recommendedPreset("Create a web dashboard")).toBe("web");
    expect(recommendedPreset("Create a web dashboard with 图片")).toBe("web");
    expect(recommendedPreset("Create a shopping app")).toBe("mobile");
    expect(recommendedPreset("Create a web app")).toBe("web");
    expect(recommendedPreset("设计三个页面，逐页完善文案和构图")).toBe("web");
    expect(recommendedPreset("绘制活动报名界面设计图")).toBe("web");
    expect(recommendedPreset("Design three UI screens with complete page content")).toBe("web");
    expect(recommendedPreset("请设计手机端课程页面")).toBe("mobile");
    expect(recommendedPreset("请画移动端登录时序图")).toBe("custom");
  });

  it("keeps responsive websites on the Web preset without mistaking form fields for mobile intent", () => {
    expect(recommendedPreset("制作青禾家政中文网站交互原型；姓名、手机号、服务地址必填；桌面和390像素手机都应自然可用")).toBe("web");
    expect(recommendedPreset("制作预约网站，支持移动端和桌面端，手机号为11位")).toBe("web");
    expect(recommendedPreset("制作网站的手机号校验页面，桌面和移动端可用")).toBe("web");
    expect(recommendedPreset("制作手机验证码页面的网页原型")).toBe("web");
    expect(recommendedPreset("Build a responsive booking website with mobile support and an Android download link")).toBe("web");
    expect(recommendedPreset("Design registration UI screens with a phone number field")).toBe("web");
    expect(recommendedPreset("设计注册原型，包含姓名和手机号")).toBe("web");
    expect(recommendedPreset("Design studios booking UI screens")).toBe("web");
    expect(recommendedPreset("Create a mobile booking app with a link to our website")).toBe("mobile");
    expect(recommendedPreset("请制作手机端课程页面，链接到官方网站")).toBe("mobile");
    expect(recommendedPreset("Design an iOS app using a website as reference")).toBe("mobile");
    expect(recommendedPreset("Create a mobile website for event check-in")).toBe("mobile");
  });
});

describe("renderer acceptance access boundary", () => {
  it("grants fixture edit access only for the loopback acceptance route", () => {
    const access = rendererAcceptanceWorkspaceAccess("renderer-acceptance", new URL("http://127.0.0.1:4190/?rendererSpike=1"));
    expect(access?.projectId).toBe(createRendererSpikeSnapshot().projectId);
    expect(access?.capabilities.edit).toBe(true);
    expect(rendererAcceptanceWorkspaceAccess("production", new URL("http://127.0.0.1:4190/?rendererSpike=1"))).toBeUndefined();
    expect(rendererAcceptanceWorkspaceAccess("renderer-acceptance", new URL("https://canvas.example.com/?rendererSpike=1"))).toBeUndefined();
    expect(rendererAcceptanceWorkspaceAccess("renderer-acceptance", new URL("http://localhost:4190/"))).toBeUndefined();
    expect(rendererAcceptanceSnapshot("production", new URL("http://127.0.0.1:4190/?rendererSpike=1"))).toBeUndefined();
    expect(rendererAcceptanceSnapshot("renderer-acceptance", new URL("https://canvas.example.com/?rendererSpike=1"))).toBeUndefined();
    expect(rendererAcceptanceSnapshot("renderer-acceptance", new URL("http://localhost:4190/"))).toBeUndefined();
  });

  it("accepts every supported loopback hostname", () => {
    for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(rendererAcceptanceWorkspaceAccess("renderer-acceptance", new URL(`http://${hostname}:4190/?rendererSpike=1`))).toBeDefined();
    }
  });
});

const commentThread = {
  threadId: "thread-1",
  anchor: { kind: "element" as const, elementId: "element-1" },
  status: "open" as const,
  orphaned: false,
  createdBy: { actorId: "commenter-1", displayName: "Commenter One" },
  createdAt: NOW,
  updatedAt: NOW,
  messages: [{ messageId: "message-1", author: { actorId: "commenter-1", displayName: "Commenter One" }, body: "Please tighten the spacing.", createdAt: NOW }],
};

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
        structuredIntent: {
          goal: "Move the selected Prototype",
          artifactReferences: [{ label: "Source dashboard", boardElementId: "element-2", artifactRevisionId: "artifact-revision-7" }],
        },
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

function orchestrationUiFixture(): { run: AgentOrchestrationRun; output: AgentArtifactResult } {
  const route = {
    policyId: "product-default",
    selectedModelId: "model-1",
    selectedProviderId: "provider-1",
    fallbackModelIds: [],
  };
  const artifact = {
    artifactRef: "artifact-review",
    nodeId: "review",
    attemptId: "attempt-review",
    kind: "agent-node-output",
    contentHash: `sha256:${"a".repeat(64)}`,
    createdAt: NOW,
  };
  const finding = {
    findingId: "finding-1",
    reviewerNodeId: "review",
    subjectNodeId: "operate",
    severity: "blocker" as const,
    status: "resolved" as const,
    summary: "Repair the assembled output before readiness",
    evidenceRefs: [artifact.artifactRef],
    repairAttempt: 0,
    createdAt: NOW,
  };
  const run: AgentOrchestrationRun = {
    projectId: "project-1",
    boardId: "board-1",
    taskId: "task-1",
    authorizedPhases: ["critique"],
    run: {
      runId: "run-1",
      generationId: "task-1",
      recipeId: "recipe-1",
      providerId: "router-1",
      rootNodeId: "review",
      personas: [{ personaId: "reviewer", role: "reviewer", name: "Reviewer", description: "Reviews evidence", capabilityTags: ["review"] }],
      modelPolicyRefs: ["product-default"],
      maxRepairAttempts: 1,
      phaseDag: [{
        nodeId: "review",
        phase: "critique",
        role: "reviewer",
        personaId: "reviewer",
        objective: "Review the assembled candidate",
        dependsOn: ["operate"],
        inputs: ["operate:output"],
        outputs: ["review-findings"],
        sourceRefs: [],
        capabilities: ["read_context"],
        budgets: { maxTokens: 1_000, maxWallClockMs: 60_000, maxCostMicros: 0 },
        modelPolicyRef: "product-default",
        modelRequirements: { capabilities: ["reasoning"], minimumContextTokens: 32_000, dataClass: "project_private" },
        reviewSubjectNodeIds: ["operate"],
        idempotencyKey: "run-1:review",
      }],
      status: "planned",
      createdAt: NOW,
    },
    observationVersion: 7,
    observation: {
      runId: "run-1",
      status: "succeeded",
      nodeObservations: [{
        nodeId: "review",
        status: "succeeded",
        attemptIds: [artifact.attemptId],
        attemptRoutes: [route],
        progress: { completed: 1, total: 1, unit: "task", message: "Review complete" },
        usage: { inputTokens: 64, outputTokens: 32, costMicros: 0, wallClockMs: 2 },
        outputRefs: [artifact.artifactRef],
        updatedAt: NOW,
      }],
      sources: [],
      intermediateArtifacts: [artifact],
      handoffs: [{ handoffId: "handoff-1", fromNodeId: "operate", toNodeId: "review", summary: "Review assembled output", sourceRefs: [], artifactRefs: [artifact.artifactRef], createdAt: NOW }],
      findings: [finding],
      updatedAt: NOW,
    },
    createdBy: "agent-1",
    createdAt: NOW,
    updatedBy: "agent-1",
    updatedAt: NOW,
  };
  return {
    run,
    output: {
      artifact,
      payload: {
        schemaVersion: 1,
        runId: run.run.runId,
        nodeId: "review",
        attemptId: artifact.attemptId,
        personaId: "reviewer",
        route,
        dependencyOutputRefs: ["artifact-operate"],
        summary: "The reviewer blocker was resolved by bounded repair",
        findings: [finding],
        resolvedFindingIds: [finding.findingId],
      },
    },
  };
}

describe("A25 product client", () => {
  it("renders four recent shortcuts and four covers with a route to the full canvas catalog", () => {
    const sessions = Array.from({ length: 8 }, (_, i) => ({ sessionId: `canvas-${i}`, title: `Canvas ${i}`, updatedAt: NOW, prototypeCount: i + 1 }));
    const markup = renderToStaticMarkup(<IntentEntry state={createInitialWorkspaceState()} sessions={sessions} activeSessionId="canvas-2" dispatch={() => undefined} onCreate={() => undefined} onOpenSession={() => undefined} />);
    expect([...markup.matchAll(/class="session-card"/gu)]).toHaveLength(4);
    expect([...markup.matchAll(/class="home-recent-card"/gu)]).toHaveLength(4);
    expect(markup).toContain('class="canvas-focus-mark"');
    expect(markup).toContain("全部画布");
    expect(markup).toContain("查看全部");
    expect(markup).toContain('class="home-catalog-count">8');
    expect(markup).toContain('aria-current="page"');
  });

  it("shows catalog failures with retry instead of disguising them as an empty history", () => {
    const markup = renderToStaticMarkup(<IntentEntry state={createInitialWorkspaceState()} sessions={[]} sessionsMessage="Canvases could not be loaded." onReloadSessions={() => undefined} dispatch={() => undefined} onCreate={() => undefined} onOpenSession={() => undefined} />);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("重试");
    expect(markup).not.toContain("No sessions yet.");
  });

  it("renders the quick-start prompt with a searchable canvas library", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("最近的画布");
    expect(markup).toContain("今天，想做点什么？");
    expect(markup).toContain('name="session-search"');
    expect(markup).toContain('autoComplete="off"');
    expect(markup).toContain('aria-label="Creation prompt"');
    expect(markup).toContain("Enter");
    expect(markup).toContain("已收藏");
    expect(markup).toContain("全部画布");
    expect(markup).not.toContain("自动化");
    expect(markup).toContain("设计移动 App");
    expect(markup).toContain("绘制架构图");
    expect(markup).not.toContain("Examples");
    expect(markup).not.toContain("Creative intelligence online");
    expect(markup).not.toContain("Start with a signal");
  });

  it("warns before leaving only while workspace truth is not persisted or generation is running", () => {
    expect(shouldWarnBeforeWorkspaceUnload({ stage: "entry", syncStatus: "local" })).toBe(false);
    expect(shouldWarnBeforeWorkspaceUnload({ stage: "entry", syncStatus: "saved", busyGenerationIds: ["pending"] })).toBe(false);
    expect(shouldWarnBeforeWorkspaceUnload({ stage: "workspace", syncStatus: "saved" })).toBe(false);
    expect(shouldWarnBeforeWorkspaceUnload({ stage: "workspace", syncStatus: "saved", busyGenerationIds: ["pending"] })).toBe(true);
    for (const syncStatus of ["local", "saving", "offline", "error"] as const) {
      expect(shouldWarnBeforeWorkspaceUnload({ stage: "workspace", syncStatus })).toBe(true);
    }
  });

  it("hides the save badge until the first version is saved and never claims Saving canvas during initial generation", () => {
    const noop = () => undefined;
    const renderShell = (state: WorkspaceState) => renderToStaticMarkup(<WorkspaceShell
      state={state}
      operator={initialOperatorState}
      view="canvas"
      dispatch={noop}
      onViewChange={noop}
      onHome={noop}
      onPrompt={async () => undefined}
      onOrganizeCanvas={noop}
      onLoadArtifactHistory={async () => { throw new Error("unused"); }}
      onRestoreArtifactRevision={async () => { throw new Error("unused"); }}
      onGenerateVariants={noop}
      onKeep={noop}
      onRevert={noop}
      onPreviewCandidate={noop}
      onApplyCandidate={noop}
      onRetryAgentTask={noop}
      onCancelAgentTask={noop}
      onInspectAgentArtifact={noop}
    />);
    const initialCreating = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 }, kind: "mobile" });
    const boundCreating = workspaceReducer(initialCreating, { type: "canvasCreated", placeholderId: "pending", projectId: "project-1", boardId: "board-1" });
    for (const creating of [initialCreating, boundCreating]) {
      const markup = renderShell(creating);
      expect(markup).not.toContain("Saving canvas…");
      expect(markup).not.toContain("Canvas saved");
    }

    const firstSaved = createInitialWorkspaceState({
      projectId: "project-1",
      boardId: "board-1",
      boardRevision: 1,
      contextRevisionId: "context-1",
      projectName: "Running app",
      intent: "Create a running app",
      prototypes: [{ ...createMobilePrototype("run-1", "Nike Running", { x: 0, y: 0 }), artifactRevisionId: "rev-1", boardElementId: "run-1" }],
      conversations: [],
    });
    expect(renderShell(firstSaved)).toContain("Canvas saved");
    const secondGenerating = workspaceReducer(firstSaved, { type: "generationStarted", placeholderId: "pending-2", anchor: { x: 900, y: 0 }, label: "Second prototype" });
    const secondMarkup = renderShell(secondGenerating);
    expect(secondMarkup).toContain("Canvas saved");
    expect(secondMarkup).not.toContain("Saving canvas…");
  });

  it("shows the authenticated Google account and a sign-out control", () => {
    const user = {
      actorId: "google:actor-1",
      email: "owner@example.com",
      displayName: "Canvas Owner",
      authMethod: "google" as const,
    };
    const markup = renderToStaticMarkup(<App authUser={user} initialWorkspaceAccess={{
      actor: user, projectId: "personal-project-1", role: "owner",
      capabilities: { read: true, edit: true, comment: true, manageMembers: true },
    }} onSignOut={async () => undefined} />);

    expect(markup).toContain("Canvas Owner");
    expect(markup).toContain("owner@example.com");
    expect(markup).toContain('aria-label="Sign out"');
  });

  it("shows authoritative workspace role capability truth", () => {
    const markup = renderToStaticMarkup(<WorkspaceRoleBadge access={{
      projectId: "project-1",
      actor: { actorId: "viewer-1", email: "viewer@example.com", displayName: "Viewer" },
      role: "viewer",
      capabilities: { read: true, edit: false, comment: false, manageMembers: false },
    }} />);
    expect(markup).toContain("viewer · read only");
    expect(markup).toContain("viewer@example.com · Read only");
    const commenter = renderToStaticMarkup(<WorkspaceRoleBadge access={{
      projectId: "project-1",
      actor: { actorId: "commenter-1", email: "commenter@example.com", displayName: "Commenter" },
      role: "commenter",
      capabilities: { read: true, edit: false, comment: true, manageMembers: false },
    }} />);
    expect(commenter).toContain("commenter · comments");
    expect(commenter).toContain("commenter@example.com · Can comment");
  });

  it("renders a clear pending-access screen without exposing the workspace", () => {
    const markup = renderToStaticMarkup(<AccessRequestScreen
      user={{ actorId: "google:actor-1", email: "member@example.com", displayName: "Member", authMethod: "google" }}
      access={{
        projectId: "project-1",
        accessRequests: [{
          projectId: "project-1",
          requestId: "request-1",
          requesterActorId: "google:actor-1",
          email: "member@example.com",
          displayName: "Member",
          requestedRole: "editor",
          status: "pending",
          createdAt: NOW,
        }],
      }}
      selectedRole="editor"
      busy={false}
      onRoleChange={() => undefined}
      onRequest={() => undefined}
      onRefresh={() => undefined}
      onSignOut={() => undefined}
    />);
    expect(markup).toContain("Request access to Canvas");
    expect(markup).toContain("Waiting for an Owner");
    expect(markup).toContain("Request pending");
    expect(markup).toContain("member@example.com");
    expect(markup).not.toContain("今天，想做点什么？");
  });

  it("keeps every primary Canvas action in one accessible tool dock", () => {
    const selected = { ...createWebPrototype("artifact-1", "Checkout", { x: 0, y: 0 }), status: "draft" as const };
    const markup = renderToStaticMarkup(<CanvasToolDock
      state={createInitialWorkspaceState()}
      selected={selected}
      readOnly={false}
      draftActionPending={false}
      modifierLabel="Ctrl"
      dispatch={() => undefined}
      onFocusPrompt={() => undefined}
      onAddNode={() => undefined}
      onKeep={() => undefined}
      onRevert={() => undefined}
    />);

    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Insert objects"');
    expect(markup).toContain('aria-label="More canvas actions"');
    for (const label of ["Select", "Ask Canvas", "Add text", "Add shape", "Add image", "Connect selected", "Undo", "Redo", "Preview", "Keep draft", "Discard draft", "Delete selection"]) {
      expect(markup.match(new RegExp(`aria-label="${label}"`, "gu"))).toHaveLength(1);
    }

    const diagram = { ...createDiagramPrototype("diagram-1", "Architecture", { x: 0, y: 0 }), status: "draft" as const };
    const diagramMarkup = renderToStaticMarkup(<CanvasToolDock
      state={createInitialWorkspaceState()}
      selected={diagram}
      readOnly={false}
      draftActionPending={false}
      modifierLabel="Ctrl"
      dispatch={() => undefined}
      onFocusPrompt={() => undefined}
      onAddNode={() => undefined}
      onKeep={() => undefined}
      onRevert={() => undefined}
    />);
    expect(diagramMarkup.match(/aria-label="Export SVG"/gu)).toHaveLength(1);
    expect(diagramMarkup.match(/aria-label="Export PNG"/gu)).toHaveLength(1);
  });

  it("gives Owners a dedicated members and access-management surface", () => {
    const markup = renderToStaticMarkup(<ProjectMembersDrawer projectId="project-1" currentActorId="owner-1" onClose={() => undefined} />);
    expect(markup).toContain("Members &amp; access");
    expect(markup).toContain("Access requests");
    expect(markup).toContain("Workspace members");
    expect(markup).toContain("Every membership change is durable and idempotent.");
  });

  it("makes share audience, capability, expiry, and immutable target explicit before creation", () => {
    const selected = { ...createWebPrototype("artifact-1", "Checkout", { x: 0, y: 0 }), artifactRevisionId: "revision-2" };
    const markup = renderToStaticMarkup(<ShareLinksDrawer projectId="project-1" boardId="board-1" boardRevision={7} selected={selected} canManage onClose={() => undefined} />);
    expect(markup).toContain("Authenticated, revision-pinned, read only");
    expect(markup).toContain("Selected revision");
    expect(markup).toContain("Canvas snapshot");
    expect(markup).toContain("Project members");
    expect(markup).toContain("View only");
    expect(markup).toContain("7 days");
  });

  it("opens shared links in a dedicated shell without editor controls", () => {
    const markup = renderToStaticMarkup(<SharedLinkPage linkId="link-1" user={{ actorId: "viewer-1", email: "viewer@example.com", displayName: "Viewer One", authMethod: "google" }} onSignOut={async () => undefined} />);
    expect(markup).toContain("Canvas / secure shared view");
    expect(markup).toContain("Opening pinned revision");
    expect(markup).not.toContain("Ask Canvas");
    expect(markup).not.toContain("Workflow builder");
  });

  it("does not load the renderer fixture from a query switch outside acceptance mode", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "https://canvas.example.com/?rendererSpike=1" } },
    });

    try {
      const markup = renderToStaticMarkup(<App />);
      expect(markup).toContain("今天，想做点什么？");
      expect(markup).not.toContain("Opening Canvas");
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });

  it("shows request analysis without a TODO list before a plan arrives", () => {
    const base = workspaceReducer(createInitialWorkspaceState(), { type: "setIntent", value: "创建一个跑步app，参考Nike Running的风格" });
    const state = workspaceReducer(base, { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 }, kind: "mobile" });
    const pending = state.prototypes.at(-1)!;
    delete pending.generationSteps;
    pending.generationLabel = "Analyzing your request";
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} workspaceAccess={{ projectId: "project-1", actor: { actorId: "owner-1", email: "owner@example.com", displayName: "Owner" }, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } }} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Canvas Chat");
    expect(markup).not.toContain("Canvas created by");
    expect(markup).toContain('class="assistant-day"');
    expect(markup).toContain("Working");
    expect(markup).toContain("跑步App");
    expect(markup).toContain("创建一个跑步app，参考Nike Running的风格");
    expect(markup).toContain('class="codex-stage-track"');
    expect(markup.match(/Analyzing your request/g)).toHaveLength(1);
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
    expect(markup).not.toContain("<ol");
    expect(markup).not.toContain("Structuring editable content");
    expect(markup).toContain("Ask Canvas to create or change something");
    expect(markup).toContain("Context preview");
    expect(markup).toContain('aria-label="Generation options"');
    expect(markup).not.toContain("paste images into the prompt");
    expect(markup).not.toContain("Build with Canvas");
  });

  it("keeps an empty planning snapshot as a waiting state with no step counts", () => {
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating Diagram" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: { steps: [], sources: [], tools: [{ id: "plan", name: "update_plan", label: "Read the service requirements", status: "complete" }] } });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain(state.prototypes.at(-1)!.generationLabel);
    expect(markup).toContain("Read the service requirements");
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
    expect(markup).not.toContain("<ol");
  });

  it("renders only the actual TODO labels, statuses and count after planning", () => {
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating Diagram" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: { steps: [
      { id: "boundaries", label: "Identify the checkout service boundaries", status: "complete" },
      { id: "diagram", label: "Draw payment and inventory dependencies", status: "active" },
      { id: "review", label: "Check the order failure paths", status: "pending" },
    ], sources: [] } });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("3 steps");
    expect(markup).toContain("1 of 3 steps");
    for (const step of state.prototypes.at(-1)!.generationSteps!) {
      expect(markup.split(step.label)).toHaveLength(2);
      expect(markup).toMatch(new RegExp(`<li class="${step.status}">[\\s\\S]*?<span>${step.label}</span></li>`));
    }
    expect(markup).not.toContain("Understanding the request");
    expect(markup).not.toContain("Structuring editable content");
    expect(markup).not.toContain("Validating generated content");
    expect(markup).not.toContain("Rendering the editable canvas");
  });

  it("shows failure before planning without inventing a failed TODO", () => {
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating Diagram" });
    delete state.prototypes.at(-1)!.generationSteps;
    state = workspaceReducer(state, { type: "generationFailed", placeholderId: "pending", message: "Model connection unavailable" });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup.match(/Generation stopped/g)).toHaveLength(1);
    expect(markup.match(/Model connection unavailable/g)).toHaveLength(1);
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
    expect(markup).not.toContain("<ol");
  });

  it("shows the actual Copilot TODO history and source links after completion or failure", () => {
    const progress = { steps: [{ id: "research", label: "Find official GitHub architecture references", status: "complete" as const }], sources: [{ title: "GitHub documentation", url: "https://docs.github.com/" }] };
    let state = createInitialWorkspaceState();
    state = workspaceReducer(state, { type: "conversationAdded", entry: { id: "answer", role: "assistant", text: "Created the architecture diagram", createdAt: NOW, generationProgress: progress } });
    const render = (value: WorkspaceState) => renderToStaticMarkup(<CanvasAssistant state={value} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
    const markup = render(state);
    expect(markup).toContain("Find official GitHub architecture references");
    expect(markup).toContain("1 of 1 step complete");
    expect(markup).toContain(">1 step<");
    expect(markup).toContain('href="https://docs.github.com/"');
    expect(markup).toContain("Completed");
    state = workspaceReducer(state, { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: { ...progress, steps: [{ ...progress.steps[0]!, status: "active" }] } });
    state = workspaceReducer(state, { type: "generationFailed", placeholderId: "pending", message: "Native search unavailable" });
    expect(render(state)).toContain("Native search unavailable");
    expect(render(state)).toContain("Generation stopped");
  });

  it("groups completed Canvas responses without claiming an unrecorded review", () => {
    let state = createInitialWorkspaceState();
    state = workspaceReducer(state, { type: "conversationAdded", entry: { id: "message-1", role: "user", text: "Map the service boundary", createdAt: NOW } });
    state = workspaceReducer(state, { type: "conversationAdded", entry: { id: "message-2", role: "assistant", text: "Created a reviewable architecture draft.", createdAt: NOW } });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} workspaceAccess={{ projectId: "project-1", actor: { actorId: "owner-1", email: "owner@example.com", displayName: "Owner" }, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } }} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).not.toContain("Canvas created by");
    expect(markup).toContain("Map the service boundary");
    expect(markup).toContain("Completed");
    expect(markup).not.toContain("Reviewed");
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
    expect(markup).toContain("Created a reviewable architecture draft.");
  });

  it("shows skipped optional work and warnings while working and in completed history", () => {
    const progress = { steps: [{ id: "search", label: "Find official references", status: "skipped" as const }, { id: "build", label: "Build the draft", status: "complete" as const }], sources: [], warnings: [{ code: "generation_web_search_incomplete" as const, message: "Web search did not complete. Online information could not be verified.", stepId: "search" }] };
    const render = (state: WorkspaceState) => renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating" });
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: { ...progress, steps: progress.steps.map((step) => step.id === "build" ? { ...step, status: "active" as const } : step) } });
    const working = render(state);
    expect(working).toContain("Working");
    expect(working).toContain("0 of 2 steps complete · 1 skipped");
    expect(working).not.toContain("Generation stopped");
    state = workspaceReducer(createInitialWorkspaceState(), { type: "conversationAdded", entry: { id: "warning-answer", role: "assistant", text: "Created the draft", createdAt: NOW, generationProgress: progress } });
    const completed = render(state);
    expect(completed).toContain("Completed with warnings");
    expect(completed).toContain("1 of 2 steps complete · 1 skipped");
    expect(completed).toContain('class="generation-step-skipped">Skipped</small>');
    expect(completed).toContain('role="status" aria-label="Generation warnings"');
    expect(completed).toContain(progress.warnings[0]!.message);
    expect(completed).not.toContain("Generation stopped");
    expect(completed).not.toContain("Reviewed");
  });

  it("does not borrow another artifact's TODO count for history without a plan", () => {
    const state = createInitialWorkspaceState();
    const prototype = createWebPrototype("unrelated", "Unrelated dashboard", { x: 0, y: 0 });
    prototype.generationSteps = [{ id: "dashboard", label: "Arrange the dashboard widgets", status: "complete" }];
    state.prototypes = [prototype];
    state.conversations = [
      { id: "without-plan", role: "assistant", text: "Updated the service description.", createdAt: NOW },
      { id: "empty-plan", role: "assistant", text: "No artifact changes were needed.", createdAt: NOW, generationProgress: { steps: [], sources: [] } },
    ];
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Updated the service description.");
    expect(markup).toContain("No artifact changes were needed.");
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
    expect(markup).not.toContain("Arrange the dashboard widgets");
    expect(markup).not.toContain("<ol");
  });

  it("renders Agent progress and the reviewable Candidate write set", () => {
    const fixture = agentUiFixture();
    const orchestration = orchestrationUiFixture();
    const operator = {
      ...initialOperatorState,
      boardId: "board-1",
      taskId: "task-1",
      selected: fixture.taskAttempt,
      events: [fixture.event],
      candidateSets: [fixture.candidate],
      candidateActions: { [fixture.candidate.id]: { preview: fixture.preview } },
      orchestrationRuns: [orchestration.run],
      orchestrationArtifacts: {
        [orchestration.output.artifact.artifactRef]: { result: orchestration.output },
      },
    };
    const markup = renderToStaticMarkup(<CanvasAssistant state={fixture.state} operator={operator} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Agent task");
    expect(markup).toContain("ready · attempt 1");
    expect(markup).toContain("attempt.completed");
    expect(markup).toContain("@Source dashboard");
    expect(markup).toContain("artifact-revision-7");
    expect(markup).toContain("Swarm plan");
    expect(markup).toContain("revision 7 · 1/1 node<");
    expect(markup).toContain("1 dependency · model-1");
    expect(markup).toContain("1 artifact · 0 sources");
    expect(markup).toContain("Reviewer");
    expect(markup).toContain("model-1");
    expect(markup).toContain("Repair the assembled output before readiness");
    expect(markup).toContain("blocker");
    expect(markup).toContain("resolved · operate");
    expect(markup).toContain("The reviewer blocker was resolved by bounded repair");
    expect(markup).toContain("1 handoff");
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
    }} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
    expect(conflicted).toContain(">conflict<");
    expect(conflicted).toContain("Apply blocked by 1 conflict.");
    expect(conflicted).toContain('<button type="button" disabled="">Apply</button>');
  });

  it("disables every Candidate Apply button while one Candidate is applying", () => {
    const fixture = agentUiFixture();
    const other = { ...fixture.candidate, id: "candidate-2" };
    const render = (applying: boolean) => renderToStaticMarkup(<CanvasAssistant
      state={fixture.state}
      operator={{ ...initialOperatorState, selected: fixture.taskAttempt, candidateSets: [fixture.candidate, other], candidateActions: {
        [fixture.candidate.id]: { preview: fixture.preview, ...(applying ? { busy: "apply" as const } : {}) },
        [other.id]: { preview: fixture.preview },
      } }}
      workspaceAccess={{ projectId: "project-1", actor: { actorId: "owner-1", email: "owner@example.com", displayName: "Owner" }, role: "owner", capabilities: { read: true, edit: true, comment: true, manageMembers: true } }}
      dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined}
      onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined}
      onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()}
    />);
    const idleButtons = [...render(false).matchAll(/<button\b([^>]*)>Apply<\/button>/gu)];
    const busyButtons = [...render(true).matchAll(/<button\b([^>]*)>Apply<\/button>/gu)];
    expect(idleButtons).toHaveLength(2);
    expect(idleButtons.every((match) => !match[1]!.includes("disabled"))).toBe(true);
    expect(busyButtons).toHaveLength(2);
    expect(busyButtons.every((match) => match[1]!.includes("disabled"))).toBe(true);
  });

  it("renders immutable artifact history with exact revision preview and downloads", () => {
    const first = createWebPrototype("artifact-1", "Incident workspace", { x: 0, y: 0 });
    const current = structuredClone(first);
    current.title = "Incident workspace refined";
    current.pages.length = 1;
    current.pages[0]!.nodes.length = 1;
    const markup = renderToStaticMarkup(<ArtifactHistoryDrawer
      projectId="project-1"
      status="ready"
      history={{
        artifactId: "artifact-1",
        currentRevisionId: "revision-2",
        kind: "ui",
        createdBy: "human-1",
        createdAt: NOW,
        revisions: [
          { revisionId: "revision-1", revisionNumber: 1, status: "draft", contentHash: "a".repeat(64), createdBy: "human-1", createdAt: NOW, prototype: first },
          { revisionId: "revision-2", revisionNumber: 2, parentRevisionId: "revision-1", status: "kept", contentHash: "b".repeat(64), createdBy: "agent-1", createdAt: "2026-07-31T09:00:00.000Z", prototype: current },
        ],
      }}
      selectedRevisionId="revision-1"
      restoreRevisionId="revision-1"
      restoreStatus="idle"
      onSelect={() => undefined}
      onPreview={() => undefined}
      onRequestRestore={() => undefined}
      onCancelRestore={() => undefined}
      onConfirmRestore={() => undefined}
      onReload={() => undefined}
      onClose={() => undefined}
    />);

    expect(markup).toContain("Version history");
    expect(markup).toContain("2 revisions · ui");
    expect(markup).toContain("Compared with current v2");
    expect(markup).toContain("3 → 1 surface and 48 → 1 object.");
    expect(markup).toContain("revision-1/export.xlsx");
    expect(markup).toContain("revision-1/export.pptx");
    expect(markup).toContain("Revision JSON");
    expect(markup).toContain("Restore v1 as new v3?");
    expect(markup).toContain("All later versions, including current v2, remain in history.");
    expect(markup).toContain("Restore as v3");
    expect(markup).toContain("Append-only · older revisions are never overwritten");
  });

  it("renders contextual comment threads with role-aware reply and orphan history states", () => {
    const prototype = createWebPrototype("artifact-1", "Incident workspace", { x: 0, y: 0 });
    prototype.boardElementId = "element-1";
    const writable = renderToStaticMarkup(<CanvasCommentsDrawer
      threads={[commentThread]}
      activeThreadId="thread-1"
      pendingAnchor={{ kind: "element", elementId: "element-1" }}
      canComment
      prototypes={[prototype]}
      onSelect={() => undefined}
      onStartPlacement={() => undefined}
      onCancelPlacement={() => undefined}
      onCreate={() => undefined}
      onReply={() => undefined}
      onChangeStatus={() => undefined}
      onRefresh={() => undefined}
      onClose={() => undefined}
    />);
    expect(writable).toContain("New comment");
    expect(writable).toContain("Incident workspace");
    expect(writable).toContain("Please tighten the spacing.");
    expect(writable).toContain("Reply to this thread");
    expect(writable).toContain("Resolve");

    const orphaned = { ...commentThread, status: "resolved" as const, orphaned: true, resolvedBy: { actorId: "system:board", displayName: "Canvas" }, resolvedAt: NOW };
    const viewer = renderToStaticMarkup(<CanvasCommentsDrawer
      threads={[orphaned]}
      activeThreadId="thread-1"
      canComment={false}
      prototypes={[]}
      onSelect={() => undefined}
      onStartPlacement={() => undefined}
      onCancelPlacement={() => undefined}
      onCreate={() => undefined}
      onReply={() => undefined}
      onChangeStatus={() => undefined}
      onRefresh={() => undefined}
      onClose={() => undefined}
    />);
    expect(viewer).toContain("Viewer role can read discussions but cannot write");
    expect(viewer).toContain("Deleted element · history preserved");
    expect(viewer).toContain("remains as resolved history");
    expect(viewer).not.toContain("Place comment</button>");
  });
});


it("keeps questions and permission choices visible for concurrent generations", () => {
  let state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "first", anchor: { x: 0, y: 0 }, label: "First" });
  state = workspaceReducer(state, { type: "generationStarted", placeholderId: "second", anchor: { x: 500, y: 0 }, label: "Second" });
  const expiresAt = "2099-01-01T00:00:00Z";
  const markup = renderToStaticMarkup(<CanvasAssistant state={state} operator={initialOperatorState} generationInteractions={[
    { placeholderId: "first", interaction: { id: "question-1", expiresAt, kind: "question", question: "Which platform should the first draft use?", choices: ["Web", "Mobile"], allowFreeform: false } },
    { placeholderId: "second", interaction: { id: "permission-2", expiresAt, kind: "permission", toolName: "shell", description: "Build the second draft", details: "npm run build" } },
  ]} onGenerationInteractionResponse={async () => undefined} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} onPreviewCandidate={() => undefined} onApplyCandidate={() => undefined} onRetryAgentTask={() => undefined} onCancelAgentTask={() => undefined} onInspectAgentArtifact={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);
  expect(markup).toContain("Which platform should the first draft use?");
  expect(markup).toContain('type="radio"');
  expect(markup).toContain("Send answer");
  expect(markup).toContain("Build the second draft");
  expect(markup).toContain("Approve once");
  expect(markup).toContain("Reject");
  expect(markup).toContain("npm run build");
  expect(markup).not.toContain('aria-label="Your answer"');
});

describe("cross-document host parity", () => {
  const makePosterPrototype = (singlePage = false) => {
    const posterScene = initialPosterScene(4);
    posterScene.fonts = structuredClone(builtinFontsForVersion(4));
    posterScene.pageOrder = ["page-1", "page-2"];
    posterScene.pages["page-1"] = createPosterPage(4, { name: "Cover", background: "#f7f3eb", size: { width: 1080, height: 1350 }, childIds: ["layer-1", "layer-2"] });
    posterScene.pages["page-2"] = createPosterPage(4, { name: "Details", background: "#ffffff", size: { width: 1080, height: 1350 }, childIds: ["layer-3"] });
    posterScene.elements["layer-1"] = { ...elementBaseV4("Headline", 800, 140), type: "text", text: "Autumn Botanical Fair", defaultStyle: { fontId: "noto-bold", fontSize: 56, letterSpacing: 0, fill: "#183a2c", italic: false, underline: false, strikethrough: false }, runs: [], paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.2 }, flow: { kind: "box" } };
    posterScene.elements["layer-2"] = { ...elementBaseV4("Subtitle", 640, 80), type: "text", text: "Saturday 10:00 - 18:00", defaultStyle: { fontId: "noto-regular", fontSize: 28, letterSpacing: 0, fill: "#385247", italic: false, underline: false, strikethrough: false }, runs: [], paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.3 }, flow: { kind: "box" } };
    posterScene.elements["layer-3"] = { ...elementBaseV4("Badge", 200, 200), type: "shape", kind: "rect", fill: "#d8e6dc", stroke: "#00000000", strokeWidth: 0, cornerRadius: 12 };
    if (singlePage) {
      posterScene.pageOrder = ["page-2"];
      delete posterScene.pages["page-1"];
      delete posterScene.elements["layer-1"];
      delete posterScene.elements["layer-2"];
    }
    const proto = prototypeFromRevisionResponse({
      revisionId: "poster-rev-2",
      revisionNumber: 2,
      status: "kept",
      document: { schemaVersion: 1, kind: "poster", prototypeId: "poster-1", name: "Botanical Fair Poster", createdAt: NOW, updatedAt: NOW, content: { format: "canvas-poster/1", scene: posterScene, resources: {} } },
    });
    proto.id = "poster-el-1";
    proto.boardElementId = "poster-el-1";
    proto.artifactHeadRevisionId = "poster-rev-2";
    proto.elementRevision = 1;
    return proto;
  };

  const renderPosterCounts = (singlePage = false) => {
    const poster = makePosterPrototype(singlePage);
    if (!isNativePrototype(poster)) throw new Error("expected native poster");
    const cardMarkup = renderToStaticMarkup(<NativeArtifactCard prototype={poster} onOpen={() => undefined} />);

    const historyMarkup = renderToStaticMarkup(<ArtifactHistoryDrawer
      projectId="project-1"
      status="ready"
      history={{
        artifactId: "poster-1",
        currentRevisionId: "poster-rev-2",
        kind: "ui",
        createdBy: "owner",
        createdAt: NOW,
        revisions: [{ revisionId: "poster-rev-2", revisionNumber: 2, status: "kept", contentHash: "c".repeat(64), createdBy: "owner", createdAt: NOW, prototype: poster }],
      }}
      selectedRevisionId="poster-rev-2"
      restoreStatus="idle"
      onSelect={() => undefined}
      onPreview={() => undefined}
      onRequestRestore={() => undefined}
      onCancelRestore={() => undefined}
      onConfirmRestore={() => undefined}
      onReload={() => undefined}
      onClose={() => undefined}
    />);
    return { cardMarkup, historyMarkup };
  };

  it("displays real page and layer counts on NativeArtifactCard and in ArtifactHistoryDrawer metrics", () => {
    const { cardMarkup, historyMarkup } = renderPosterCounts();
    expect(cardMarkup).toContain("2 pages · 3 layers · v2");
    expect(historyMarkup).toContain("2 pages · 3 layers");
    expect(historyMarkup).toContain("1 revision · ui");
  });

  it("uses singular page and layer labels for a one-layer poster", () => {
    const { cardMarkup, historyMarkup } = renderPosterCounts(true);
    expect(cardMarkup).toContain("1 page · 1 layer · v2");
    expect(historyMarkup).toContain("<dd>1 page · 1 layer</dd>");
  });

  it("uses the plural for an empty scene", () => {
    const scene = prototypeFromRevisionResponse({
      revisionId: "scene-rev-1", revisionNumber: 1, status: "kept",
      document: { schemaVersion: 1, kind: "scene", prototypeId: "scene-1", name: "Studio", createdAt: NOW, updatedAt: NOW, content: createEmptySpaceDocument() },
    });
    if (scene.kind !== "scene") throw new Error("expected native scene");
    expect(renderToStaticMarkup(<NativeArtifactCard prototype={scene} />)).toContain("0 objects · v1");
  });

  it("renders AppUserReviewPanel for ui and diagram revisions in ArtifactHistoryDrawer", () => {
    const uiProto = createWebPrototype("ui-1", "Responsive portal", { x: 0, y: 0 });
    const diagramProto = createDiagramPrototype("diag-1", "System topology", { x: 0, y: 0 });
    for (const [kind, proto] of [["ui", uiProto], ["diagram", diagramProto]] as const) {
      const markup = renderToStaticMarkup(<ArtifactHistoryDrawer
        projectId="project-1"
        actorId="actor-1"
        status="ready"
        history={{
          artifactId: proto.artifactId,
          currentRevisionId: "rev-1",
          kind,
          createdBy: "owner",
          createdAt: NOW,
          revisions: [{ revisionId: "rev-1", revisionNumber: 1, status: "kept", contentHash: "d".repeat(64), createdBy: "owner", createdAt: NOW, prototype: proto }],
        }}
        selectedRevisionId="rev-1"
        restoreStatus="idle"
        onSelect={() => undefined}
        onPreview={() => undefined}
        onRequestRestore={() => undefined}
        onCancelRestore={() => undefined}
        onConfirmRestore={() => undefined}
        onReload={() => undefined}
        onClose={() => undefined}
      />);
      expect(markup).toContain("app-user-review");
    }
  });

  it("uses Open editor label on CanvasToolDock for native prototypes, hides App output for non-App targets, and unlocks prototype-scope native AI edit when available", () => {
    const poster = makePosterPrototype();
    let state = createInitialWorkspaceState({ projectId: "p1", boardId: "b1", projectName: "Demo", intent: "", prototypes: [poster], conversations: [] });
    state = workspaceReducer(state, { type: "selectPrototype", prototypeId: poster.id });

    const dockMarkup = renderToStaticMarkup(<CanvasToolDock
      state={state}
      selected={poster}
      readOnly={false}
      draftActionPending={false}
      modifierLabel="Ctrl"
      dispatch={() => undefined}
      onFocusPrompt={() => undefined}
      onAddNode={() => undefined}
      onKeep={() => undefined}
      onRevert={() => undefined}
      onReview={() => undefined}
    />);
    expect(dockMarkup).toContain('aria-label="Open editor"');

    const assistantMarkup = renderToStaticMarkup(<CanvasAssistant
      state={state}
      operator={initialOperatorState}
      workspaceAccess={{ projectId: "p1", role: "owner", actor: { actorId: "a1", email: "a@example.com", displayName: "Owner" }, capabilities: { read: true, edit: true, comment: true, manageMembers: true } }}
      onEditNativePrototype={async () => ({ retained: true })}
      dispatch={() => undefined}
      onPrompt={() => undefined}
      onGenerateVariants={() => undefined}
      onPreviewCandidate={() => undefined}
      onApplyCandidate={() => undefined}
      onRetryAgentTask={() => undefined}
      onCancelAgentTask={() => undefined}
      onInspectAgentArtifact={() => undefined}
      inputRef={createRef<HTMLTextAreaElement>()}
    />);
    expect(assistantMarkup).not.toContain("App output");
    expect(assistantMarkup).not.toContain("Open this document&#x27;s native editor");

    const diagram = createDiagramPrototype("diag-app-opt", "Architecture", { x: 0, y: 0 });
    let diagramState = createInitialWorkspaceState({ projectId: "p1", boardId: "b1", projectName: "Demo", intent: "", prototypes: [diagram], conversations: [] });
    diagramState = workspaceReducer(diagramState, { type: "selectPrototype", prototypeId: diagram.id });
    const diagramAssistant = renderToStaticMarkup(<CanvasAssistant
      state={diagramState}
      operator={initialOperatorState}
      dispatch={() => undefined}
      onPrompt={() => undefined}
      onGenerateVariants={() => undefined}
      onPreviewCandidate={() => undefined}
      onApplyCandidate={() => undefined}
      onRetryAgentTask={() => undefined}
      onCancelAgentTask={() => undefined}
      onInspectAgentArtifact={() => undefined}
      inputRef={createRef<HTMLTextAreaElement>()}
    />);
    expect(diagramAssistant).toContain("App output");
  });

  it("renders static Preview subtitle for diagram/poster and Fit/Desktop/Mobile viewport switcher for responsive UI prototypes", () => {
    const diagram = createDiagramPrototype("diag-1", "Payment flow", { x: 0, y: 0 });
    const diagramPreview = renderToStaticMarkup(<PreviewModal prototype={diagram} onClose={() => undefined} />);
    expect(diagramPreview).toContain("<span>Preview</span>");
    expect(diagramPreview).not.toContain("Interactive preview");

    const responsiveDoc = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "ui-resp", now: NOW });
    const responsiveUi = prototypeFromRevisionResponse({ revisionId: "ui-resp-r1", revisionNumber: 1, status: "kept", document: responsiveDoc });
    const uiPreview = renderToStaticMarkup(<PreviewModal prototype={responsiveUi} onClose={() => undefined} />);
    expect(uiPreview).toContain("<span>Interactive preview</span>");
    expect(uiPreview).toContain('aria-label="Preview viewport"');
    expect(uiPreview).toContain(">Desktop</button>");
    expect(uiPreview).toContain(">Mobile</button>");
  });

  it("projects @Poster and @Scene references cleanly through buildPromptContextProjection and renders the 3D Scene starter on Home", () => {
    const poster = makePosterPrototype();
    if (!isNativePrototype(poster)) throw new Error("expected poster");
    const sceneDoc = { schemaVersion: 1 as const, kind: "scene" as const, prototypeId: "scene-1", name: "Studio Loft", createdAt: NOW, updatedAt: NOW, content: createEmptySpaceDocument() };
    const projection = buildPromptContextProjection(
      {
        id: "ctx-1",
        projectId: "p1",
        revisionNumber: 1,
        projectGoals: ["Consistent visual identity"],
        targetAudiences: ["Designers"],
        brandVoice: ["Warm"],
        semanticRationale: [],
        accessibilityPolicy: { minimumContrastRatio: 4.5, minimumTargetSizePx: 44, requireKeyboardNavigation: true, respectReducedMotion: true, requireAltText: true },
        forbiddenPatterns: [],
        createdBy: "owner",
        createdAt: NOW,
      },
      [
        { label: poster.title, boardElementId: poster.id, artifactRevisionId: "poster-rev-2", document: poster.document },
        { label: "Studio Loft", boardElementId: "scene-el-1", artifactRevisionId: "scene-rev-1", document: sceneDoc },
      ],
    );
    expect(projection.text).toContain("Autumn Botanical Fair");
    expect(projection.text).toContain("Native 3D Scene");

    const homeMarkup = renderToStaticMarkup(<IntentEntry
      state={createInitialWorkspaceState()}
      dispatch={() => undefined}
      onCreate={() => undefined}
      onOpenSession={() => undefined}
    />);
    expect(homeMarkup).toContain("搭建 3D 场景");
  });

  it("preserves explicit diagram selection in CanvasChatbox summary, generation routing, and submission recovery", async () => {
    const canvasState = { ...createInitialWorkspaceState(), promptScope: "canvas" as const };
    const diagramChatbox = renderToStaticMarkup(<CanvasChatbox
      state={canvasState}
      operator={initialOperatorState}
      initialOutput="diagram"
      dispatch={() => undefined}
      onPrompt={() => undefined}
      onGenerateVariants={() => undefined}
      inputRef={createRef<HTMLTextAreaElement>()}
    />);
    expect(diagramChatbox).toContain('title="Generation options · Diagram"');
    expect(diagramChatbox).toContain("<span>Diagram</span>");

    const hereState = { ...canvasState, promptScope: "generate-here" as const };
    const hereDiagramChatbox = renderToStaticMarkup(<CanvasChatbox
      state={hereState}
      operator={initialOperatorState}
      initialOutput="diagram"
      dispatch={() => undefined}
      onPrompt={() => undefined}
      onGenerateVariants={() => undefined}
      inputRef={createRef<HTMLTextAreaElement>()}
    />);
    expect(hereDiagramChatbox).toContain('title="Generation options · Here · Diagram"');
    expect(hereDiagramChatbox).toContain("<span>Here · Diagram</span>");

    // App-like prompt with explicit "diagram" output choice must resolve to diagram rather than mobile/web
    const prompt = "Build a mobile checkout app screen";
    expect(recommendedPreset(prompt)).toBe("mobile");
    const selected = generationOutputSelection("diagram", "mobile");
    expect(selected).toEqual({ kind: "diagram" });

    // Submission recovery persists outputChoice: "diagram" and artifactKind: "diagram"
    let stored: SubmissionRecoveryRecord | undefined;
    const memoryStore: SubmissionRecoveryStore = {
      async prepare(input) {
        stored = { ...structuredClone(input), schemaVersion: 1, revision: 1, createdAt: NOW, updatedAt: NOW, checkpoint: { phase: "prepared" } };
        return structuredClone(stored);
      },
      async list() { return { records: stored === undefined ? [] : [structuredClone(stored)], unreadable: 0 }; },
      async read() { return stored === undefined ? undefined : structuredClone(stored); },
      async advance(_scope, _id, revision, checkpoint) {
        if (stored === undefined) throw new Error("missing record");
        stored = { ...stored, revision: revision + 1, checkpoint: structuredClone(checkpoint) };
        return structuredClone(stored);
      },
      async removeCompleted() {},
      close() {},
    };
    const prepared = await prepareGenerationSubmission(
      memoryStore,
      { actorId: "owner", projectId: "project-1", boardId: "board-1" },
      {
        prompt,
        artifactKind: selected.kind,
        scope: "canvas",
        placeholderId: "diag-placeholder",
        anchor: { x: 120, y: 160 },
        contextRevisionId: "ctx-1",
        selectedNodeIds: [],
        artifactReferences: [],
      },
      { prompt, images: [], artifactReferences: [], outputChoice: "diagram" },
    );
    expect(prepared.draft.outputChoice).toBe("diagram");
    expect(readGenerationSubmissionRequest(prepared)).toMatchObject({ prompt, artifactKind: "diagram", scope: "canvas" });

    // PreviewModal only renders "Preview device" picker on mobile surfaces, not web UI prototypes
    const webUi = createWebPrototype("web-ui", "Web Portal", { x: 0, y: 0 });
    const mobileUi = createMobilePrototype("mobile-ui", "Mobile App", { x: 0, y: 0 });
    mobileUi.deviceFrame = "iphone-16-pro";
    expect(renderToStaticMarkup(<PreviewModal prototype={webUi} onClose={() => undefined} />)).not.toContain("Preview device");
    expect(renderToStaticMarkup(<PreviewModal prototype={mobileUi} onClose={() => undefined} />)).toContain('aria-label="Preview device"');
  });
});
