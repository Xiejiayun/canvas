import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { BoardService } from "@societas/board-service";
import type { BoardCommand, BoardDocument, BoardElement } from "@societas/board-schema";
import { ARTIFACT_CLIENT_CAPABILITIES } from "@societas/editable-artifact-contracts";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { InMemoryPersistenceAdapter, type BoardSnapshotRecord } from "@societas/persistence-ports";
import {
  generateDemoPrototype,
  generateDemoHtmlPrototype,
  createUiReferencePrototype,
  validatePrototypeArtifactDocument,
  type DemoGenerationInput,
  type PrototypeArtifactDocument,
  type PrototypeArtifactRecord,
  type PrototypeArtifactRevisionRecord,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";
import type { PrototypeGenerationProgress } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";

import {
  createWorkspaceReadHandler,
  UI_DELIVERABLE_BUILDER_VERSION,
  type UiDeliverableRenderer,
  type WorkspaceProductPort,
  type WorkspaceReadPort,
} from "../src/index.js";

const SAVED_AT = "2026-07-31T08:30:00.000Z";

const board: BoardDocument = {
  id: "board-demo",
  projectId: "project-demo",
  schemaVersion: 1,
  boardRevision: 4,
  contextRevisionId: "context-demo",
  elements: {
    "prototype-1": {
      id: "prototype-1",
      type: "ui",
      schemaVersion: 1,
      elementRevision: 2,
      transform: { x: 120, y: 80, scaleX: 1, scaleY: 1, rotation: 0 },
      opacity: 1,
      visible: true,
      locked: false,
      createdBy: "human-demo",
      updatedBy: "human-demo",
      artifactId: "artifact-1",
      artifactRevisionId: "artifact-revision-2",
      width: 390,
      height: 844,
    },
    "shape-1": {
      id: "shape-1",
      type: "shape",
      schemaVersion: 1,
      elementRevision: 1,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      opacity: 1,
      visible: true,
      locked: false,
      createdBy: "human-demo",
      updatedBy: "human-demo",
      shape: "rectangle",
      width: 20,
      height: 20,
    },
  },
  orderByParent: { root: ["prototype-1", "shape-1"] },
  createdAt: "2026-07-17T00:00:00.000Z",
  updatedAt: "2026-07-17T00:05:00.000Z",
};

const snapshot: BoardSnapshotRecord = {
  snapshotId: "snapshot-4",
  boardId: board.id,
  boardSequence: board.boardRevision,
  document: board,
  contentHash: "hash-4",
  createdAt: board.updatedAt,
  verified: true,
};

function port(value: BoardSnapshotRecord | undefined): WorkspaceReadPort & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getLatestBoardSnapshot(boardId) {
      calls.push(boardId);
      return value;
    },
  };
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function uiDocument(): PrototypeArtifactDocument {
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: "artifact-1",
    name: "Durable workspace",
    preset: "mobile",
    defaultViewport: { width: 390, height: 844 },
    pageOrder: ["page-1"],
    pages: {
      "page-1": {
        id: "page-1",
        name: "Home",
        width: 390,
        height: 844,
        rootNodeIds: ["root"],
        nodes: {
          root: {
            id: "root",
            type: "container",
            x: 0,
            y: 0,
            width: 390,
            height: 844,
            layout: "free",
            childIds: [],
          },
        },
      },
    },
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  };
}

async function durablePort(options: {
  conflict?: boolean;
  currentRevisionId?: string;
  document?: PrototypeArtifactDocument;
  olderDocument?: PrototypeArtifactDocument;
  placementCount?: 0 | 1 | 2;
  additionalArtifact?: { placementType: string; document: unknown };
} = {}) {
  const persistence = new InMemoryPersistenceAdapter();
  const initialSnapshot = structuredClone(snapshot);
  if (options.placementCount === 0) {
    delete initialSnapshot.document.elements["prototype-1"];
    initialSnapshot.document.orderByParent.root = ["shape-1"];
  } else if (options.placementCount === 2) {
    initialSnapshot.document.elements["prototype-2"] = {
      ...structuredClone(initialSnapshot.document.elements["prototype-1"]!),
      id: "prototype-2",
      transform: { x: 620, y: 80, scaleX: 1, scaleY: 1, rotation: 0 },
    };
    initialSnapshot.document.orderByParent.root = ["prototype-1", "prototype-2", "shape-1"];
  }
  if (options.additionalArtifact !== undefined) {
    // Seed a newer persisted wire envelope without broadening legacy validators.
    initialSnapshot.document.elements["future-placement"] = {
      ...structuredClone(initialSnapshot.document.elements["prototype-1"]!),
      id: "future-placement", type: options.additionalArtifact.placementType,
      artifactId: "artifact-future", artifactRevisionId: "revision-future",
    } as BoardElement;
    initialSnapshot.document.orderByParent.root!.push("future-placement");
  }
  await persistence.saveBoardSnapshot(initialSnapshot);
  const boardService = new BoardService(persistence);
  const document = options.document ?? uiDocument();
  let artifact: PrototypeArtifactRecord = {
    artifactId: "artifact-1",
    projectId: "project-demo",
    kind: document.kind,
    currentRevisionId: options.currentRevisionId ?? "artifact-revision-2",
    createdBy: "human-demo",
    createdAt: board.createdAt,
  };
  const artifacts = new Map([[artifact.artifactId, structuredClone(artifact)]]);
  const revision: PrototypeArtifactRevisionRecord = {
    revisionId: "artifact-revision-2",
    artifactId: artifact.artifactId,
    projectId: artifact.projectId,
    revisionNumber: 2,
    ...(options.olderDocument === undefined ? {} : { parentRevisionId: "artifact-revision-1" }),
    status: "draft",
    document,
    contentHash: hash(document),
    createdBy: "human-demo",
    createdAt: board.updatedAt,
  };
  const olderRevision: PrototypeArtifactRevisionRecord | undefined = options.olderDocument === undefined ? undefined : {
    revisionId: "artifact-revision-1",
    artifactId: artifact.artifactId,
    projectId: artifact.projectId,
    revisionNumber: 1,
    status: "kept",
    document: options.olderDocument,
    contentHash: hash(options.olderDocument),
    createdBy: "human-demo",
    createdAt: board.createdAt,
  };
  const revisions = new Map([
    ...(olderRevision === undefined ? [] : [[olderRevision.revisionId, olderRevision] as const]),
    [revision.revisionId, revision] as const,
  ]);
  if (options.additionalArtifact !== undefined) revisions.set("revision-future", {
    ...revision, revisionId: "revision-future", artifactId: "artifact-future",
    document: structuredClone(options.additionalArtifact.document) as PrototypeArtifactDocument,
  });
  const savedRevisions: PrototypeArtifactRevisionRecord[] = [];
  const commands: BoardCommand[] = [];
  const product: WorkspaceProductPort = {
    getLatestBoardSnapshot: (boardId) => persistence.getLatestBoardSnapshot(boardId),
    async getProjectContextRevision(projectId, revisionId) {
      return projectId === "project-demo" && revisionId === "context-demo" ? {
        id: "context-demo",
        projectId: "project-demo",
        revisionNumber: 1,
        projectGoals: ["Build clearly"],
        targetAudiences: ["Product teams"],
        brandVoice: ["Direct"],
        semanticRationale: [],
        accessibilityPolicy: {
          minimumContrastRatio: 4.5,
          requireKeyboardNavigation: true,
          respectReducedMotion: true,
          minimumTargetSizePx: 44,
          requireAltText: true,
        },
        forbiddenPatterns: ["Dark patterns"],
        createdBy: "human-demo",
        createdAt: board.createdAt,
      } : undefined;
    },
    async getArtifact(artifactId) { return structuredClone(artifacts.get(artifactId)); },
    async getRevision(revisionId) { return structuredClone(revisions.get(revisionId)); },
    async listArtifactRevisions(artifactId) {
      return [...revisions.values()].filter(value => value.artifactId === artifactId).map((value) => structuredClone(value));
    },
    async commitDraftSave(input) {
      let boardResult;
      if (input.board !== undefined) {
        commands.push(structuredClone(input.board.command));
        if (options.conflict === true) {
          return { status: "conflict", rejection: { code: "precondition_failed", message: "board changed" } };
        }
        boardResult = await boardService.applyCommand(input.board.command, input.board.context);
      }
      if (input.revision !== undefined) {
        artifact = structuredClone(input.revision.artifact);
        artifacts.set(artifact.artifactId, structuredClone(artifact));
        revisions.set(input.revision.revision.revisionId, structuredClone(input.revision.revision));
        savedRevisions.push(structuredClone(input.revision.revision));
      }
      return boardResult;
    },
    async markRevisionKept(artifactId, revisionId) {
      const value = revisions.get(revisionId);
      if (value === undefined || value.artifactId !== artifactId) throw new Error("missing revision");
      const kept = { ...value, status: "kept" as const };
      revisions.set(revisionId, kept);
      return structuredClone(kept);
    },
    async discardDraft(_artifactId, _revisionId, deletedAt) {
      artifact = { ...artifact, deletedAt };
      artifacts.set(artifact.artifactId, structuredClone(artifact));
      return structuredClone(artifact);
    },
    async applyCommand(command, context) {
      commands.push(structuredClone(command));
      if (options.conflict === true) {
        return { status: "conflict", rejection: { code: "precondition_failed", message: "board changed" } };
      }
      return boardService.applyCommand(command, context);
    },
  };
  return {
    product,
    document,
    revisions,
    savedRevisions,
    commands,
    persistence,
    getArtifact: () => structuredClone(artifact),
  };
}

