import { createHash } from "node:crypto";
import { BoardService } from "../packages/board-service/src/index.js";
import type { BoardDocument } from "../packages/board-schema/src/index.js";
import { InMemoryPersistenceAdapter } from "../packages/persistence-ports/src/index.js";
import type { ProjectContextRevision } from "../packages/project-context/src/index.js";
import { validatePrototypeArtifactRecord, validatePrototypeArtifactRevisionRecord, type PrototypeArtifactRecord, type PrototypeArtifactRevisionRecord } from "../packages/prototype-artifacts/src/index.js";
import { createWorkspaceReadHandler, type WorkspaceProductPort } from "../packages/product-runtime/src/workspace-handler.js";
import type { PrototypeGenerationProvider } from "../packages/product-runtime/src/prototype-generation-provider.js";
import type { ApiHandler } from "../apps/product/src/server/app.js";
import { createBrowserRunnerServer } from "../apps/browser-runner/src/server.js";
import { PlaywrightBrowserSessionManager } from "../apps/browser-runner/src/session-manager.js";
import { PlaywrightUiRenderer } from "../apps/browser-runner/src/ui-renderer.js";
import { HttpUiDeliverableRenderer, type UiDeliverableRenderer } from "../packages/product-runtime/src/ui-deliverable-renderer.js";
import { resolveChromium } from "./a24-acceptance/cdp.js";

/** Real isolated Chromium renderer behind the same authenticated HTTP boundary as production. */
export async function createCopilotLiveRenderer() {
  const externalUrl = process.env.CANVAS_COPILOT_TEST_RENDERER_URL;
  if (externalUrl !== undefined) {
    const token = process.env.CANVAS_COPILOT_TEST_RENDERER_TOKEN;
    if (!token) throw new Error("An explicit renderer acceptance token is required.");
    return { renderer: new HttpUiDeliverableRenderer({ baseUrl: externalUrl, timeoutMs: 60_000, tokenFile: "in-memory-acceptance-token", readToken: async () => token }), configuration: { baseUrl: externalUrl, token }, close: async () => undefined };
  }
  const token = crypto.randomUUID();
  const renderer = new PlaywrightUiRenderer({ maximumConcurrentRenders: 1, executablePath: resolveChromium() });
  const manager = new PlaywrightBrowserSessionManager({ maximumSessions: 1, executablePath: resolveChromium(), allowPrivateNetwork: false });
  const server = createBrowserRunnerServer({ token, manager, renderer });
  const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
  return {
    renderer: new HttpUiDeliverableRenderer({ baseUrl, timeoutMs: 60_000, tokenFile: "in-memory-acceptance-token", readToken: async () => token }),
    configuration: { baseUrl, token },
    close: () => server.close(),
  };
}

/** Local acceptance fixture: real workspace handler and board commits; no production OAuth or database. */
export async function createCopilotLiveWorkspace(provider: PrototypeGenerationProvider, renderer?: UiDeliverableRenderer) {
  const now = new Date().toISOString();
  const board: BoardDocument = {
    id: "board-demo", projectId: "project-demo", schemaVersion: 1, boardRevision: 0,
    contextRevisionId: "context-demo", elements: {}, orderByParent: { root: [] }, createdAt: now, updatedAt: now,
  };
  const context: ProjectContextRevision = {
    id: "context-demo", projectId: board.projectId, revisionNumber: 1,
    projectGoals: ["Generate an editable diagram grounded in the user's request and verified sources."],
    targetAudiences: ["Product teams"], brandVoice: ["Clear and factual"], semanticRationale: [], forbiddenPatterns: [],
    accessibilityPolicy: { minimumContrastRatio: 4.5, requireKeyboardNavigation: true, respectReducedMotion: true, minimumTargetSizePx: 44, requireAltText: true },
    createdBy: "copilot-live-browser", createdAt: now,
  };
  const persistence = new InMemoryPersistenceAdapter();
  await persistence.saveBoardSnapshot({
    snapshotId: "copilot-live-initial", boardId: board.id, boardSequence: 0, document: board,
    contentHash: createHash("sha256").update(JSON.stringify(board)).digest("hex"), createdAt: now, verified: true,
  });
  const boardService = new BoardService(persistence);
  const artifacts = new Map<string, PrototypeArtifactRecord>();
  const revisions = new Map<string, PrototypeArtifactRevisionRecord>();
  const port: WorkspaceProductPort = {
    getLatestBoardSnapshot: (boardId) => persistence.getLatestBoardSnapshot(boardId),
    async getProjectContextRevision(projectId, revisionId) {
      return projectId === board.projectId && revisionId === context.id ? structuredClone(context) : undefined;
    },
    async getArtifact(artifactId) { return structuredClone(artifacts.get(artifactId)); },
    async getRevision(revisionId) { return structuredClone(revisions.get(revisionId)); },
    async listArtifactRevisions(artifactId) {
      return [...revisions.values()].filter((revision) => revision.artifactId === artifactId).map((revision) => structuredClone(revision));
    },
    async commitDraftSave(input) {
      if (input.revision !== undefined) {
        validatePrototypeArtifactRecord(input.revision.artifact);
        validatePrototypeArtifactRevisionRecord(input.revision.revision);
      }
      const result = input.board === undefined ? undefined : await boardService.applyCommand(input.board.command, input.board.context);
      if (result?.status === "conflict") return result;
      if (input.revision !== undefined) {
        artifacts.set(input.revision.artifact.artifactId, structuredClone(input.revision.artifact));
        revisions.set(input.revision.revision.revisionId, structuredClone(input.revision.revision));
      }
      return result;
    },
    async markRevisionKept(artifactId, revisionId) {
      const revision = revisions.get(revisionId);
      if (revision?.artifactId !== artifactId) throw new Error("Local fixture revision was not found.");
      const kept = { ...revision, status: "kept" as const };
      revisions.set(revisionId, kept);
      return structuredClone(kept);
    },
    async discardDraft(artifactId, _revisionId, deletedAt) {
      const artifact = artifacts.get(artifactId);
      if (artifact === undefined) throw new Error("Local fixture artifact was not found.");
      const discarded = { ...artifact, deletedAt };
      artifacts.set(artifactId, discarded);
      return structuredClone(discarded);
    },
    applyCommand: (command, requestContext) => boardService.applyCommand(command, requestContext),
  };
  const workspace = createWorkspaceReadHandler(port, {
    projectId: board.projectId, boardId: board.id, tenantId: "copilot-live-fixture", actorId: context.createdBy,
  }, undefined, provider, renderer);
  const handler: ApiHandler = async (raw, identity, signal, onProgress, onInteraction) => {
    if (typeof raw === "object" && raw !== null && "method" in raw && raw.method === "GET" && "path" in raw && raw.path === "/api/projects/project-demo/context") {
      return { statusCode: 200, body: { context: structuredClone(context) } };
    }
    return workspace(raw, identity, signal, onProgress, onInteraction);
  };
  return {
    handler,
    async readBack() {
      const response = await workspace({ method: "GET", path: "/api/projects/project-demo/workspace" });
      if (response.statusCode !== 200) throw new Error("Saved local fixture workspace could not be read back.");
      return {
        persistence: "isolated in-memory fixture", workspace: response.body,
        snapshot: await persistence.getLatestBoardSnapshot(board.id),
        artifacts: structuredClone([...artifacts.values()]), revisions: structuredClone([...revisions.values()]),
      };
    },
  };
}