test("workspace mutations reject complete mixed and unknown Boards before side effects", async () => {
  const nativeEnvelope = { schemaVersion: 1, prototypeId: "artifact-future", name: "Future artifact", createdAt: SAVED_AT, updatedAt: SAVED_AT };
  const blockers = [
    { placementType: "poster", document: { ...nativeEnvelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } } },
    { placementType: "model3d", document: { ...nativeEnvelope, kind: "scene", content: createEmptyDocument() } },
    { placementType: "ui", document: { ...nativeEnvelope, kind: "audio", content: { tracks: ["preserve"] } } },
    { placementType: "ui", document: { ...uiDocument(), prototypeId: "artifact-future", schemaVersion: 2 } },
    { placementType: "unknown", document: { ...nativeEnvelope, kind: "audio" } },
  ];
  const mutations = [
    { path: "/drafts/artifact-revision-2/save", body: { placement: { x: 140, y: 120, locked: false } } },
    { path: "/drafts/artifact-revision-2/keep", body: {} },
    { path: "/drafts/artifact-revision-2/discard", body: undefined },
    { path: "/canvas-organization", body: { action: "set_bookmark", elementId: "prototype-1", bookmarked: true, expectedBoardRevision: 4, idempotencyKey: "bookmark-mixed", clientTimestamp: SAVED_AT } },
    { path: "/generations", body: { intent: "Build a task list", kind: "web", scope: "project", anchor: { x: 0, y: 0 }, idempotencyKey: "mixed-generation" } },
    { path: "/artifacts/artifact-1/revisions/artifact-revision-1/restore", body: { expectedCurrentRevisionId: "artifact-revision-2" } },
  ];
  for (const additionalArtifact of blockers) {
    const state = await durablePort({ olderDocument: uiDocument(), additionalArtifact });
    let keeps = 0, discards = 0, providerCalls = 0;
    const keep = state.product.markRevisionKept, discard = state.product.discardDraft;
    state.product.markRevisionKept = (...args) => { keeps += 1; return keep(...args); };
    state.product.discardDraft = (...args) => { discards += 1; return discard(...args); };
    const handler = createWorkspaceReadHandler(state.product, { projectId: "project-demo", boardId: "board-demo" }, undefined, {
      id: "fixture", async generate() { providerCalls += 1; throw new Error("Compatibility must reject before provider execution."); },
    });
    const before = await state.persistence.getLatestBoardSnapshot("board-demo");
    for (const mutation of mutations) {
      const response = await handler({ method: "POST", path: `/api/projects/project-demo${mutation.path}`, ...(mutation.body === undefined ? {} : { body: mutation.body }) });
      assert.equal(response.statusCode, 409, `${additionalArtifact.placementType} ${mutation.path}: ${JSON.stringify(response.body)}`);
      assert.match(JSON.stringify(response.body), /artifact_client_upgrade_required/);
    }
    assert.deepEqual(await state.persistence.getLatestBoardSnapshot("board-demo"), before);
    assert.equal(state.getArtifact().currentRevisionId, "artifact-revision-2");
    assert.deepEqual(state.savedRevisions, []);
    assert.deepEqual(state.commands, []);
    assert.equal(keeps + discards + providerCalls, 0);
  }
});

test("workspace preflight validates envelope capabilities and the exact restore source", async () => {
  const state = await durablePort({ olderDocument: { ...uiDocument(), schemaVersion: 2 } as unknown as PrototypeArtifactDocument });
  const handler = createWorkspaceReadHandler(state.product, { projectId: "project-demo", boardId: "board-demo" });
  const path = "/api/projects/project-demo/drafts/artifact-revision-2/keep";
  for (const artifactCapabilities of [null, {}, { protocolVersion: 2, documentVersions: {} }]) {
    const response = await handler({ method: "POST", path, body: {}, artifactCapabilities });
    assert.equal(response.statusCode, 400);
    assert.match(JSON.stringify(response.body), /invalid_artifact_capabilities/);
  }
  for (const artifactCapabilities of [{ protocolVersion: 1, documentVersions: {} }, { protocolVersion: 1, documentVersions: { ui: [2] } }]) {
    assert.equal((await handler({ method: "POST", path, body: {}, artifactCapabilities })).statusCode, 409);
  }
  const restore = await handler({ method: "POST", path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-1/restore", body: { expectedCurrentRevisionId: "artifact-revision-2" }, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES });
  assert.equal(restore.statusCode, 409);
  assert.match(JSON.stringify(restore.body), /artifact_client_upgrade_required/);
  assert.deepEqual(state.savedRevisions, []);
  assert.equal((await handler({ method: "POST", path, body: {}, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES })).statusCode, 200);
});

test("capability declarations in the body cannot grant mixed-Canvas writes or enable native saves", async () => {
  const envelope = { schemaVersion: 1, prototypeId: "artifact-future", name: "Poster", createdAt: SAVED_AT, updatedAt: SAVED_AT };
  const document = { ...envelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const state = await durablePort({ additionalArtifact: { placementType: "poster", document } });
  const handler = createWorkspaceReadHandler(state.product, { projectId: "project-demo", boardId: "board-demo" });
  // Discard has no capability field in its body; only the transport envelope counts.
  const discard = await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/discard", body: { artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES } });
  assert.equal(discard.statusCode, 409);
  assert.match(JSON.stringify(discard.body), /artifact_client_upgrade_required/);
  const save = await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/save", body: { document: { ...document, prototypeId: "artifact-1" } }, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES });
  assert.equal(save.statusCode, 400);
  assert.match(JSON.stringify(save.body), /invalid_save_document/);
  assert.deepEqual(state.savedRevisions, []);
  assert.deepEqual(state.commands, []);
});

test("workspace handler rejects malformed and unavailable routes", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  assert.deepEqual(await handler(undefined), {
    statusCode: 400,
    body: { rejection: { code: "invalid_workspace_request", message: "Workspace request is malformed." } },
  });
  assert.deepEqual(await handler({ method: "POST", path: "/api/projects/project-demo/generations" }), {
    statusCode: 501,
    body: {
      rejection: {
        code: "workspace_route_not_available",
        message: "This product workspace route is not available yet.",
      },
    },
  });
  assert.deepEqual(adapter.calls, []);
});

test("workspace handler uses readArtifactPlacementsBatch to collapse N placement reads into 1 batch call", async () => {
  const batchCalls: Array<{ projectId: string; requests: ReadonlyArray<{ artifactId: string; revisionId?: string }> }> = [];
  let singleCalls = 0;
  const twoElementBoard: BoardDocument = {
    ...board,
    elements: {
      "prototype-1": board.elements["prototype-1"]!,
      "prototype-2": {
        ...structuredClone(board.elements["prototype-1"]!),
        id: "prototype-2",
        artifactId: "artifact-2",
        artifactRevisionId: "artifact-revision-20",
      } as BoardElement,
      "shape-1": board.elements["shape-1"]!,
    },
    orderByParent: { root: ["prototype-1", "prototype-2", "shape-1"] },
  };
  const batchPort: WorkspaceReadPort = {
    async getLatestBoardSnapshot() {
      return { ...snapshot, document: twoElementBoard };
    },
    async readArtifactPlacement() {
      singleCalls += 1;
      return undefined;
    },
    async readArtifactPlacementsBatch(projectId, requests) {
      batchCalls.push({ projectId, requests });
      return requests.map((req, idx) => ({
        artifactHeadRevisionId: `${req.artifactId}-head`,
        revision: {
          revisionId: req.revisionId ?? `${req.artifactId}-head`,
          revisionNumber: idx + 1,
          status: "kept",
          createdAt: SAVED_AT,
          documentSupport: "editable",
          capabilities: { read: true, place: false, fork: false, pin: false },
          artifactId: req.artifactId,
          projectId,
          createdBy: "human-demo",
          contentHash: "a".repeat(64),
          document: { ...uiDocument(), prototypeId: req.artifactId },
        },
      }));
    },
  };
  const handler = createWorkspaceReadHandler(batchPort, {
    projectId: "project-demo",
    boardId: "board-demo",
  });
  const response = await handler({ method: "GET", path: "/api/projects/project-demo/workspace" });
  assert.equal(response.statusCode, 200);
  assert.equal(singleCalls, 0);
  assert.equal(batchCalls.length, 1);
  assert.deepEqual(batchCalls[0], {
    projectId: "project-demo",
    requests: [
      { artifactId: "artifact-1", revisionId: "artifact-revision-2" },
      { artifactId: "artifact-2", revisionId: "artifact-revision-20" },
    ],
  });
  const body = response.body as { prototypes: Array<{ elementId: string; artifactHeadRevisionId: string; revision: { revisionId: string } }> };
  assert.equal(body.prototypes.length, 2);
  assert.equal(body.prototypes[0]?.artifactHeadRevisionId, "artifact-1-head");
  assert.equal(body.prototypes[1]?.artifactHeadRevisionId, "artifact-2-head");
  assert.equal(body.prototypes[1]?.revision.revisionId, "artifact-revision-20");
});

test("workspace handler hides unknown projects before persistence", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  assert.equal((await handler({ method: "GET", path: "/api/projects/other/workspace" })).statusCode, 404);
  assert.deepEqual(adapter.calls, []);
});

test("workspace handler returns a closed workspace projection", async () => {
  const adapter = port(snapshot);
  const handler = createWorkspaceReadHandler(adapter, {
    projectId: "project-demo",
    boardId: "board-demo",
  });

  const response = await handler({ method: "GET", path: "/api/projects/project-demo/workspace" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(adapter.calls, ["board-demo"]);
  assert.deepEqual(response.body, {
    schemaVersion: 1,
    projectId: "project-demo",
    boardId: "board-demo",
    board,
    prototypes: [
      {
        elementId: "prototype-1",
        elementRevision: 2,
        kind: "ui",
        artifactId: "artifact-1",
        artifactRevisionId: "artifact-revision-2",
        width: 390,
        height: 844,
        transform: board.elements["prototype-1"]!.transform,
        opacity: 1,
        visible: true,
        locked: false,
        bookmarked: false,
      },
    ],
    frames: [],
    generations: [],
    conversation: [],
  });
});

test("Canvas organization durably frames, bookmarks, and collapses without removing artifact context", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT });
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-demo/canvas-organization",
    body: {
      action: "create_frame",
      idempotencyKey: "frame-launch",
      expectedBoardRevision: 4,
      clientTimestamp: "2026-07-31T08:29:00.000Z",
      name: "Launch flow",
      frame: { x: 80, y: 40, width: 470, height: 956 },
      children: [{ elementId: "prototype-1", x: 40, y: 40 }],
    },
  });
  assert.equal(created.statusCode, 200);
  const frameId = (created.body as { organization: { frameId: string } }).organization.frameId;
  let latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.equal(latest?.document.elements["prototype-1"]?.parentId, frameId);
  assert.deepEqual(latest?.document.elements["prototype-1"]?.transform, {
    x: 40, y: 40, scaleX: 1, scaleY: 1, rotation: 0,
  });
  assert.equal(latest?.document.elements[frameId]?.type, "frame");

  const collapseRequest = {
    method: "POST",
    path: "/api/projects/project-demo/canvas-organization",
    body: {
      action: "update_frame",
      idempotencyKey: "collapse-launch",
      expectedBoardRevision: 5,
      clientTimestamp: "2026-07-31T08:29:10.000Z",
      frameId,
      fields: { collapsed: true, bookmarked: true },
    },
  };
  assert.equal((await handler(collapseRequest)).statusCode, 200);
  assert.equal((await handler(collapseRequest)).statusCode, 200);
  latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.equal(latest?.boardSequence, 6);

  const workspace = await handler({ method: "GET", path: "/api/projects/project-demo/workspace" });
  const body = workspace.body as { frames: Array<{ elementId: string; collapsed: boolean; bookmarked: boolean; childElementIds: string[] }>; prototypes: Array<{ elementId: string; parentId?: string }> };
  assert.deepEqual(body.frames, [{
    elementId: frameId,
    name: "Launch flow",
    transform: { x: 80, y: 40, scaleX: 1, scaleY: 1, rotation: 0 },
    width: 470,
    height: 956,
    locked: false,
    collapsed: true,
    bookmarked: true,
    childElementIds: ["prototype-1"],
  }]);
  assert.equal(body.prototypes[0]?.elementId, "prototype-1");
  assert.equal(body.prototypes[0]?.parentId, frameId);

  const deleted = await handler({
    method: "POST",
    path: "/api/projects/project-demo/canvas-organization",
    body: {
      action: "delete_frame",
      idempotencyKey: "delete-launch",
      expectedBoardRevision: 6,
      clientTimestamp: "2026-07-31T08:29:20.000Z",
      frameId,
      children: [{ elementId: "prototype-1", x: 120, y: 80 }],
    },
  });
  assert.equal(deleted.statusCode, 200);
  latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.equal(latest?.document.elements[frameId], undefined);
  assert.equal(latest?.document.elements["prototype-1"]?.parentId, undefined);
  assert.deepEqual(latest?.document.elements["prototype-1"]?.transform, {
    x: 120, y: 80, scaleX: 1, scaleY: 1, rotation: 0,
  });
});

test("Generation resolves pinned Project Memory and exact artifact references before calling its provider", async () => {
  const setup = await durablePort();
  const readContext = setup.product.getProjectContextRevision;
  setup.product.getProjectContextRevision = async (projectId, revisionId) => {
    const context = await readContext(projectId, revisionId);
    return context === undefined ? undefined : { ...context, designSystemRevisionId: "design-7" };
  };
  const designReads: string[][] = [];
  setup.product.getDesignSystemProjection = async (projectId, revisionId) => {
    designReads.push([projectId, revisionId]);
    return { revisionId, tokens: { accent: "#4338ca" }, omittedTokenNames: [] };
  };
  let captured: (DemoGenerationInput & { promptContext?: PromptContextProjection }) | undefined;
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT }, {
    id: "capturing-provider",
    async generate(input) {
      captured = structuredClone(input);
      return { document: generateDemoPrototype(input), providerId: "capturing-provider" };
    },
  });

  const response = await handler({
    method: "POST",
    path: "/api/projects/project-demo/generations",
    body: {
      idempotencyKey: "generation-with-context",
      intent: "Use the referenced workspace structure",
      kind: "web",
      scope: "project",
      anchor: { x: 800, y: 120 },
      contextRevisionId: "context-demo",
      artifactReferences: [{
        label: "Durable workspace",
        boardElementId: "prototype-1",
        artifactRevisionId: "artifact-revision-2",
      }],
    },
  });

  assert.equal(response.statusCode, 201);
  assert.equal(captured?.promptContext?.contextRevisionId, "context-demo");
  assert.match(captured?.promptContext?.text ?? "", /ARTIFACT REFERENCE @Durable workspace/u);
  assert.match(captured?.promptContext?.text ?? "", /revision=artifact-revision-2/u);
  assert.match(captured?.promptContext?.text ?? "", /Build clearly/u);
  assert.deepEqual(designReads, [["project-demo", "design-7"]]);
  assert.deepEqual(captured?.promptContext?.resolvedDesignSystem, { revisionId: "design-7", tokens: { accent: "#4338ca" }, omittedTokenNames: [] });
});

test("Generation accepts briefs above 4000 characters through the 20000-character limit", async () => {
  for (const length of [4_001, 6_823, 20_000]) {
    const setup = await durablePort();
    const intent = "工作区同步与令牌管理。".repeat(2_000).slice(0, length);
    const received: string[] = [];
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, { now: () => SAVED_AT }, {
      id: "long-brief-provider",
      async generate(input) {
        received.push(input.intent);
        return { document: generateDemoPrototype({ ...input, intent: "Workspace architecture" }), providerId: "long-brief-provider" };
      },
    });
    assert.equal(intent.length, length);
    const response = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
      idempotencyKey: "long-brief", intent, kind: "diagram", scope: "project", anchor: { x: 800, y: 120 }, contextRevisionId: "context-demo",
    } });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(received, [intent]);
    assert.equal(setup.savedRevisions.length, 1);
  }
});

test("Generation explains the total 20000-character limit before reading or generating", async () => {
  const setup = await durablePort();
  let snapshotReads = 0;
  setup.product.getLatestBoardSnapshot = async () => { snapshotReads++; return snapshot; };
  let providerCalls = 0;
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, undefined, {
    id: "must-not-run", async generate() { providerCalls++; throw new Error("must not generate"); },
  });
  for (const intent of ["x".repeat(20_001), ` ${"x".repeat(20_000)}`]) {
    const response = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
      idempotencyKey: "oversized-brief", intent, kind: "diagram", scope: "project", anchor: { x: 800, y: 120 },
    } });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.body, { rejection: { code: "invalid_generation", message: "Generation intent must be 20,000 characters or fewer." } });
  }
  assert.equal(snapshotReads, 0);
  assert.equal(providerCalls, 0);
});

test("Generation preserves safe failure categories without saving a draft or revealing provider errors", async () => {
  for (const error of [
    new GenerationFailure("generation_task_incomplete", { provider: "copilot-sdk", model: "gpt-test", stage: "task", stepIndex: 2, taskKind: "workspace", elapsedMs: 1700, timeoutMs: 180000 }),
    new TypeError("private-provider-token and raw response"),
  ]) {
    const setup = await durablePort();
    let commits = 0;
    const commit = setup.product.commitDraftSave;
    setup.product.commitDraftSave = async (input) => { commits += 1; return commit(input); };
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, undefined, {
      id: "provider", async generate() { throw error; },
    });
    const result = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
      idempotencyKey: "failed-generation", intent: "Create a running app", kind: "mobile", scope: "project", anchor: { x: 10, y: 20 }, contextRevisionId: "context-demo", artifactReferences: [],
    } });
    assert.equal(result.statusCode, 502);
    const rejection = (result.body as { rejection: { code: string; detail?: unknown } }).rejection;
    assert.equal(rejection.code, error instanceof GenerationFailure ? "generation_task_incomplete" : "generation_provider_failed");
    assert.deepEqual(rejection.detail, error instanceof GenerationFailure ? error.diagnostic : undefined);
    assert.equal(commits, 0);
    assert.doesNotMatch(JSON.stringify(result), /private-provider-token|raw response/);
  }
});

test("Generation rejects stale Context and artifact pins before provider execution", async () => {
  const setup = await durablePort();
  let calls = 0;
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, undefined, {
    id: "must-not-run",
    async generate(input) {
      calls += 1;
      return { document: generateDemoPrototype(input), providerId: "must-not-run" };
    },
  });
  const base = {
    idempotencyKey: "stale-generation",
    intent: "Use stale context",
    kind: "web",
    scope: "project",
    anchor: { x: 10, y: 20 },
  };

  assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
    ...base,
    contextRevisionId: "context-old",
    artifactReferences: [],
  } })).statusCode, 409);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
    ...base,
    contextRevisionId: "context-demo",
    artifactReferences: [{ label: "Old", boardElementId: "prototype-1", artifactRevisionId: "artifact-revision-old" }],
  } })).statusCode, 409);
  assert.equal(calls, 0);
});

test("Generation persists independent cross-model variant lineage and rejects route drift", async () => {
  const setup = await durablePort();
  const seenModels: Array<string | undefined> = [];
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
    enabledModelIds: ["model-1", "model-2"],
  }, { now: () => SAVED_AT }, {
    id: "variant-provider",
    async generate(input) {
      seenModels.push(input.modelId);
      return { document: generateDemoPrototype(input), providerId: "provider-2" };
    },
  });
  const body = {
    idempotencyKey: "variant-model-2",
    intent: "Create an independent visual direction",
    kind: "web",
    scope: "prototype",
    anchor: { x: 800, y: 120 },
    contextRevisionId: "context-demo",
    artifactReferences: [],
    modelId: "model-2",
    variantBaseRevisionId: "artifact-revision-2",
  };
  const response = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(seenModels, ["model-2"]);
  assert.deepEqual(setup.savedRevisions[0]?.variant, {
    branchId: setup.savedRevisions[0]?.variant?.branchId,
    baseArtifactRevisionId: "artifact-revision-2",
    baseContentHash: hash(setup.document),
    modelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "model-2" },
  });
  assert.match(setup.savedRevisions[0]?.variant?.branchId ?? "", /^prototype-variant:/u);

  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-demo/generations",
    body: { ...body, modelId: "model-1" },
  })).statusCode, 409);
  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-demo/generations",
    body: { ...body, idempotencyKey: "variant-disabled", modelId: "model-3" },
  })).statusCode, 422);
  assert.deepEqual(seenModels, ["model-2"]);
});

test("HTML variants inherit their immutable base purpose while preserving explicit changes and replay identity", async () => {
  for (const scenario of [
    { base: "design", expected: "design" },
    { base: "prototype", expected: "prototype" },
    { expected: "prototype" },
    { base: "design", explicit: "prototype", expected: "prototype" },
    { base: "prototype", explicit: "design", expected: "design" },
  ] as const) {
    const document = generateDemoHtmlPrototype({ kind: "web", prototypeId: "artifact-1", intent: "Museum visit", now: SAVED_AT });
    if ("base" in scenario) document.purpose = scenario.base;
    else delete document.purpose;
    const setup = await durablePort({ document });
    const seen: Array<string | undefined> = [];
    const handler = createWorkspaceReadHandler(setup.product, {
      projectId: "project-demo", boardId: "board-demo", enabledModelIds: ["model-1"],
    }, { now: () => SAVED_AT }, { id: "purpose-variant-provider", async generate(input) {
      seen.push(input.purpose);
      assert.equal(input.referenceDocuments?.[0]?.document.kind, "html");
      assert.equal(input.referenceDocuments?.[0]?.document.prototypeId, "artifact-1");
      return { document: { ...generateDemoHtmlPrototype(input), purpose: input.purpose ?? "prototype" }, providerId: "model-1" };
    } });
    const body = { idempotencyKey: "purpose-variant", intent: "Create an independent direction", kind: "web", scope: "prototype",
      anchor: { x: 800, y: 120 }, contextRevisionId: "context-demo", artifactReferences: [], modelId: "model-1",
      variantBaseRevisionId: "artifact-revision-2", ...("explicit" in scenario ? { purpose: scenario.explicit } : {}) };
    const created = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body });
    assert.equal(created.statusCode, 201, JSON.stringify(created.body));
    assert.deepEqual(seen, [scenario.expected]);
    const saved = setup.savedRevisions[0]!;
    assert.equal(saved.document.kind === "html" && saved.document.purpose, scenario.expected);
    assert.equal(saved.variant?.baseArtifactRevisionId, "artifact-revision-2");
    assert.equal(saved.variant?.baseContentHash, hash(document));
    assert.deepEqual((await setup.product.getRevision("artifact-revision-2"))?.document, document);
    assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body })).statusCode, 201);
    assert.equal(seen.length, 1, "A retry must reuse the saved variant, not generate it again.");
    assert.equal(setup.savedRevisions.length, 1);
    const drift = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: {
      ...body, purpose: scenario.expected === "design" ? "prototype" : "design",
    } });
    assert.equal(drift.statusCode, 409);
    assert.equal(seen.length, 1);
  }
});

test("explicit reference scenarios use the normal durable draft path without calling a model", async () => {
  for (const referenceScenario of ["booking", "work-items"] as const) for (const kind of ["web", "mobile"] as const) {
    const setup = await durablePort();
    let calls = 0;
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, { now: () => SAVED_AT }, { id: "must-not-run", async generate() { calls++; throw new Error("model must not generate curated references"); } });
    const body = { idempotencyKey: `${referenceScenario}-${kind}`, intent: `Open ${referenceScenario} reference`, kind, referenceScenario, anchor: { x: 800, y: 120 }, contextRevisionId: "context-demo" };
    const response = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body });
    assert.equal(response.statusCode, 201);
    assert.equal(calls, 0);
    assert.equal(setup.savedRevisions.length, 1);
    const document = setup.savedRevisions[0]!.document;
    assert.equal(document.kind, "ui");
    if (document.kind !== "ui") throw new Error("expected UI");
    assert.equal(document.preset, kind);
    assert.equal(document.experience?.layout, "responsive");
    assert.equal(document.experience?.brief.originalPrompt, body.intent);
    assert.ok(document.experience?.brief.assumptions.includes(`Canvas reference scenario: ${referenceScenario}.`));
    assert.ok(setup.commands.some((command) => command.operations.some((operation) => operation.type === "createElement")));
    const receipt = response.body as { generation: { generationId: string; provider: string; referenceScenario: string } };
    assert.equal(receipt.generation.provider, "reference-example");
    assert.equal(receipt.generation.referenceScenario, referenceScenario);
    const replay = await handler({ method: "POST", path: "/api/projects/project-demo/generations", body });
    assert.equal(replay.statusCode, 201);
    assert.equal(setup.savedRevisions.length, 1);
    assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: { ...body, referenceScenario: referenceScenario === "booking" ? "work-items" : "booking" } })).statusCode, 409);
    assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: { ...body, kind: kind === "web" ? "mobile" : "web" } })).statusCode, 409);
    const status = await handler({ method: "GET", path: `/api/projects/project-demo/generations/${encodeURIComponent(receipt.generation.generationId)}` });
    assert.equal((status.body as { generation: { provider: string } }).generation.provider, "reference-example");
  }
});

test("reference scenarios reject unknown values, diagrams and model variants before generation", async () => {
  const setup = await durablePort();
  let calls = 0;
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, undefined, { id: "must-not-run", async generate() { calls++; throw new Error("invalid sample request"); } });
  const base = { idempotencyKey: "reference-invalid", intent: "Example", kind: "web", referenceScenario: "booking", anchor: { x: 0, y: 0 } };
  for (const fields of [{ referenceScenario: "unknown" }, { kind: "architecture" }, { modelId: "model" }, { modelId: "model", variantBaseRevisionId: "artifact-revision-2" }]) {
    assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: { ...base, ...fields } })).statusCode, 400);
  }
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/generations", body: { ...base, contextRevisionId: "stale" } })).statusCode, 409);
  assert.equal(calls, 0);
  assert.equal(setup.savedRevisions.length, 0);
});

test("old clients cannot save or Keep a newer experience by dropping its metadata", async () => {
  const current = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "artifact-1", now: board.createdAt });
  const legacy = structuredClone(current);
  delete legacy.experience;
  for (const page of Object.values(legacy.pages)) {
    delete page.state;
    for (const node of Object.values(page.nodes)) {
      delete node.presentation; delete node.visibleWhen;
      if (node.type === "button") delete node.action;
      if (node.type === "input") {
        delete node.label; delete node.inputType; delete node.fieldName; delete node.formId; delete node.required; delete node.helpText; delete node.options;
      }
    }
  }
  validatePrototypeArtifactDocument(legacy);
  for (const operation of ["save", "keep"]) {
    const setup = await durablePort({ document: current });
    const before = await setup.persistence.getLatestBoardSnapshot(board.id);
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: board.id }, { now: () => SAVED_AT });
    const response = await handler({ method: "POST", path: `/api/projects/project-demo/drafts/artifact-revision-2/${operation}`, body: { document: legacy } });
    assert.equal(response.statusCode, 409);
    assert.match(JSON.stringify(response.body), /prototype_experience_requires_current_client/);
    assert.deepEqual(await setup.persistence.getLatestBoardSnapshot(board.id), before);
    assert.equal(setup.getArtifact().currentRevisionId, "artifact-revision-2");
    assert.deepEqual(setup.revisions.get("artifact-revision-2")?.document, current);
    assert.equal(setup.revisions.get("artifact-revision-2")?.status, "draft");
    assert.equal(setup.savedRevisions.length, 0);
    assert.equal(setup.commands.length, 0);
  }
});

test("UI write capability protects new fields on legacy documents while permitting intentional current-client edits", async () => {
  const base = uiDocument();
  if (base.kind !== "ui") throw new Error("expected UI");
  const page = base.pages["page-1"]!;
  page.nodes["input"] = { id: "input", type: "input", parentId: "root", x: 24, y: 24, width: 300, height: 50, placeholder: "Query" };
  page.nodes["button"] = { id: "button", type: "button", parentId: "root", x: 24, y: 100, width: 300, height: 50, label: "Back" };
  if (page.nodes["root"]?.type !== "container") throw new Error("expected root");
  page.nodes["root"].childIds = ["input", "button"];
  const variants = ["presentation", "visibleWhen", "action", "state", "label", "inputType", "fieldName", "formId", "required", "helpText", "options"];
  for (const field of variants) for (const operation of ["save", "keep"] as const) {
    const current: UiPrototypeDocument = structuredClone(base);
    const currentPage = current.pages["page-1"]!;
    const input = currentPage.nodes["input"]!;
    if (input.type !== "input") throw new Error("expected input");
    if (field === "state") currentPage.state = "normal";
    else if (field === "presentation") input.presentation = { color: "#172033" };
    else if (field === "visibleWhen") input.visibleWhen = { key: "input", operator: "equals", value: "" };
    else if (field === "action") Object.assign(currentPage.nodes["button"]!, { action: { type: "back" } });
    else Object.assign(input, { [field]: field === "required" ? false : field === "options" ? [{ value: "one", label: "One" }] : field === "inputType" ? "text" : "Declared value", ...(field === "options" ? { inputType: "select" } : {}) });
    validatePrototypeArtifactDocument(current);
    const setup = await durablePort({ document: current });
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: board.id }, { now: () => SAVED_AT });
    const before = await setup.persistence.getLatestBoardSnapshot(board.id);
    const path = `/api/projects/project-demo/drafts/artifact-revision-2/${operation}`;
    const response = await handler({ method: "POST", path, body: { document: base } });
    assert.equal(response.statusCode, 409, `${field} ${operation}`);
    assert.match(JSON.stringify(response.body), /prototype_experience_requires_current_client/);
    assert.deepEqual(await setup.persistence.getLatestBoardSnapshot(board.id), before);
    assert.deepEqual(setup.revisions.get("artifact-revision-2")?.document, current);
    assert.equal(setup.revisions.get("artifact-revision-2")?.status, "draft");
    assert.equal(setup.savedRevisions.length, 0);
    const intentional = await handler({ method: "POST", path, body: { document: base, uiExperienceVersion: 1 } });
    assert.equal(intentional.statusCode, 200, `${field} ${operation} with current client`);
  }
});

test("experience capability is closed, while placement-only and document-free Keep remain compatible", async () => {
  const current = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "artifact-1", now: board.createdAt });
  const setup = await durablePort({ document: current });
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: board.id }, { now: () => SAVED_AT });
  for (const capability of [null, 0, 2, "1", true]) assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/save", body: { document: current, uiExperienceVersion: capability } })).statusCode, 400);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/save", body: { placement: { x: 150, y: 100, locked: false } } })).statusCode, 200);
  assert.equal((await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/keep" })).statusCode, 200);
  assert.deepEqual(setup.revisions.get("artifact-revision-2")?.document, current);
});

test("UI write capability checks both an older base and the current revision during replay", async () => {
  const legacy = uiDocument();
  if (legacy.kind !== "ui") throw new Error("expected UI");
  const semantic = structuredClone(legacy);
  semantic.pages["page-1"]!.state = "normal";
  for (const operation of ["save", "keep"]) for (const semanticAt of ["base", "current"]) {
    const current: UiPrototypeDocument = semanticAt === "current" ? semantic : legacy;
    const older: UiPrototypeDocument = semanticAt === "base" ? semantic : legacy;
    const setup = await durablePort({ document: current, olderDocument: older });
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: board.id }, { now: () => SAVED_AT });
    const response = await handler({ method: "POST", path: `/api/projects/project-demo/drafts/artifact-revision-1/${operation}`, body: { document: legacy } });
    assert.equal(response.statusCode, 409);
    assert.match(JSON.stringify(response.body), /prototype_experience_requires_current_client/);
    assert.equal(setup.getArtifact().currentRevisionId, "artifact-revision-2");
    assert.equal(setup.savedRevisions.length, 0);
    assert.deepEqual(setup.revisions.get("artifact-revision-2")?.document, current);
  }
});

test("workspace handler rejects missing or cross-project snapshots", async () => {
  const missing = port(undefined);
  const missingHandler = createWorkspaceReadHandler(missing, {
    projectId: "project-demo",
    boardId: "board-demo",
  });
  assert.equal((await missingHandler({ method: "GET", path: "/api/projects/project-demo/workspace" })).statusCode, 404);

  const crossProject = port({ ...snapshot, document: { ...board, projectId: "other-project" } });
  const crossProjectHandler = createWorkspaceReadHandler(crossProject, {
    projectId: "project-demo",
    boardId: "board-demo",
  });
  assert.equal((await crossProjectHandler({ method: "GET", path: "/api/projects/project-demo/workspace" })).statusCode, 404);
});

test("saving an unchanged document persists placement without creating an artifact revision", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT });

  const response = await handler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: {
      document: { ...setup.document, createdAt: "ignored", updatedAt: "ignored" },
      placement: { x: 310, y: 220, width: 480, height: 900, locked: true },
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(setup.savedRevisions.length, 0);
  assert.deepEqual(setup.commands[0]?.operations.map((operation) => operation.type), [
    "transformElements",
    "updateElementFields",
  ]);
  const latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.deepEqual(latest?.document.elements["prototype-1"]?.transform, {
    x: 310,
    y: 220,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
  });
  assert.deepEqual(latest?.document.elements["prototype-1"], {
    ...latest?.document.elements["prototype-1"],
    width: 480,
    height: 900,
    locked: true,
  });
  assert.equal((response.body as { draft: { revisionId: string } }).draft.revisionId, "artifact-revision-2");
});

test("saving edited content creates a child revision and pins the board to it", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT });

  const response = await handler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: { document: { ...setup.document, name: "Edited durable workspace" } },
  });

  assert.equal(response.statusCode, 200);
  const saved = setup.savedRevisions[0];
  assert.equal(saved?.revisionNumber, 3);
  assert.equal(saved?.parentRevisionId, "artifact-revision-2");
  assert.equal(saved?.document.updatedAt, SAVED_AT);
  assert.deepEqual(setup.commands[0]?.operations.map((operation) => operation.type), ["replaceArtifactRevision"]);
  const latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.equal(latest?.document.elements["prototype-1"]?.type === "ui"
    ? latest.document.elements["prototype-1"].artifactRevisionId
    : undefined, saved?.revisionId);
  assert.equal((response.body as { draft: { revisionId: string } }).draft.revisionId, saved?.revisionId);
});

test("artifact history returns the immutable revision chain and exact current head", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT });
  const saved = await handler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: { document: { ...setup.document, name: "Edited durable workspace" } },
  });
  assert.equal(saved.statusCode, 200);
  const savedRevisionId = (saved.body as { draft: { revisionId: string } }).draft.revisionId;

  const history = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions",
  });

  assert.equal(history.statusCode, 200);
  assert.equal((history.body as { schemaVersion: number }).schemaVersion, 1);
  assert.equal((history.body as { artifact: { currentRevisionId: string } }).artifact.currentRevisionId, savedRevisionId);
  assert.deepEqual((history.body as { revisions: PrototypeArtifactRevisionRecord[] }).revisions.map((item) => ({
    revisionId: item.revisionId,
    parentRevisionId: item.parentRevisionId,
    revisionNumber: item.revisionNumber,
  })), [
    { revisionId: "artifact-revision-2", parentRevisionId: undefined, revisionNumber: 2 },
    { revisionId: savedRevisionId, parentRevisionId: "artifact-revision-2", revisionNumber: 3 },
  ]);
  assert.equal((await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/missing/revisions",
  })).statusCode, 404);
});

test("legacy Restore preserves exact historical content for one placement and replays without writes", async () => {
  const sourceDocument = { ...uiDocument(), name: "Original durable workspace", updatedAt: board.createdAt };
  const setup = await durablePort({ olderDocument: sourceDocument });
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
    actorId: "human-restorer",
  }, { now: () => SAVED_AT });
  const request = {
    method: "POST",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-1/restore",
    body: { expectedCurrentRevisionId: "artifact-revision-2" },
  };

  const restored = await handler(request);
  const replayed = await handler(request);

  assert.equal(restored.statusCode, 200);
  assert.equal(replayed.statusCode, 200);
  assert.equal((replayed.body as { replayed: boolean }).replayed, true);
  assert.equal(setup.savedRevisions.length, 1);
  assert.equal(setup.commands.length, 1);
  const appended = setup.savedRevisions[0]!;
  assert.equal(appended.revisionNumber, 3);
  assert.equal(appended.parentRevisionId, "artifact-revision-2");
  assert.equal(appended.restoredFromRevisionId, "artifact-revision-1");
  assert.equal(appended.status, "kept");
  assert.equal(appended.createdBy, "human-restorer");
  assert.equal(appended.createdAt, SAVED_AT);
  assert.equal(appended.contentHash, hash(sourceDocument));
  assert.deepEqual(appended.document, sourceDocument);
  assert.deepEqual(setup.commands[0]?.operations.map((operation) => operation.type), [
    "replaceArtifactRevision",
  ]);
  const latest = await setup.persistence.getLatestBoardSnapshot("board-demo");
  assert.equal(latest?.boardSequence, 5);
  assert.deepEqual(["prototype-1"].map((elementId) => {
    const element = latest?.document.elements[elementId];
    return element?.type === "ui" ? element.artifactRevisionId : undefined;
  }), [appended.revisionId]);
  assert.equal((restored.body as { artifact: { currentRevisionId: string } }).artifact.currentRevisionId, appended.revisionId);
  assert.deepEqual((restored.body as { revisions: PrototypeArtifactRevisionRecord[] }).revisions.map((item) => ({
    revisionNumber: item.revisionNumber,
    parentRevisionId: item.parentRevisionId,
    restoredFromRevisionId: item.restoredFromRevisionId,
  })), [
    { revisionNumber: 1, parentRevisionId: undefined, restoredFromRevisionId: undefined },
    { revisionNumber: 2, parentRevisionId: "artifact-revision-1", restoredFromRevisionId: undefined },
    { revisionNumber: 3, parentRevisionId: "artifact-revision-2", restoredFromRevisionId: "artifact-revision-1" },
  ]);
});

test("legacy writes refuse multi-placement and historical-pin Boards without side effects", async () => {
  for (const options of [{ placementCount: 2 as const }, { currentRevisionId: "artifact-revision-1" }]) {
    const setup = await durablePort({ ...options, olderDocument: { ...uiDocument(), name: "Historical" } });
    const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
    const response = await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/save", body: { document: { ...setup.document, name: "Unsafe legacy fanout" } } });
    assert.equal(response.statusCode, 409);
    assert.equal(setup.savedRevisions.length, 0); assert.equal(setup.commands.length, 0);
  }
});

test("Restore rejects malformed, stale, current, unplaced, cross-scope, and Board-conflicting requests", async () => {
  const sourceDocument = { ...uiDocument(), name: "Original durable workspace", updatedAt: board.createdAt };
  const setup = await durablePort({ olderDocument: sourceDocument });
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const path = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-1/restore";
  assert.equal((await handler({ method: "POST", path, body: { expectedCurrentRevisionId: "artifact-revision-2", extra: true } })).statusCode, 400);
  assert.equal((await handler({ method: "POST", path, body: { expectedCurrentRevisionId: "artifact-revision-1" } })).statusCode, 409);
  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/restore",
    body: { expectedCurrentRevisionId: "artifact-revision-2" },
  })).statusCode, 409);

  setup.revisions.set("cross-project-revision", {
    ...setup.revisions.get("artifact-revision-1")!,
    revisionId: "cross-project-revision",
    projectId: "other-project",
  });
  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/cross-project-revision/restore",
    body: { expectedCurrentRevisionId: "artifact-revision-2" },
  })).statusCode, 404);

  const unplaced = await durablePort({ olderDocument: sourceDocument, placementCount: 0 });
  assert.equal((await createWorkspaceReadHandler(unplaced.product, { projectId: "project-demo", boardId: "board-demo" })({
    method: "POST",
    path,
    body: { expectedCurrentRevisionId: "artifact-revision-2" },
  })).statusCode, 409);

  const conflicted = await durablePort({ olderDocument: sourceDocument, conflict: true });
  const conflict = await createWorkspaceReadHandler(conflicted.product, { projectId: "project-demo", boardId: "board-demo" })({
    method: "POST",
    path,
    body: { expectedCurrentRevisionId: "artifact-revision-2" },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.body as { rejection: { code: string } }).rejection.code, "artifact_restore_conflict");
  assert.equal(conflicted.savedRevisions.length, 0);
  assert.equal(conflicted.getArtifact().currentRevisionId, "artifact-revision-2");
});

test("replaying an acknowledged content save returns the current revision without another write", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
  }, { now: () => SAVED_AT });
  const request = {
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: { document: { ...setup.document, name: "Idempotent durable edit" } },
  };

  const saved = await handler(request);
  const replayed = await handler(request);

  assert.equal(saved.statusCode, 200);
  assert.equal(replayed.statusCode, 200);
  assert.equal(setup.savedRevisions.length, 1);
  assert.equal(setup.commands.length, 1);
  assert.equal(
    (replayed.body as { draft: { revisionId: string } }).draft.revisionId,
    (saved.body as { draft: { revisionId: string } }).draft.revisionId,
  );
});

test("saving rejects invalid placement dimensions, stale revisions, and board conflicts", async () => {
  const invalid = await durablePort();
  const invalidHandler = createWorkspaceReadHandler(invalid.product, { projectId: "project-demo", boardId: "board-demo" });
  assert.equal((await invalidHandler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: { placement: { x: 1, y: 2, width: "wide", locked: false } },
  })).statusCode, 400);

  const stale = await durablePort({ currentRevisionId: "artifact-revision-3" });
  const staleHandler = createWorkspaceReadHandler(stale.product, { projectId: "project-demo", boardId: "board-demo" });
  assert.equal((await staleHandler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: { placement: { x: 1, y: 2, locked: false } },
  })).statusCode, 409);
  assert.equal(stale.commands.length, 0);

  const conflicted = await durablePort({ conflict: true });
  const conflictHandler = createWorkspaceReadHandler(conflicted.product, { projectId: "project-demo", boardId: "board-demo" });
  const conflict = await conflictHandler({
    method: "POST",
    path: "/api/projects/project-demo/drafts/artifact-revision-2/save",
    body: {
      document: { ...conflicted.document, name: "Must roll back with the Board conflict" },
      placement: { x: 400, y: 250, locked: false },
    },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.body as { rejection: { code: string } }).rejection.code, "draft_save_conflict");
  assert.equal(conflicted.savedRevisions.length, 0);
});

test("UI HTML and React ZIP exports are deterministic protected bytes with exact provenance", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const basePath = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export";
  const firstHtml = await handler({ method: "GET", path: `${basePath}.html` });
  const secondHtml = await handler({ method: "GET", path: `${basePath}.html` });
  const zip = await handler({ method: "GET", path: `${basePath}.zip` });

  assert.equal(firstHtml.statusCode, 200);
  assert.ok(Buffer.isBuffer(firstHtml.body));
  assert.deepEqual(firstHtml.body, secondHtml.body);
  assert.match(firstHtml.body.toString("utf8"), /^<!doctype html>/u);
  assert.equal(firstHtml.headers?.["cache-control"], "private, no-store");
  assert.equal(firstHtml.headers?.["content-type"], "text/html; charset=utf-8");
  assert.equal(firstHtml.headers?.["content-disposition"], "inline; filename=\"durable-workspace.html\"");
  assert.match(firstHtml.headers?.["content-security-policy"] ?? "", /sandbox allow-scripts/u);
  assert.doesNotMatch(firstHtml.headers?.["content-security-policy"] ?? "", /allow-same-origin/u);
  assert.match(firstHtml.headers?.["x-canvas-content-hash"] ?? "", /^sha256:[a-f0-9]{64}$/u);
  assert.match(firstHtml.headers?.["x-canvas-source-content-hash"] ?? "", /^sha256:[a-f0-9]{64}$/u);
  assert.equal(firstHtml.headers?.["x-canvas-builder-version"], UI_DELIVERABLE_BUILDER_VERSION);
  assert.equal(firstHtml.headers?.["x-canvas-size-bytes"], String(firstHtml.body.length));

  assert.equal(zip.statusCode, 200);
  assert.ok(Buffer.isBuffer(zip.body));
  assert.equal(zip.body.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.headers?.["content-type"], "application/zip");
  assert.equal(zip.headers?.["content-disposition"], "attachment; filename=\"durable-workspace-react.zip\"");
  assert.equal(zip.headers?.["cache-control"], "private, no-store");
});

test("native HTML Apps save source files, reopen in workspace, and export with isolation and provenance", async () => {
  const document = generateDemoHtmlPrototype({ kind: "web", prototypeId: "artifact-1", intent: "Native studio", now: SAVED_AT });
  const setup = await durablePort({ document });
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, { now: () => SAVED_AT });
  const changed = structuredClone(document);
  changed.files[0]!.content += "\n<!-- user source edit -->\n";
  const saved = await handler({ method: "POST", path: "/api/projects/project-demo/drafts/artifact-revision-2/save", body: { document: changed } });
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
  const latest = setup.getArtifact().currentRevisionId;
  const recovered = await handler({ method: "GET", path: `/api/projects/project-demo/artifacts/artifact-1/revisions/${latest}` });
  assert.equal(recovered.statusCode, 200);
  assert.deepEqual((recovered.body as { revision: PrototypeArtifactRevisionRecord }).revision.document, changed);
  const workspace = await handler({ method: "GET", path: "/api/projects/project-demo/workspace" });
  assert.equal(workspace.statusCode, 200);
  assert.match(JSON.stringify(workspace.body), /user source edit/u);
  const html = await handler({ method: "GET", path: `/api/projects/project-demo/artifacts/artifact-1/revisions/${latest}/export.html` });
  assert.equal(html.statusCode, 200, JSON.stringify(html.body));
  assert.ok(Buffer.isBuffer(html.body));
  assert.match(html.body.toString("utf8"), /canvas-html-app/u);
  assert.match(html.headers?.["content-security-policy"] ?? "", /sandbox allow-scripts/u);
  assert.doesNotMatch(html.headers?.["content-security-policy"] ?? "", /allow-same-origin/u);
  const zip = await handler({ method: "GET", path: `/api/projects/project-demo/artifacts/artifact-1/revisions/${latest}/export.zip` });
  assert.equal(zip.statusCode, 200);
  assert.match(zip.headers?.["content-disposition"] ?? "", /-source\.zip/u);
  assert.equal(zip.headers?.["x-canvas-source-content-hash"], html.headers?.["x-canvas-source-content-hash"]);
  const office = await handler({ method: "GET", path: `/api/projects/project-demo/artifacts/artifact-1/revisions/${latest}/export.pptx` });
  assert.equal(office.statusCode, 422, "Native HTML must not claim an editable node-based Office export");
});

test("UI PPTX export is deterministic editable OOXML with protected paged metadata", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const path = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.pptx";
  const first = await handler({ method: "GET", path });
  const second = await handler({ method: "GET", path });

  assert.equal(first.statusCode, 200);
  assert.ok(Buffer.isBuffer(first.body));
  assert.deepEqual(first.body, second.body);
  assert.equal(first.body.readUInt32LE(0), 0x04034b50);
  assert.equal(first.headers?.["content-type"], "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(first.headers?.["content-disposition"], "attachment; filename=\"durable-workspace.pptx\"");
  assert.equal(first.headers?.["cache-control"], "private, no-store");
  assert.equal(first.headers?.["x-content-type-options"], "nosniff");
  assert.equal(first.headers?.["x-canvas-builder-version"], "canvas-ui-pptx@1");
  assert.equal(first.headers?.["x-canvas-page-count"], "1");
  if (setup.document.kind !== "ui") throw new Error("Expected UI document");
  const page = setup.document.pages[setup.document.pageOrder[0]!]!;
  assert.equal(first.headers?.["x-canvas-width-px"], String(page.width));
  assert.equal(first.headers?.["x-canvas-height-px"], String(page.height));
  assert.equal(first.headers?.["x-canvas-size-bytes"], String(first.body.length));
  assert.equal(first.headers?.["x-canvas-content-hash"], `sha256:${createHash("sha256").update(first.body).digest("hex")}`);
});

test("UI DOCX export is deterministic editable OOXML with protected source-page metadata", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const path = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.docx";
  const first = await handler({ method: "GET", path });
  const second = await handler({ method: "GET", path });

  assert.equal(first.statusCode, 200);
  assert.ok(Buffer.isBuffer(first.body));
  assert.deepEqual(first.body, second.body);
  assert.equal(first.body.readUInt32LE(0), 0x04034b50);
  assert.equal(first.headers?.["content-type"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(first.headers?.["content-disposition"], "attachment; filename=\"durable-workspace.docx\"");
  assert.equal(first.headers?.["cache-control"], "private, no-store");
  assert.equal(first.headers?.["x-content-type-options"], "nosniff");
  assert.equal(first.headers?.["x-canvas-builder-version"], "canvas-ui-docx@1");
  assert.equal(first.headers?.["x-canvas-source-page-count"], "1");
  assert.equal(first.headers?.["x-canvas-page-count"], undefined);
  if (setup.document.kind !== "ui") throw new Error("Expected UI document");
  const page = setup.document.pages[setup.document.pageOrder[0]!]!;
  assert.equal(first.headers?.["x-canvas-width-px"], String(page.width));
  assert.equal(first.headers?.["x-canvas-height-px"], String(page.height));
  assert.equal(first.headers?.["x-canvas-size-bytes"], String(first.body.length));
  assert.equal(first.headers?.["x-canvas-content-hash"], `sha256:${createHash("sha256").update(first.body).digest("hex")}`);
});

test("UI XLSX export is deterministic formula-bearing OOXML with protected workbook metadata", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const path = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.xlsx";
  const first = await handler({ method: "GET", path });
  const second = await handler({ method: "GET", path });

  assert.equal(first.statusCode, 200);
  assert.ok(Buffer.isBuffer(first.body));
  assert.deepEqual(first.body, second.body);
  assert.equal(first.body.readUInt32LE(0), 0x04034b50);
  assert.equal(first.headers?.["content-type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(first.headers?.["content-disposition"], "attachment; filename=\"durable-workspace.xlsx\"");
  assert.equal(first.headers?.["cache-control"], "private, no-store");
  assert.equal(first.headers?.["x-content-type-options"], "nosniff");
  assert.equal(first.headers?.["x-canvas-builder-version"], "canvas-ui-xlsx@1");
  assert.equal(first.headers?.["x-canvas-source-page-count"], "1");
  assert.equal(first.headers?.["x-canvas-worksheet-count"], "3");
  assert.equal(first.headers?.["x-canvas-page-count"], undefined);
  if (setup.document.kind !== "ui") throw new Error("Expected UI document");
  const page = setup.document.pages[setup.document.pageOrder[0]!]!;
  assert.equal(first.headers?.["x-canvas-width-px"], String(page.width));
  assert.equal(first.headers?.["x-canvas-height-px"], String(page.height));
  assert.equal(first.headers?.["x-canvas-size-bytes"], String(first.body.length));
  assert.equal(first.headers?.["x-canvas-content-hash"], `sha256:${createHash("sha256").update(first.body).digest("hex")}`);
});

test("UI PNG contact sheet and multi-page PDF use the isolated renderer with exact metadata", async () => {
  const setup = await durablePort();
  const calls: string[] = [];
  const renderer: UiDeliverableRenderer = {
    async render(input) {
      calls.push(`${input.format}:${input.document.pageCount}:${input.document.htmlContentHash}`);
      const bytes = input.format === "png"
        ? Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
        : Buffer.from("%PDF-1.7\n%%EOF\n");
      return {
        bytes,
        contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        mediaType: input.format === "png" ? "image/png" : "application/pdf",
        rendererVersion: "canvas-playwright-renderer@1",
        pageCount: input.document.pageCount,
        widthPx: 1_504,
        heightPx: 3_326,
      };
    },
  };
  const handler = createWorkspaceReadHandler(
    setup.product,
    { projectId: "project-demo", boardId: "board-demo" },
    undefined,
    undefined,
    renderer,
  );
  const basePath = "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export";
  const png = await handler({ method: "GET", path: `${basePath}.png` });
  const pdf = await handler({ method: "GET", path: `${basePath}.pdf` });

  assert.equal(png.statusCode, 200);
  assert.equal(png.headers?.["content-type"], "image/png");
  assert.equal(png.headers?.["content-disposition"], "attachment; filename=\"durable-workspace.png\"");
  assert.equal(png.headers?.["x-canvas-page-count"], "1");
  assert.equal(png.headers?.["x-canvas-builder-version"], "canvas-playwright-renderer@1");
  assert.match(png.headers?.["x-canvas-render-document-hash"] ?? "", /^sha256:[a-f0-9]{64}$/u);
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers?.["content-type"], "application/pdf");
  assert.equal(pdf.headers?.["content-disposition"], "attachment; filename=\"durable-workspace.pdf\"");
  assert.equal(calls.length, 2);
  assert.match(calls[0] ?? "", /^png:1:sha256:/u);
  assert.match(calls[1] ?? "", /^pdf:1:sha256:/u);
});

test("UI rendered exports fail visibly when the isolated renderer is unavailable", async () => {
  const setup = await durablePort();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const response = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.pdf",
  });
  assert.equal(response.statusCode, 503);
  assert.equal((response.body as { rejection: { code: string } }).rejection.code, "ui_renderer_unavailable");
});

test("HTML, ZIP, PPTX, DOCX, and XLSX export fail closed for non-UI revisions", async () => {
  const document = generateDemoPrototype({ kind: "diagram", prototypeId: "artifact-1", intent: "Architecture", now: SAVED_AT });
  const setup = await durablePort({ document });
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const response = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.html",
  });
  assert.equal(response.statusCode, 422);
  assert.equal((response.body as { rejection: { code: string } }).rejection.code, "artifact_not_exportable");
  const pptx = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.pptx",
  });
  assert.equal(pptx.statusCode, 422);
  assert.equal((pptx.body as { rejection: { code: string } }).rejection.code, "artifact_not_exportable");
  const docx = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.docx",
  });
  assert.equal(docx.statusCode, 422);
  assert.equal((docx.body as { rejection: { code: string } }).rejection.code, "artifact_not_exportable");
  const xlsx = await handler({
    method: "GET",
    path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.xlsx",
  });
  assert.equal(xlsx.statusCode, 422);
  assert.equal((xlsx.body as { rejection: { code: string } }).rejection.code, "artifact_not_exportable");
});

test("Diagram PNG export reports missing renderer instead of silently omitting all labels", async () => {
  const document = generateDemoPrototype({ kind: "diagram", prototypeId: "artifact-1", intent: "Architecture", now: SAVED_AT });
  const setup = await durablePort({ document });
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" });
  const response = await handler({ method: "GET", path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.png" });
  assert.equal(response.statusCode, 503);
  assert.equal((response.body as { rejection: { code: string } }).rejection.code, "diagram_renderer_unavailable");
});

test("Diagram SVG and PNG exports preserve Unicode and CJK titles in filenames", async () => {
  const baseDiagram = generateDemoPrototype({ kind: "diagram", prototypeId: "artifact-1", intent: "Sequence", now: SAVED_AT });
  const document = { ...baseDiagram, name: "订单支付时序图" };
  const setup = await durablePort({ document });
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const handler = createWorkspaceReadHandler(
    setup.product,
    { projectId: "project-demo", boardId: "board-demo" },
    undefined,
    undefined,
    {
      render: async () => { throw new Error("unexpected UI render"); },
      renderDiagram: async ({ document: renderDoc }) => ({
        bytes: pngBytes,
        contentHash: `sha256:${createHash("sha256").update(pngBytes).digest("hex")}`,
        mediaType: "image/png",
        rendererVersion: "canvas-playwright-renderer@1",
        pageCount: 1,
        widthPx: renderDoc.widthPx,
        heightPx: renderDoc.heightPx,
      }),
    },
  );
  const svg = await handler({ method: "GET", path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.svg" });
  assert.equal(svg.statusCode, 200);
  assert.equal((svg.body as { filename: string }).filename, "订单支付时序图.svg");

  const png = await handler({ method: "GET", path: "/api/projects/project-demo/artifacts/artifact-1/revisions/artifact-revision-2/export.png" });
  assert.equal(png.statusCode, 200);
  assert.equal((png.body as { filename: string }).filename, "订单支付时序图.png");
});

test("Generation forwards trusted progress and user interaction before saving the draft", async () => {
  const setup = await durablePort();
  const controller = new AbortController();
  const progress: PrototypeGenerationProgress = {
    steps: [{ id: "research", label: "Research the requested app", status: "complete" }],
    sources: [{ title: "Source", url: "https://example.com/research" }],
  };
  const observed: PrototypeGenerationProgress[] = [];
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, { now: () => SAVED_AT }, {
    id: "github-copilot",
    async generate(input) {
      assert.equal(input.signal, controller.signal);
      assert.deepEqual(await input.onInteraction?.({ kind: "question", question: "Which platform?" }), { kind: "answer", answer: "Web", wasFreeform: true });
      input.onProgress?.(progress);
      return { document: generateDemoPrototype(input), providerId: "github-copilot", progress };
    },
  });
  const request = {
    method: "POST", path: "/api/projects/project-demo/generations",
    body: { idempotencyKey: "copilot-progress", intent: "Research and build an app", kind: "web", scope: "project", anchor: { x: 800, y: 120 } },
  };
  const response = await handler(request, undefined, controller.signal, (event) => observed.push(event), async (question) => {
    assert.equal(question.kind, "question");
    return { kind: "answer", answer: "Web", wasFreeform: true };
  });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(observed, [progress]);
  const generation = (response.body as { generation: { generationId: string; progress: PrototypeGenerationProgress } }).generation;
  assert.deepEqual(generation.progress, progress);
  assert.equal(setup.savedRevisions.length, 1);
  const reloaded = await handler({ method: "GET", path: `/api/projects/project-demo/generations/${generation.generationId}/drafts` });
  assert.equal(reloaded.statusCode, 200);
  assert.equal((reloaded.body as { drafts: unknown[] }).drafts.length, 1);
  const replay = await handler({ ...request, onProgress: "untrusted" }, undefined, controller.signal, (event) => observed.push(event));
  assert.equal(replay.statusCode, 201);
  assert.deepEqual(observed, [progress]);
  assert.equal(setup.savedRevisions.length, 1);
  const invalid = await handler({ ...request, body: { ...request.body, onProgress: "untrusted" } });
  assert.equal(invalid.statusCode, 400);
  assert.equal((await handler({ ...request, body: { ...request.body, onInteraction: "untrusted" } })).statusCode, 400);
});

test("Generation cannot save a provider result after cancellation", async () => {
  const setup = await durablePort();
  const controller = new AbortController();
  const handler = createWorkspaceReadHandler(setup.product, { projectId: "project-demo", boardId: "board-demo" }, { now: () => SAVED_AT }, {
    id: "github-copilot",
    async generate(input) {
      assert.equal(input.signal, controller.signal);
      controller.abort(new Error("Client disconnected"));
      return { document: generateDemoPrototype(input), providerId: "github-copilot" };
    },
  });
  const response = await handler({
    method: "POST", path: "/api/projects/project-demo/generations",
    body: { idempotencyKey: "cancelled-copilot", intent: "Research and build an app", kind: "web", scope: "project", anchor: { x: 800, y: 120 } },
  }, undefined, controller.signal);
  assert.equal(response.statusCode, 499);
  assert.deepEqual(setup.savedRevisions, []);
  assert.deepEqual(setup.commands, []);
  assert.equal((await setup.persistence.getLatestBoardSnapshot("board-demo"))?.boardSequence, 4);
});

test("Generation fails fast with 409 generation_variant_kind_conflict before invoking provider on incompatible variant base", async () => {
  const diagramBase = generateDemoPrototype({ kind: "diagram", prototypeId: "artifact-1", intent: "Flowchart", now: SAVED_AT });
  const setup = await durablePort({ document: diagramBase, placementCount: 0 });
  let providerCalls = 0;
  const handler = createWorkspaceReadHandler(setup.product, {
    projectId: "project-demo",
    boardId: "board-demo",
    enabledModelIds: ["model-1"],
  }, { now: () => SAVED_AT }, {
    id: "github-copilot",
    async generate() {
      providerCalls++;
      throw new Error("Provider must not be invoked when variantBaseRevisionId is incompatible");
    },
  });
  const response = await handler({
    method: "POST",
    path: "/api/projects/project-demo/generations",
    body: {
      idempotencyKey: "incompatible-variant",
      intent: "Create a web app variant",
      kind: "web",
      scope: "prototype",
      anchor: { x: 400, y: 200 },
      modelId: "model-1",
      variantBaseRevisionId: "artifact-revision-2",
    },
  });
  assert.equal(response.statusCode, 409);
  assert.equal((response.body as { rejection: { code: string } }).rejection.code, "generation_variant_kind_conflict");
  assert.equal(providerCalls, 0);
});
