import { createHash, randomUUID } from "node:crypto";

import type { AgentAttempt, AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import { AgentLifecycleService, type AgentProviderPort, type DurableTaskAttempt } from "@societas/agent-lifecycle";
import type { AgentModelPolicy, CuratedModel, RecipeBudgets } from "@societas/agent-lifecycle-contracts";
import {
  AgentOrchestrator,
  createDefaultAgentRunPlan,
  createInitialAgentRunObservation,
  DEFAULT_AGENT_RUN_PHASES,
} from "@societas/agent-runtime";
import {
  decodeAgentLifecycleRequest,
  handleAgentLifecycleRequest,
  type AgentLifecycleTransportFacade,
  type AgentLifecycleTrustedDeps,
  type DecodedAgentLifecycleRequest,
} from "@societas/agent-lifecycle-transport";
import { AgentLifecycleWorker, type WorkerClock } from "@societas/agent-lifecycle-worker";
import { BoardService } from "@societas/board-service";
import type { BoardDocument, ISODateTime } from "@societas/board-schema";
import { handleCandidateApplyRequest } from "@societas/candidate-apply-transport";
import { handleCandidatePreviewRequest } from "@societas/candidate-preview-transport";
import type { OutboxEventDraft } from "@societas/persistence-ports";
import { createPresenceRequestHandler } from "@societas/presence-transport";
import {
  bindSqlClientToTransaction,
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresAgentLifecycleFacade,
  PostgresAgentOrchestrationStore,
  PostgresA26BlobStore,
  PostgresCanvasCommentStore,
  PostgresCanvasStore,
  PostgresCandidateApplyFacade,
  PostgresCandidatePreviewFacade,
  PostgresImageArtifactStore,
  PostgresPersistenceAdapter,
  PostgresProjectApiTokenStore,
  PostgresProjectContextSaveFacade,
  PostgresProjectContextStore,
  PostgresProjectMembershipStore,
  PostgresProjectShareLinkStore,
  PostgresProjectWebhookStore,
  PostgresPrototypeArtifactStore,
  PostgresEditableArtifactStore,
  PostgresPrototypeDraftSaveFacade,
  PostgresPlacementMutationFacade,
  PostgresArtifactMutationFacade,
  PostgresArtifactLibraryReader,
  PostgresArtifactResourceStore,
  PostgresArtifactDraftStore,
  PostgresNativeExportStore,
  NativeExportStoreError,
  type NativeExportActor,
  type ArtifactResourceStoreOptions,
  type CandidateApplyNativeOptions,
  ArtifactLibraryReadError,
  ArtifactResourceStoreError,
  WorkflowRunStoreError,
  PlacementMutationError,
  PostgresResearchSourceStore,
  PostgresResearchFolderStore,
  PostgresWorkflowGraphStore,
  PostgresWorkflowBranchDecisionStore,
  PostgresWorkflowRunStore,
  PostgresWorkflowScheduleStore,
  PostgresUserModelConnectionStore,
  recoverUndoLineageProjection,
  type SqlClient,
  type CanvasSummary,
} from "@societas/persistence-postgres";
import { Pool } from "pg";
import { parseHtmlAppPurpose, type PrototypeArtifactDocument } from "@societas/prototype-artifacts";
import {
  buildPromptContextProjection,
  validateArtifactReferencePins,
  type ArtifactReferenceSource,
  type PromptContextProjection,
} from "@societas/project-context";
import { WorkflowBlockExecutionError, WorkflowRunEngine, WorkflowRunWorker, type WorkflowBlockExecutionInput, type WorkflowRunExecutionStore } from "@societas/workflow-graph";

import { GenerationFailure } from "./generation-failure.js";
import type { ProductRuntimeConfig } from "./config.js";
import { logRuntimeLoopError, nextBackoffMs } from "./runtime-logging.js";
import { PersonalWorkspaceDirectory, type PersonalWorkspaceScope } from "./personal-workspace.js";
import { ProjectWorkerSupervisor } from "./project-worker-supervisor.js";
import {
  AerialPrototypeGenerationProvider,
  deterministicPrototypeGenerationProvider,
  type PrototypeGenerationProvider,
} from "./prototype-generation-provider.js";
import {
  AerialPrototypeSemanticEditProvider,
  deterministicPrototypeSemanticEditProvider,
  type PrototypeSemanticEditProvider,
} from "./prototype-semantic-edit-provider.js";
import { buildWorkspaceProjection, createWorkspaceReadHandler, type GenerationRequestCallbacks, type WorkspaceProductPort } from "./workspace-handler.js";
import { RenderedNativeGenerationReviewer, type NativeGenerationReviewer, type NativeGenerationResourceReader } from "./native-generation-review.js";
import type { SceneGeneratedResource, SceneModelOperationInput } from "./scene-quality-generation.js";
import { nativeGenerationResources } from "./native-artifact-generation.js";
import { ArtifactCompatibilityError, assertWorkspaceArtifactCompatibility, assertLegacyPlacementCompatibility } from "./artifact-compatibility.js";
import { createPlacementMutationHandler, isPlacementMutationRequest } from "./placement-mutation-handler.js";
import { createArtifactMutationHandler, isArtifactMutationRequest } from "./artifact-mutation-handler.js";
import { artifactLibraryRejection, createArtifactLibraryHandler, isArtifactLibraryRequest } from "./artifact-library-handler.js";
import { authorizeArtifactLibraryRead } from "./artifact-library-authorization.js";
import { PostgresAppUserReviewStore, PostgresNativeUserReviewStore } from "@societas/persistence-postgres";
import { createNativeUserReviewHandler, isNativeUserReviewRequest } from "./native-user-review-handler.js";
import { createAppUserReviewHandler, isAppUserReviewRequest } from "./app-user-review-handler.js";
import { admitNativeArtifactResources, ArtifactValidationError, parseNativeArtifactEditScope, validateScopedNativeArtifactEdit, type ArtifactResourceBinding, type NativeArtifactCandidatePayload } from "@societas/editable-artifact-contracts";
import { POSTER_LIMITS_V4 } from "@societas/poster-core";
import { validatePosterFontSources } from "@societas/poster-core/node";
import { createArtifactResourceHandler, isArtifactResourceRequest } from "./artifact-resource-handler.js";
import { PostgresBoardHistoryFacade } from "@societas/persistence-postgres";
import { createBoardHistoryHandler, isBoardHistoryRequest } from "./board-history-handler.js";
import { authorizePlacementMutation, authorizeProjectWrite } from "./placement-mutation-authorization.js";
import { canvasBoardScope, canvasView, createCanvasCollectionHandler, isCanvasCollectionRequest, withoutCanvasBoardQuery } from "./canvas-handler.js";
import { HttpUiDeliverableRenderer } from "./ui-deliverable-renderer.js";
import { CompositeNativeExportRenderer, HttpNativeExportRenderer, type NativeExportRenderer } from "./native-export-renderer.js";
import { NativeExportConcurrency, NativeExportWorker } from "./native-export-worker.js";
import { createNativeExportHandler, isNativeExportRequest } from "./native-export-handler.js";
import { HttpHtmlAppInspector } from "./html-app-inspector.js";
import { inspectedHtmlGenerationProvider } from "./html-generation-boundary.js";
import { createWorkflowGraphHandler } from "./workflow-graph-handler.js";
import { ProductWorkflowBlockExecutor } from "./workflow-block-executor.js";
import { executeNativeWorkflowEdit, authorizeNativeWorkflowApply } from "./workflow-native-edit.js";
import { executeNativeWorkflowExport } from "./workflow-native-export.js";
import {
  AerialWorkflowResearchProvider,
  deterministicWorkflowResearchProvider,
} from "./workflow-research-provider.js";
import {
  AerialWorkflowListProvider,
  deterministicWorkflowListProvider,
} from "./workflow-list-provider.js";
import {
  AerialWorkflowTableProvider,
  deterministicWorkflowTableProvider,
} from "./workflow-table-provider.js";
import {
  AerialWorkflowDeepResearchProvider,
  deterministicWorkflowDeepResearchProvider,
} from "./workflow-deep-research-provider.js";
import {
  AerialWorkflowBrowserProvider,
  deterministicWorkflowBrowserProvider,
  HttpWorkflowBrowserRunner,
} from "./workflow-browser-provider.js";
import { createImageAssetHandler } from "./image-asset-handler.js";
import {
  createProjectShareLinkHandler,
  isProjectShareLinkRequest,
} from "./project-share-link-handler.js";
import {
  AerialWorkflowImageProvider,
  deterministicWorkflowImageProvider,
  ensureRasterWorkflowImage,
  inspectImageBytes,
} from "./workflow-image-provider.js";
import { createWorkflowRunHandler } from "./workflow-run-handler.js";
import {
  createWorkflowScheduleHandler,
} from "./workflow-schedule-handler.js";
import { WorkflowScheduleWorker } from "./workflow-schedule-worker.js";
import type {
  RuntimeComposition,
  RuntimeHttpServer,
  RuntimePool,
  RuntimeRelay,
  RuntimeWorker,
} from "./runtime.js";
import { ProductAgentNodeExecutor } from "./agent-node-executor.js";
import { AccountPrototypeSemanticEditProvider } from "./account-prototype-semantic-edit-provider.js";
import { GenerationInteractionBroker } from "./generation-interaction-broker.js";
import { PostgresGenerationRunStore, commitNativeGeneration } from "./generation-run-store.js";
import { resolveGenerationImages, type GenerationImageReader } from "./generation-image-references.js";
import { createAgentOrchestrationHandler } from "./agent-orchestration-handler.js";
import { createProjectContextHandler } from "./project-context-handler.js";
import { createResearchSourceHandler } from "./research-source-handler.js";
import { createResearchFolderHandler } from "./research-folder-handler.js";
import { createResearchFolderSynthesisHandler } from "./research-folder-synthesis-handler.js";
import {
  AerialResearchFolderSynthesisProvider,
  deterministicResearchFolderSynthesisProvider,
} from "./research-folder-synthesis-provider.js";
import type { ResearchUrlImporter } from "./research-url-importer.js";
import type { YouTubeTranscriptImporter } from "./youtube-transcript-importer.js";
import {
  PostgresGoogleAuthStore,
  type GoogleAuthStore,
  type ProductRequestIdentity,
} from "./google-auth-store.js";
import {
  ProjectAccessAuthorizer,
  projectAccessDeniedResponse,
  projectAccessResponse,
  type ProjectAccess,
} from "./project-access.js";
import {
  createProjectMembershipHandler,
  isProjectMembershipManagementRequest,
} from "./project-membership-handler.js";
import {
  createProjectApiTokenHandler,
  isProjectApiTokenRequest,
} from "./project-api-token-handler.js";
import {
  createProjectWebhookHandler,
  isProjectWebhookRequest,
} from "./project-webhook-handler.js";
import {
  ProjectWebhookWorker,
  SafeProjectWebhookDeliveryClient,
} from "./project-webhook-delivery.js";
import { readProjectWebhookSigningKey } from "./project-webhook.js";
import { mintProjectApiTokenSecret } from "./project-api-token.js";
import type { ProjectApiTokenAuthenticationPort } from "./project-api-token.js";
import {
  createCanvasCommentHandler,
  isCanvasCommentRequest,
} from "./canvas-comment-handler.js";
import {
  createProjectPresenceHandler,
  isProjectPresenceRequest,
  ProjectPresenceCoordinator,
} from "./project-presence-handler.js";
import {
  createUserModelConnectionHandler,
  isUserModelConnectionRequest,
  UserModelConnectionService,
} from "./model-connection-handler.js";
import { loadModelCredentialCipher } from "./model-connection.js";
import { PostgresGitHubCopilotConnectionStore } from "@societas/persistence-postgres";
import { GitHubCopilotConnectionService } from "./github-copilot-connection.js";
import { GitHubCopilotOAuthClient, GitHubCopilotOAuthService, type GitHubCopilotIntegration } from "./github-copilot-oauth.js";

export interface PostgresRuntimePool extends RuntimePool {
  pool: Pool;
  sql: SqlClient;
}

export interface PostgresRuntimeCompositionOptions {
  /** Trusted renderer injection for an embedding host or acceptance fixture. */
  nativeExportRenderer?: NativeExportRenderer;
  /** Trusted native media admission, including the host's Poster font validator when configured. */
  nativeArtifactAdmission?: ArtifactResourceStoreOptions["admitDocument"];
  researchUrlImporter?: ResearchUrlImporter;
  youtubeTranscriptImporter?: YouTubeTranscriptImporter;
  webhookDeliveryClient?: Pick<SafeProjectWebhookDeliveryClient, "deliver">;
  /** Trusted account-provider dependency for an embedding host or acceptance fixture; never supplied by HTTP callers. */
  accountModels?: {
    resolveRoute(actorId: string): Promise<{ providerId: string; modelOrAgentId: string } | undefined>;
    providerFor(actorId: string): PrototypeGenerationProvider;
  };
}

export interface PostgresRuntimeHttpFactory {
  build(input: {
    generationInteractions?: GenerationInteractionBroker;
    githubCopilot?: GitHubCopilotIntegration;
    workspaceHandler: ProductRuntimeApiHandler;
    workflowGraphHandler: ProductRuntimeApiHandler;
    workflowRunHandler: ProductRuntimeApiHandler;
    workflowScheduleHandler: ProductRuntimeApiHandler;
    handler: ProductRuntimeApiHandler;
    candidateHandler: ProductRuntimeApiHandler;
    presenceHandler: ProductRuntimeApiHandler;
    authStore: GoogleAuthStore;
    apiTokenStore: ProjectApiTokenAuthenticationPort;
    isReady(): boolean;
  }): Promise<RuntimeHttpServer>;
}

export type ProductRuntimeApiHandler = (
  raw: unknown,
  identity?: ProductRequestIdentity,
  signal?: AbortSignal,
  ...callbacks: GenerationRequestCallbacks
) => Promise<{ statusCode: number; body: unknown; headers?: Record<string, string> }>;

type ProductRuntimeApiResponse = Awaited<ReturnType<ProductRuntimeApiHandler>>;
type AuthorizedRuntimeRequest =
  | { status: "denied"; response: ProductRuntimeApiResponse }
  | { status: "allowed"; identity: ProductRequestIdentity; access: ProjectAccess };

function now(): ISODateTime {
  return new Date().toISOString() as ISODateTime;
}

export interface ProductRuntimeIdentitySource {
  now(): ISODateTime;
  newId(): string;
}

const DEFAULT_IDENTITY_SOURCE: ProductRuntimeIdentitySource = {
  now,
  newId: randomUUID,
};

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

function hash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function canonicalDocumentBytes(document: PrototypeArtifactDocument): Uint8Array {
  return new TextEncoder().encode(canonical(document));
}

function blobHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export async function ensureWorkspaceBaseline(
  sql: SqlClient,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`project-canvas-context:${config.projectId}`]);
    // Match normal Board/context writes: lock the Board before its Project context.
    await tx.query(
      "INSERT INTO board_head (board_id, current_sequence) VALUES ($1, 0) ON CONFLICT (board_id) DO NOTHING",
      [config.boardId],
    );
    await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [config.boardId]);
    const bound = bindSqlClientToTransaction(tx);
    const adapter = new PostgresPersistenceAdapter(bound);
    const existing = await adapter.getLatestBoardSnapshot(config.boardId);
    if (existing !== undefined) {
      if (existing.document.projectId !== config.projectId) {
        throw new Error("Configured workspace Board belongs to another Project.");
      }
      return;
    }
    // Use the context store's lock so two Boards cannot race to create the same Project context.
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `sha256:${hash([config.projectId, "project-context"])}`,
    ]);
    const contextStore = new PostgresProjectContextStore(bound);
    let projectContext = await contextStore.getCurrent(config.projectId);
    if (projectContext === undefined) {
      const development = config.devAuthEnabled && config.nodeEnv !== "production";
      const actorId = development ? config.callerActorId : config.agentActorId;
      const createdAt = identity.now();
      projectContext = await contextStore.saveRevision({
        revision: {
          id: development ? "context-demo" : `context:${config.projectId}:initial`,
          projectId: config.projectId,
          revisionNumber: 1,
          projectGoals: development ? ["Create a clear, editable spatial workspace"] : [],
          targetAudiences: development ? ["Product teams"] : [],
          brandVoice: development ? ["Clear", "Direct"] : [],
          semanticRationale: [],
          accessibilityPolicy: {
            minimumContrastRatio: 4.5,
            requireKeyboardNavigation: true,
            respectReducedMotion: true,
            minimumTargetSizePx: 44,
            requireAltText: true,
          },
          forbiddenPatterns: development ? ["Dark patterns"] : [],
          createdBy: actorId,
          createdAt,
        },
        expectedRevisionNumber: 0,
        actorId,
        idempotencyKey: `workspace-project-context:${config.projectId}`,
      });
    }
    const createdAt = identity.now();
    const document: BoardDocument = {
      id: config.boardId,
      projectId: config.projectId,
      schemaVersion: 1,
      boardRevision: 0,
      contextRevisionId: projectContext.id,
      elements: {},
      orderByParent: { root: [] },
      createdAt,
      updatedAt: createdAt,
    };
    await adapter.saveBoardSnapshot({
      snapshotId: `snapshot:${config.boardId}:0`,
      boardId: config.boardId,
      boardSequence: 0,
      document,
      contentHash: hash(document),
      createdAt,
      verified: true,
    });
  });
}

function eventDraft(input: {
  config: ProductRuntimeConfig;
  eventId: string;
  eventType: string;
  boardId: string;
  taskId: string;
  attemptId: string;
  createdAt: string;
  transition?: { status: "queued" | "cancelled"; leaseVersion: number };
}): OutboxEventDraft {
  return {
    eventId: input.eventId,
    eventType: input.eventType,
    tenantId: input.config.tenantId,
    projectId: input.config.projectId,
    boardId: input.boardId,
    actorId: input.config.agentActorId,
    correlationId: input.taskId,
    causationId: input.attemptId,
    payload: { taskId: input.taskId, attemptId: input.attemptId, ...input.transition },
    createdAt: input.createdAt,
  };
}

class RealWorkerClock implements WorkerClock {
  readonly #sleepers = new Set<() => void>();

  now(): ISODateTime {
    return now();
  }

  everyMs(callback: () => void, ms: number) {
    const handle = setInterval(callback, ms);
    handle.unref?.();
    return { cancel: () => clearInterval(handle) };
  }

  async sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.#sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.#sleepers.add(done);
    });
  }

  wake(): void {
    for (const done of [...this.#sleepers]) done();
  }
}

class ResilientWorkflowRunWorker implements RuntimeWorker {
  readonly #store: WorkflowRunExecutionStore;
  readonly #engine: WorkflowRunEngine;
  readonly #options: {
    projectId: string;
    owner: string;
    leaseMs: number;
    heartbeatMs: number;
    idleBackoffMs: number;
    maxBackoffMs: number;
    mintLeaseToken(): string;
  };
  #stopRequested = false;
  #activeWorker: WorkflowRunWorker | undefined;
  #activeClock: RealWorkerClock | undefined;
  #wake: (() => void) | undefined;

  constructor(
    store: WorkflowRunExecutionStore,
    engine: WorkflowRunEngine,
    options: {
      projectId: string;
      owner: string;
      leaseMs: number;
      heartbeatMs: number;
      idleBackoffMs: number;
      maxBackoffMs?: number;
      mintLeaseToken(): string;
    },
  ) {
    this.#store = store;
    this.#engine = engine;
    this.#options = {
      ...options,
      maxBackoffMs: Math.max(options.idleBackoffMs, options.maxBackoffMs ?? 5_000),
    };
  }

  async run(): Promise<void> {
    let errorDelayMs = 100;
    while (!this.#stopRequested) {
      const clock = new RealWorkerClock();
      let idleDelayMs = Math.max(10, this.#options.idleBackoffMs);
      const backoffClock: RealWorkerClock = Object.assign(Object.create(clock) as RealWorkerClock, {
        now: () => clock.now(),
        everyMs: (callback: () => void, ms: number) => clock.everyMs(callback, ms),
        sleep: async () => {
          const delay = idleDelayMs;
          idleDelayMs = nextBackoffMs(idleDelayMs, Math.max(10, this.#options.idleBackoffMs), this.#options.maxBackoffMs);
          await clock.sleep(delay);
        },
        wake: () => clock.wake(),
      });
      const trackedStore: WorkflowRunExecutionStore = {
        ...this.#store,
        claimRun: async (input) => {
          const claimed = await this.#store.claimRun(input);
          if (claimed !== undefined) {
            idleDelayMs = Math.max(10, this.#options.idleBackoffMs);
            errorDelayMs = 100;
          }
          return claimed;
        },
        heartbeatRun: (input) => this.#store.heartbeatRun(input),
        releaseRun: (input) => this.#store.releaseRun(input),
      };
      const worker = new WorkflowRunWorker(trackedStore, this.#engine, {
        projectId: this.#options.projectId,
        owner: this.#options.owner,
        leaseMs: this.#options.leaseMs,
        heartbeatMs: this.#options.heartbeatMs,
        idleBackoffMs: this.#options.idleBackoffMs,
        clock: backoffClock,
        mintLeaseToken: this.#options.mintLeaseToken,
        onHeartbeatError: (error, claimed) => {
          logRuntimeLoopError("workflow-run-worker.heartbeat", error, {
            projectId: claimed.snapshot.run.projectId,
            runId: claimed.snapshot.run.runId,
          });
        },
      });
      this.#activeClock = clock;
      this.#activeWorker = worker;
      try {
        await worker.run();
        if (this.#stopRequested) return;
      } catch (error) {
        if (this.#stopRequested) return;
        const waitMs = Math.min(errorDelayMs, this.#options.maxBackoffMs);
        errorDelayMs = nextBackoffMs(errorDelayMs, 100, this.#options.maxBackoffMs);
        logRuntimeLoopError("workflow-run-worker", error, {
          projectId: this.#options.projectId,
          backoffMs: waitMs,
        });
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          timer.unref?.();
          this.#wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.#wake = undefined;
      } finally {
        if (this.#activeWorker === worker) this.#activeWorker = undefined;
        if (this.#activeClock === clock) this.#activeClock = undefined;
      }
    }
  }

  async stop(): Promise<void> {
    this.#stopRequested = true;
    this.#wake?.();
    this.#activeClock?.wake();
    await this.#activeWorker?.stop();
  }
}

class CompositeRuntimeWorker implements RuntimeWorker {
  constructor(private readonly workers: readonly RuntimeWorker[], private readonly beforeStop?: () => void) {}

  async run(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.run()));
  }

  async stop(): Promise<void> {
    this.beforeStop?.();
    await Promise.all(this.workers.map((worker) => worker.stop()));
  }
}

class PrototypeCandidateLifecycleProvider implements AgentProviderPort {
  readonly #persistence: PostgresPersistenceAdapter;
  readonly #artifactStore: PostgresPrototypeArtifactStore;
  readonly #projectContextStore: PostgresProjectContextStore;
  readonly #blobStore: PostgresA26BlobStore;
  readonly #semanticEditProvider: PrototypeSemanticEditProvider;
  readonly #orchestrationStore: PostgresAgentOrchestrationStore;
  readonly #config: ProductRuntimeConfig;
  readonly #identity: ProductRuntimeIdentitySource;
  readonly #models: CuratedModel[];
  readonly #modelPolicy: AgentModelPolicy;

  constructor(
    persistence: PostgresPersistenceAdapter,
    artifactStore: PostgresPrototypeArtifactStore,
    projectContextStore: PostgresProjectContextStore,
    blobStore: PostgresA26BlobStore,
    semanticEditProvider: PrototypeSemanticEditProvider,
    orchestrationStore: PostgresAgentOrchestrationStore,
    config: ProductRuntimeConfig,
    identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
    private readonly accountEditProvider?: (task: AgentTask, attempt: AgentAttempt) => Promise<PrototypeSemanticEditProvider>,
    private readonly generationInteractions?: GenerationInteractionBroker,
    private readonly getCurrentTaskAttempt?: (taskId: string) => Promise<DurableTaskAttempt | undefined>,
    private readonly generationImages?: GenerationImageReader,
    private readonly nativeEdit?: { store: PostgresEditableArtifactStore; reviewer?: NativeGenerationReviewer; provider(task: AgentTask, attempt: AgentAttempt): Promise<PrototypeGenerationProvider>;
      resources?(task: AgentTask): { stageResource: NonNullable<SceneModelOperationInput["stageResource"]>; readResource: NonNullable<SceneModelOperationInput["readResource"]>; readResourceBinding?: (binding: ArtifactResourceBinding) => ReturnType<NativeGenerationResourceReader> } },
  ) {
    this.#persistence = persistence;
    this.#artifactStore = artifactStore;
    this.#projectContextStore = projectContextStore;
    this.#blobStore = blobStore;
    this.#semanticEditProvider = semanticEditProvider;
    this.#orchestrationStore = orchestrationStore;
    this.#config = config;
    this.#identity = identity;
    this.#models = [{
      modelId: config.modelOrAgentId,
      providerId: config.providerId,
      displayName: config.modelOrAgentId,
      capabilities: ["reasoning", "coding", "vision", "research", "tool_use", "structured_output", "long_context"],
      contextTokens: 128_000,
      allowedDataClasses: ["public", "project_private"],
      enabled: true,
    }];
    this.#modelPolicy = {
      policyId: "product-default",
      allowedModelIds: [config.modelOrAgentId],
      preferredModelIds: [config.modelOrAgentId],
      fallbackModelIds: [],
      allowCrossProviderFallback: false,
    };
  }

  async #resolvePromptContext(task: AgentTask, document: BoardDocument): Promise<PromptContextProjection> {
    if (document.contextRevisionId !== task.contextRevisionId) {
      throw new Error("Agent task context revision does not match its base Board snapshot");
    }
    const context = await this.#projectContextStore.getRevision(task.projectId, task.contextRevisionId);
    if (context === undefined) throw new Error("Agent task could not resolve its pinned Project context revision");
    const pins = validateArtifactReferencePins(task.structuredIntent["artifactReferences"]);
    const sources = await Promise.all(pins.map(async (pin): Promise<ArtifactReferenceSource> => {
      const element = document.elements[pin.boardElementId];
      if (
        element === undefined
        || (element.type !== "ui" && element.type !== "diagram" && element.type !== "poster" && element.type !== "model3d")
        || element.artifactRevisionId !== pin.artifactRevisionId
      ) {
        throw new Error(`artifact reference ${pin.boardElementId} does not match the pinned Board snapshot`);
      }
      if (element.type === "poster" || element.type === "model3d") {
        if (this.nativeEdit === undefined) {
          throw new Error(`artifact reference ${pin.artifactRevisionId} could not be resolved in this Project`);
        }
        const nativeRevision = await this.nativeEdit.store.getRevision(pin.artifactRevisionId);
        if (
          nativeRevision === undefined
          || nativeRevision.projectId !== task.projectId
          || nativeRevision.artifactId !== element.artifactId
          || (nativeRevision.document.kind !== "poster" && nativeRevision.document.kind !== "scene")
        ) {
          throw new Error(`artifact reference ${pin.artifactRevisionId} could not be resolved in this Project`);
        }
        return { ...pin, document: nativeRevision.document };
      }
      const revision = await this.#artifactStore.getRevision(pin.artifactRevisionId);
      if (
        revision === undefined
        || revision.projectId !== task.projectId
        || revision.artifactId !== element.artifactId
      ) {
        throw new Error(`artifact reference ${pin.artifactRevisionId} could not be resolved in this Project`);
      }
      return { ...pin, document: revision.document };
    }));
    const designSystem = context.designSystemRevisionId === undefined ? undefined
      : await this.#projectContextStore.getDesignSystemProjection(task.projectId, context.designSystemRevisionId);
    return buildPromptContextProjection(context, sources, designSystem);
  }

  async #orchestrate(
    context: Parameters<AgentProviderPort["generate"]>[0],
    promptContext: PromptContextProjection,
  ): Promise<string> {
    const task = context.task.task;
    const attempt = context.attempt.attempt;
    const runId = `agent-run:${task.id}:${attempt.attemptNumber}`;
    const createdAt = attempt.startedAt ?? task.createdAt;
    const budgets: RecipeBudgets = {
      maxTokens: 16_000,
      maxWallClockMs: Math.max(60_000, this.#config.aerialTimeoutMs),
      maxCostMicros: this.#config.providerMode === "fake" ? 0 : 5_000_000,
    };
    let record = await this.#orchestrationStore.getRun(task.projectId, runId);
    if (record === undefined) {
      const run = createDefaultAgentRunPlan({
        runId,
        generationId: task.id,
        recipeId: `agent-recipe:${task.id}:${attempt.attemptNumber}`,
        routerId: "product-capability-router-v1",
        modelPolicyRef: this.#modelPolicy.policyId,
        createdAt,
        budgets,
        dataClass: "project_private",
      });
      record = await this.#orchestrationStore.createRun({
        projectId: task.projectId,
        boardId: task.boardId,
        taskId: task.id,
        authorizedPhases: [...DEFAULT_AGENT_RUN_PHASES],
        run,
        observation: createInitialAgentRunObservation(run),
        actorId: task.actorId,
        idempotencyKey: `agent-orchestration-create:${task.id}:${attempt.attemptNumber}`,
      });
    }
    const executor = new ProductAgentNodeExecutor({
      task,
      blobStore: this.#blobStore,
      mode: this.#config.providerMode,
      now: () => this.#identity.now(),
      promptContext,
      ...(this.#config.providerMode === "aerial" ? {
        aerial: {
          baseUrl: this.#config.aerialBaseUrl,
          apiKeyFile: this.#config.aerialApiKeyFile!,
          timeoutMs: this.#config.aerialTimeoutMs,
        },
      } : {}),
    });
    const orchestrator = new AgentOrchestrator(this.#orchestrationStore, executor, {
      actorId: task.actorId,
      maxParallelism: 2,
      maxAttemptsPerNode: 2,
      models: this.#models,
      policies: [this.#modelPolicy],
      identity: { now: () => this.#identity.now(), newId: () => this.#identity.newId() },
    });
    const executed = await orchestrator.run(task.projectId, runId, {
      recoverInterrupted: context.attempt.leaseVersion > 1,
    });
    if (executed.observation.status !== "succeeded") {
      throw new Error(`Agent orchestration ${runId} ended ${executed.observation.status}`);
    }
    return runId;
  }

  async generate(context: Parameters<AgentProviderPort["generate"]>[0]) {
    const task = context.task.task;
    const interaction = task.requestedByActorId === undefined ? undefined : this.generationInteractions?.createTaskScope({ actorId: task.requestedByActorId, taskId: task.id });
    try { return await this.#generate(context, interaction); }
    finally { interaction?.close(); }
  }

  async #generate(context: Parameters<AgentProviderPort["generate"]>[0], interaction?: ReturnType<GenerationInteractionBroker["createTaskScope"]>) {
    interaction?.signal.throwIfAborted();
    const task = context.task.task;
    const attempt = context.attempt.attempt;
    if (task.requestedByActorId !== undefined) {
      // The claim can be cancelled before its response reaches this worker. Register
      // the interaction scope first, then check durable authority: a cancellation
      // before this read is observed here, and one after it aborts the live scope.
      const current = await this.getCurrentTaskAttempt?.(task.id);
      const claimedLease = context.attempt.lease;
      if (current?.task.task.id !== task.id
        || current.task.task.status !== "running"
        || current.task.task.requestedByActorId !== task.requestedByActorId
        || current.attempt.attempt.id !== attempt.id
        || current.attempt.attempt.status !== "running"
        || claimedLease === undefined
        || current.attempt.lease?.leaseToken !== claimedLease.leaseToken
        || current.attempt.lease.leaseVersion !== claimedLease.leaseVersion) {
        throw new Error("The account editing task is no longer running under this worker's lease.");
      }
      interaction?.signal.throwIfAborted();
    }
    const baseSnapshot = await this.#persistence.getLatestBoardSnapshot(task.boardId);
    if (baseSnapshot === undefined || baseSnapshot.boardSequence !== task.baseBoardRevision) {
      throw new Error("Prototype Candidate provider could not resolve the task base snapshot");
    }
    const promptContext = await this.#resolvePromptContext(task, baseSnapshot.document);
    // Account edits are produced and validated by the selected provider. Do not label
    // the legacy metadata-only orchestration as a review of a not-yet-created edit.
    const orchestrationRunId = task.requestedByActorId === undefined ? await this.#orchestrate(context, promptContext) : undefined;
    const candidateSetId = `candidate-set:${task.id}:${attempt.attemptNumber}`;
    const revisionId = `candidate-revision:${task.id}:${attempt.attemptNumber}:1`;
    const operationId = `candidate-operation:${task.id}:${attempt.attemptNumber}:1`;
    const selectedElements = task.selectionProjection.selectedElementIds.map((elementId) => {
      const element = baseSnapshot.document.elements[elementId];
      if (element === undefined) throw new Error(`selected element ${elementId} is missing from the task base snapshot`);
      return element;
    });
    const selected = selectedElements.length > 0;
    const requestedScope = task.structuredIntent["scope"];
    const semanticScope = requestedScope === "page" || requestedScope === "selection" || requestedScope === "document" || (requestedScope === "prototype" && task.requestedByActorId !== undefined)
      ? requestedScope
      : undefined;
    if (task.requestedByActorId !== undefined && semanticScope === undefined) throw new Error("Account editing tasks require a prototype, page, or selection scope.");
    if (selected && semanticScope === undefined && !task.selectionProjection.allowedOperationTypes.includes("transformElements")) {
      throw new Error("selection-aware task does not allow transformElements");
    }
    if (semanticScope !== undefined && !task.selectionProjection.allowedOperationTypes.includes("replaceArtifactRevision")) {
      throw new Error("semantic Prototype task does not allow replaceArtifactRevision");
    }
    let proposedOperations: CandidateRevision["proposedOperations"] = selected
      ? [{
          operationId,
          schemaVersion: 1,
          type: "transformElements",
          transforms: selectedElements.map((element) => ({
            elementId: element.id,
            transform: { ...element.transform, x: element.transform.x + 32, y: element.transform.y + 24 },
          })),
        }]
      : [{
          operationId,
          schemaVersion: 1,
          type: "createElement",
          element: {
            id: `candidate-element:${task.id}:${attempt.attemptNumber}:1`,
            type: "shape",
            schemaVersion: 1,
            transform: { x: 120, y: 120, scaleX: 1, scaleY: 1, rotation: 0 },
            opacity: 1,
            visible: true,
            locked: false,
            shape: "rectangle",
            fill: "#4f8cff",
            stroke: "#9fc0ff",
            strokeWidth: 2,
            width: 240,
            height: 140,
          },
        }];
    let proposedArtifactRevisions: CandidateRevision["proposedArtifactRevisions"] = [];
    let artifactPreconditions: CandidateRevision["preconditions"] = [];
    let previewRefs: string[] = [];
    let semanticSummary: string | undefined;
    if (semanticScope !== undefined && selectedElements.length === 1 && (selectedElements[0]!.type === "poster" || selectedElements[0]!.type === "model3d")) {
      const element = selectedElements[0]!;
      if (element.type !== "poster" && element.type !== "model3d") throw new Error("Native target is unavailable.");
      const baseArtifactRevisionId = task.selectionProjection.selectedArtifactRevisionId;
      if (this.nativeEdit === undefined || baseArtifactRevisionId !== element.artifactRevisionId) throw new Error("Native editing requires an exact pinned revision.");
      const artifact = await this.nativeEdit.store.getArtifact(element.artifactId), base = await this.nativeEdit.store.getRevision(baseArtifactRevisionId);
      if (artifact === undefined || artifact.deletedAt !== undefined || artifact.projectId !== task.projectId || artifact.currentRevisionId !== baseArtifactRevisionId
        || base === undefined || base.projectId !== task.projectId || base.artifactId !== element.artifactId || (base.document.kind !== "poster" && base.document.kind !== "scene")) throw new Error("Native editing requires the current artifact head; fork historical revisions before editing.");
      const editScope = parseNativeArtifactEditScope({ scope: semanticScope === "prototype" ? "document" : semanticScope,
        pageId: task.selectionProjection.selectedPageId ?? "", objectIds: task.selectionProjection.selectedSemanticObjectIds ?? [] });
      const editProvider = await this.nativeEdit.provider(task, attempt);
      if (editProvider.editNative === undefined) throw new Error("The selected model does not support native editing.");
      const generatedAt = (attempt.startedAt ?? task.createdAt) as ISODateTime;
      const generatedResources: SceneGeneratedResource[] = [], resourcePorts = this.nativeEdit.resources?.(task);
      const stagedBytes = new Map<string, Uint8Array>();
      const baseIntent = [typeof task.structuredIntent["goal"] === "string" ? task.structuredIntent["goal"] : task.capability, promptContext.text].filter(Boolean).join("\n\n");
      const stageResource: SceneModelOperationInput["stageResource"] | undefined = resourcePorts === undefined ? undefined : async (resource, bytes) => {
        const binding = await resourcePorts.stageResource(resource, bytes);
        if (binding.hash !== resource.hash || binding.source.kind !== "upload") throw new Error("Native resource staging returned an invalid receipt.");
        stagedBytes.set(resource.hash, Uint8Array.from(bytes));
        const existing = generatedResources.find(item => item.resource.hash === resource.hash);
        if (existing === undefined) generatedResources.push({ resource: structuredClone(resource), binding: structuredClone(binding) });
        else existing.binding = structuredClone(binding);
        return binding;
      };
      const referenceImages = base.document.kind === "poster"
        ? await resolveGenerationImages(this.generationImages, task.projectId, task.requestedByActorId ?? this.#config.agentActorId, task.structuredIntent["imageReferences"], {
            maxSingleBytes: POSTER_LIMITS_V4.assetBytes,
            maxAssetBytes: POSTER_LIMITS_V4.totalResourceBytes,
            maxTotalBytes: POSTER_LIMITS_V4.totalResourceBytes,
            allowCanvasSvg: true,
          })
        : [];
      const baseNativeDocument = base.document;
      const runEdit = async (sourceDocument: typeof baseNativeDocument, intent: string) => editProvider.editNative!({
        document: sourceDocument,
        editScope,
        ...(resourcePorts === undefined ? {} : { readResource: resourcePorts.readResource, ...(stageResource === undefined ? {} : { stageResource }) }),
        ...(referenceImages.length === 0 ? {} : { referenceImages }),
        intent,
        now: generatedAt,
        modelId: attempt.modelOrAgentId,
        ...(interaction === undefined ? {} : { signal: interaction.signal, onInteraction: interaction.onInteraction }),
      });
      let edit = await runEdit(baseNativeDocument, baseIntent);
      if (edit.providerId !== attempt.providerId) throw new Error("The native editing provider changed while the task was queued.");
      validateScopedNativeArtifactEdit(baseNativeDocument, edit.document, editScope, { admittedResources: generatedResources.map(item => item.resource) });
      interaction?.signal.throwIfAborted();
      if (this.nativeEdit.reviewer !== undefined) {
        const reviewResourceReader: NativeGenerationResourceReader = async resource => {
          const staged = stagedBytes.get(resource.hash);
          if (staged !== undefined) return { resource, bytes: staged };
          const stagedBinding = generatedResources.find(item => item.resource.hash === resource.hash)?.binding;
          if (stagedBinding !== undefined && resourcePorts?.readResourceBinding !== undefined) {
            return resourcePorts.readResourceBinding(stagedBinding);
          }
          if (resourcePorts === undefined) throw new Error("Pinned native resource unavailable.");
          return { resource, bytes: await resourcePorts.readResource(resource) };
        };
        const reviewQuality = (
          intent: string,
        ) => ({
          intent,
          originalDocument: structuredClone(baseNativeDocument),
          modelId: attempt.modelOrAgentId,
          ...(editProvider.reviewNative === undefined
            ? {}
            : { review: (request: Parameters<NonNullable<typeof editProvider.reviewNative>>[0]) => editProvider.reviewNative!(request) }),
        });
        const review = await this.nativeEdit.reviewer.review(
          structuredClone(edit.document),
          interaction?.signal,
          reviewQuality(baseIntent),
          reviewResourceReader,
        );
        interaction?.signal.throwIfAborted();
        if (!review.approved) {
          const repairPrompt = `${baseIntent}\n\nThe proposed native edit failed ${review.renderApproved === true && review.qualityApproved === false ? "screenshot-informed visual review" : "real export/typography inspection"}: ${review.feedback.slice(0, 8000)}\nRepair only the reported defects within the allowed edit scope while preserving unselected layers, copy, and resource bindings.`;
          edit = await runEdit(edit.document, repairPrompt);
          if (edit.providerId !== attempt.providerId) throw new Error("The native editing provider changed while the task was queued.");
          validateScopedNativeArtifactEdit(base.document, edit.document, editScope, { admittedResources: generatedResources.map(item => item.resource) });
          interaction?.signal.throwIfAborted();
          const secondReview = await this.nativeEdit.reviewer.review(
            structuredClone(edit.document),
            interaction?.signal,
            reviewQuality(baseIntent),
            reviewResourceReader,
          );
          interaction?.signal.throwIfAborted();
          if (!secondReview.approved) {
            throw new GenerationFailure(secondReview.renderApproved === true && secondReview.qualityApproved === false ? "generation_native_quality_failed" : "generation_native_render_failed");
          }
        }
      }
      const proposedRevisionId = `native-revision:${task.id}:${attempt.attemptNumber}:1`;
      const payload: NativeArtifactCandidatePayload = { schemaVersion: 1,
        target: { placementId: element.id, artifactId: element.artifactId, revisionId: baseArtifactRevisionId, elementRevision: element.elementRevision }, editScope, document: edit.document,
        resources: nativeGenerationResources(edit.document, { revisionId: baseArtifactRevisionId, contentHash: base.contentHash, document: base.document }, generatedResources) };
      const bytes = new TextEncoder().encode(JSON.stringify(payload)), contentHash = blobHash(bytes);
      await this.#blobStore.put({ access: { actorId: task.actorId, projectId: task.projectId, capabilities: ["write"] }, expectedHash: contentHash, class: "derived",
        scope: { class: "derived", revisionId: proposedRevisionId, attemptId: attempt.id, outputKind: "native_document" }, mediaType: "application/json",
        retention: { kind: "preview_cache", expiresAt: new Date(Date.parse(generatedAt) + 7 * 86400000).toISOString() }, bytes });
      proposedOperations = [{ operationId, schemaVersion: 1, type: "replaceArtifactRevision", elementId: element.id, artifactId: element.artifactId, artifactRevisionId: proposedRevisionId }];
      proposedArtifactRevisions = [{ proposedRevisionId, artifactId: element.artifactId, baseArtifactRevisionId, recipeKind: "native_document", contentHash }];
      artifactPreconditions = [{ entityType: "artifact", entityId: element.artifactId, expectedRevisionId: baseArtifactRevisionId, expectedContentHash: base.contentHash }];
      semanticSummary = edit.summary;
    } else if (semanticScope !== undefined) {
      if (semanticScope === "document") throw new Error("Document scope is reserved for native Poster and Scene documents.");
      if (selectedElements.length !== 1) {
        throw new Error("semantic Prototype tasks require exactly one selected Board element");
      }
      const element = selectedElements[0]!;
      if (element.type !== "ui" && element.type !== "diagram") {
        throw new Error("semantic Prototype task must target a UI or Diagram element");
      }
      const baseArtifactRevisionId = task.selectionProjection.selectedArtifactRevisionId;
      if (
        baseArtifactRevisionId === undefined
        || baseArtifactRevisionId !== element.artifactRevisionId
      ) {
        throw new Error("semantic Prototype task artifact revision does not match the selected Board element");
      }
      const baseRevision = await this.#artifactStore.getRevision(baseArtifactRevisionId);
      if (
        baseRevision === undefined
        || baseRevision.artifactId !== element.artifactId
        || baseRevision.projectId !== task.projectId
      ) {
        throw new Error("semantic Prototype task could not resolve its selected artifact revision");
      }
      const generatedAt = (attempt.startedAt ?? task.createdAt) as ISODateTime;
      const editProvider = task.requestedByActorId === undefined ? this.#semanticEditProvider : await this.accountEditProvider?.(task, attempt);
      if (editProvider === undefined) throw new Error("The requesting account's model connection is unavailable.");
      interaction?.signal.throwIfAborted();
      const referenceImages = await resolveGenerationImages(this.generationImages, task.projectId, task.requestedByActorId ?? this.#config.agentActorId, task.structuredIntent["imageReferences"]);
      const purpose = parseHtmlAppPurpose(task.structuredIntent["purpose"]);
      const semanticEdit = await editProvider.edit({
        document: baseRevision.document,
        ...(purpose === undefined ? {} : { purpose }),
        scope: semanticScope,
        ...(task.selectionProjection.selectedPageId === undefined
          ? {}
          : { pageId: task.selectionProjection.selectedPageId }),
        semanticObjectIds: task.selectionProjection.selectedSemanticObjectIds ?? [],
        intent: typeof task.structuredIntent["goal"] === "string"
          ? task.structuredIntent["goal"]
          : task.capability,
        promptContext,
        ...(referenceImages.length === 0 ? {} : { referenceImages }),
        now: generatedAt,
        ...(task.requestedByActorId === undefined ? {} : { modelId: attempt.modelOrAgentId }),
        ...(interaction === undefined ? {} : { signal: interaction.signal, onInteraction: interaction.onInteraction }),
      });
      interaction?.signal.throwIfAborted();
      if (task.requestedByActorId !== undefined && semanticEdit.providerId !== attempt.providerId) throw new Error("The account provider changed while the editing task was queued. Retry with the selected connection.");
      const proposedRevisionId = `prototype-revision:${task.id}:${attempt.attemptNumber}:1`;
      const bytes = canonicalDocumentBytes(semanticEdit.document);
      const contentHash = blobHash(bytes);
      await this.#blobStore.put({
        access: {
          actorId: task.actorId,
          projectId: task.projectId,
          capabilities: ["write"],
        },
        expectedHash: contentHash,
        class: "derived",
        scope: {
          class: "derived",
          revisionId: proposedRevisionId,
          attemptId: attempt.id,
          outputKind: "prototype_document",
        },
        mediaType: "application/json",
        retention: {
          kind: "preview_cache",
          expiresAt: new Date(Date.parse(generatedAt) + 7 * 24 * 60 * 60 * 1_000).toISOString(),
        },
        bytes,
      });
      proposedOperations = [{
        operationId,
        schemaVersion: 1,
        type: "replaceArtifactRevision",
        elementId: element.id,
        artifactId: element.artifactId,
        artifactRevisionId: proposedRevisionId,
      }];
      proposedArtifactRevisions = [{
        proposedRevisionId,
        artifactId: element.artifactId,
        baseArtifactRevisionId,
        recipeKind: "prototype_document",
        contentHash,
      }];
      artifactPreconditions = [{
        entityType: "artifact",
        entityId: element.artifactId,
        expectedRevisionId: baseArtifactRevisionId,
        expectedContentHash: baseRevision.contentHash,
      }];
      previewRefs = semanticEdit.previewRefs;
      semanticSummary = semanticEdit.summary;
    }
    const revision: CandidateRevision = {
      id: revisionId,
      candidateSetId,
      revisionNumber: 1,
      proposedOperations,
      proposedArtifactRevisions,
      preconditions: [{
        entityType: "board",
        entityId: task.boardId,
        expectedRevision: task.baseBoardRevision,
      }, ...selectedElements.map((element) => ({
        entityType: "element" as const,
        entityId: element.id,
        expectedRevision: element.elementRevision,
      })), ...artifactPreconditions],
      previewRefs,
      validation: { status: "valid", messages: [semanticScope === undefined ? (selected ? "selection-aware deterministic Board proposal" : "deterministic local Demo provider") : semanticSummary ?? "semantic Prototype proposal", ...(orchestrationRunId === undefined ? ["Document and scope invariants validated before candidate readiness."] : [`reviewed by ${orchestrationRunId}`])] },
      provenance: {
        source: "agent-apply",
        taskId: task.id,
        attemptId: attempt.id,
        providerId: attempt.providerId,
        modelOrAgentId: attempt.modelOrAgentId,
      },
    };
    const candidateSet: CandidateSet = {
      id: candidateSetId,
      taskId: task.id,
      baseSnapshotId: baseSnapshot.snapshotId,
      baseBoardSequence: task.baseBoardRevision,
      visibility: task.visibility,
      completeness: "complete",
      previewModeHint: semanticScope === undefined ? "overlay" : "preview-branch",
      state: "ready",
      revisionIds: [revisionId],
    };
    const generated = { candidateSet, revisions: [revision] };
    return {
      outputManifestHash: hash(generated),
      completeness: "complete" as const,
      generated,
    };
  }
}

const OUTBOX_BATCH_LIMIT = 100;

interface OutboxBatchPort {
  listPendingOutboxEvents(afterSequence?: number, limit?: number): Promise<Array<{ eventId: string; sequence: number }>>;
  markOutboxEventsPublished(eventIds: readonly string[], publishedAt: ISODateTime): Promise<void>;
}

class RelayLoop implements RuntimeRelay {
  readonly #port: OutboxBatchPort;
  readonly #pollMs: number;
  readonly #maxIdleBackoffMs: number;
  readonly #maxErrorBackoffMs: number;
  #stopRequested = false;
  #wake: (() => void) | undefined;
  #activeDrain: Promise<number> | undefined;

  constructor(
    port: OutboxBatchPort,
    pollMs: number,
    options: { maxIdleBackoffMs?: number; maxErrorBackoffMs?: number } = {},
  ) {
    this.#port = port;
    this.#pollMs = Math.max(10, pollMs);
    this.#maxIdleBackoffMs = Math.max(this.#pollMs, options.maxIdleBackoffMs ?? 2_000);
    this.#maxErrorBackoffMs = Math.max(100, options.maxErrorBackoffMs ?? 5_000);
  }

  async drainBatch(): Promise<number> {
    const pending = await this.#port.listPendingOutboxEvents(-1, OUTBOX_BATCH_LIMIT);
    if (pending.length === 0) return 0;
    await this.#port.markOutboxEventsPublished(
      pending.map((event) => event.eventId),
      now(),
    );
    return pending.length;
  }

  async drainInitial(maxBatches = 50): Promise<void> {
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const count = await this.drainBatch();
      if (count < OUTBOX_BATCH_LIMIT) return;
    }
  }

  async run(): Promise<void> {
    let idleDelayMs = this.#pollMs;
    let errorDelayMs = 100;
    while (!this.#stopRequested) {
      let waitMs: number;
      try {
        this.#activeDrain = this.drainBatch();
        const drained = await this.#activeDrain;
        this.#activeDrain = undefined;
        errorDelayMs = 100;
        if (drained >= OUTBOX_BATCH_LIMIT) {
          idleDelayMs = this.#pollMs;
          continue;
        }
        if (drained > 0) {
          idleDelayMs = this.#pollMs;
          waitMs = this.#pollMs;
        } else {
          waitMs = idleDelayMs;
          idleDelayMs = nextBackoffMs(idleDelayMs, this.#pollMs, this.#maxIdleBackoffMs);
        }
      } catch (error) {
        this.#activeDrain = undefined;
        if (this.#stopRequested) return;
        waitMs = Math.min(errorDelayMs, this.#maxErrorBackoffMs);
        errorDelayMs = nextBackoffMs(errorDelayMs, 100, this.#maxErrorBackoffMs);
        logRuntimeLoopError("outbox-relay", error, { backoffMs: waitMs });
      }
      if (this.#stopRequested) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        timer.unref?.();
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = undefined;
    }
  }

  async stopAndDrain(): Promise<void> {
    this.#stopRequested = true;
    this.#wake?.();
    try {
      await this.#activeDrain;
    } catch (error) {
      logRuntimeLoopError("outbox-relay.stop", error);
    }
    try {
      await this.drainInitial(10);
    } catch (error) {
      logRuntimeLoopError("outbox-relay.final-drain", error);
    }
  }
}

function freshAttempt(
  current: DurableTaskAttempt,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource,
): AgentAttempt {
  return {
    id: identity.newId(),
    taskId: current.task.task.id,
    attemptNumber: current.task.currentAttemptNumber + 1,
    providerId: config.providerId,
    modelOrAgentId: config.modelOrAgentId,
    capabilityContractVersion: config.capabilityContractVersion,
    status: "queued",
    inputProjectionHash: hash({
      structuredIntent: current.task.task.structuredIntent,
      selectionProjection: current.task.task.selectionProjection,
      contextRevisionId: current.task.task.contextRevisionId,
      baseBoardRevision: current.task.task.baseBoardRevision,
    }),
  };
}

function trustedDeps(
  request: DecodedAgentLifecycleRequest,
  current: DurableTaskAttempt | undefined,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource,
  requestedByActorId?: string,
): AgentLifecycleTrustedDeps {
  const base: AgentLifecycleTrustedDeps = {
    callerActorId: config.callerActorId,
    authorizeBoard: (boardId) => config.devAuthEnabled && boardId === config.boardId,
    authorizeTask: (task) => config.devAuthEnabled
      && task.task.projectId === config.projectId
      && task.task.boardId === config.boardId
      && task.task.actorId === config.agentActorId
      && (task.task.requestedByActorId === undefined || task.task.requestedByActorId === config.callerActorId || (task.task.visibility === "shared" && request.kind !== "retry" && request.kind !== "cancel")),
  };
  if (request.kind === "create") {
    const createdAt = identity.now();
    const taskId = identity.newId();
    const attemptId = identity.newId();
    return {
      ...base,
      create: {
        tenantId: config.tenantId,
        projectId: config.projectId,
        agentActorId: config.agentActorId,
        ...(requestedByActorId === undefined ? {} : { requestedByActorId }),
        taskId,
        attemptId,
        now: createdAt,
        providerId: config.providerId,
        modelOrAgentId: config.modelOrAgentId,
        capabilityContractVersion: config.capabilityContractVersion,
        inputProjectionHash: hash({
          selectionProjection: request.body.selectionProjection,
          contextRevisionId: request.body.contextRevisionId,
          baseBoardRevision: request.body.baseBoardRevision,
        }),
        canonicalRequestHash: hash({ boardId: request.boardId, body: request.body }),
        idempotencyScope: {
          tenantId: config.tenantId,
          actorId: requestedByActorId ?? config.agentActorId,
          boardId: request.boardId,
          operation: "agent-task:create",
        },
        outboxEvent: eventDraft({
          config,
          eventId: identity.newId(),
          eventType: "agent.task.queued.v1",
          boardId: request.boardId,
          taskId,
          attemptId,
          createdAt,
        }),
      },
    };
  }
  if (current === undefined) return base;
  if (request.kind === "retry") {
    const createdAt = identity.now();
    const attempt = freshAttempt(current, config, identity);
    return {
      ...base,
      retry: {
        now: createdAt,
        freshAttempt: attempt,
        outboxEvent: eventDraft({
          config,
          eventId: `agent.task.queued.v1:${attempt.id}:0`,
          eventType: "agent.task.queued.v1",
          boardId: request.boardId,
          taskId: request.taskId,
          attemptId: attempt.id,
          createdAt,
          transition: { status: "queued", leaseVersion: 0 },
        }),
      },
    };
  }
  if (request.kind === "cancel") {
    const createdAt = identity.now();
    return {
      ...base,
      cancel: {
        now: createdAt,
        outboxEvent: eventDraft({
          config,
          eventId: `agent.attempt.terminal.v1:${current.attempt.attempt.id}:${current.attempt.leaseVersion}`,
          eventType: "agent.attempt.terminal.v1",
          boardId: request.boardId,
          taskId: request.taskId,
          attemptId: current.attempt.attempt.id,
          createdAt,
          transition: { status: "cancelled", leaseVersion: current.attempt.leaseVersion },
        }),
      },
    };
  }
  return base;
}

function cachedCurrentFacade(
  facade: AgentLifecycleTransportFacade,
  taskId: string,
  current: DurableTaskAttempt | undefined,
): AgentLifecycleTransportFacade {
  return {
    createQueuedTask: (input) => facade.createQueuedTask(input),
    getCurrentTaskAttempt: (requestedTaskId) => requestedTaskId === taskId
      ? Promise.resolve(current)
      : facade.getCurrentTaskAttempt(requestedTaskId),
    listTaskEventsAfter: (requestedTaskId, afterSequence) =>
      facade.listTaskEventsAfter(requestedTaskId, afterSequence),
    listCandidateSetsForTask: (requestedTaskId, actorId) =>
      facade.listCandidateSetsForTask(requestedTaskId, actorId),
    retryTask: (requestedTaskId, input) => facade.retryTask(requestedTaskId, input),
    cancelTask: (requestedTaskId, input) => facade.cancelTask(requestedTaskId, input),
  };
}

export function createPostgresLifecycleHandler(
  facade: AgentLifecycleTransportFacade,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
  generationInteractions?: GenerationInteractionBroker,
  requestedByActorId?: string,
) {
  return async (raw: unknown) => {
    let decoded: DecodedAgentLifecycleRequest | undefined;
    try {
      decoded = decodeAgentLifecycleRequest(raw);
    } catch {
      return handleAgentLifecycleRequest(raw, {
        facade,
        depsFor: () => trustedDeps(
          { kind: "read", boardId: "", taskId: "" },
          undefined,
          config,
          identity,
        ),
      });
    }
    const current = decoded.kind === "create"
      ? undefined
      : await facade.getCurrentTaskAttempt(decoded.taskId);
    const response = await handleAgentLifecycleRequest(raw, {
      facade: decoded.kind === "create"
        ? facade
        : cachedCurrentFacade(facade, decoded.taskId, current),
      depsFor: (request) => trustedDeps(request, current, config, identity, requestedByActorId),
    });
    if (decoded.kind === "cancel" && current !== undefined && response !== undefined && response.statusCode >= 200 && response.statusCode < 300) {
      generationInteractions?.cancelTask(current.task.task.requestedByActorId ?? current.task.task.actorId, decoded.taskId);
    }
    return response;
  };
}

function requestMethod(raw: unknown): string | undefined {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)["method"] as string | undefined
    : undefined;
}

function requestActorId(
  config: ProductRuntimeConfig,
  identity: ProductRequestIdentity | undefined,
): string | undefined {
  if (identity === undefined) {
    return config.devAuthEnabled && config.nodeEnv !== "production"
      ? config.callerActorId
      : undefined;
  }
  return typeof identity.actorId === "string"
    && identity.actorId.length > 0
    && identity.actorId.length <= 240
    ? identity.actorId
    : undefined;
}

function requestIdentity(
  config: ProductRuntimeConfig,
  identity: ProductRequestIdentity | undefined,
): ProductRequestIdentity | undefined {
  const actorId = requestActorId(config, identity);
  if (actorId === undefined) return undefined;
  return identity ?? {
    actorId,
    email: `${actorId}@development.invalid`,
    displayName: "Development User",
    authMethod: "development",
  };
}

function isProjectMembershipRequest(raw: unknown, projectId: string): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const path = (raw as Record<string, unknown>)["path"];
  if (typeof path !== "string") return false;
  const match = /^\/api\/projects\/([^/?]+)\/membership(?:\?|$)/u.exec(path);
  if (match?.[1] === undefined) return false;
  try {
    return decodeURIComponent(match[1]) === projectId;
  } catch {
    return false;
  }
}

function unauthenticatedRuntimeResponse() {
  return Promise.resolve({
    statusCode: 404,
    body: { rejection: { code: "resource_not_found", message: "Resource not found." } },
  });
}

function requiredRuntimeResponse<T>(response: T): Exclude<T, undefined> {
  if (response === undefined) throw new Error("Product runtime handler returned no response");
  return response as Exclude<T, undefined>;
}

function authenticatedConfig(config: ProductRuntimeConfig, actorId: string): ProductRuntimeConfig {
  return { ...config, callerActorId: actorId, devAuthEnabled: true };
}

export function createPostgresCandidateHandler(
  sql: SqlClient,
  config: ProductRuntimeConfig,
  identity: ProductRuntimeIdentitySource = DEFAULT_IDENTITY_SOURCE,
  native?: CandidateApplyNativeOptions,
) {
  const previewFacade = new PostgresCandidatePreviewFacade(sql);
  const applyFacade = new PostgresCandidateApplyFacade(sql, {
    async resolveCurrentStates(input) {
      if (input.preconditions.length === 0) return [];
      const error = new Error("immutable candidate preconditions are unavailable in the local Demo") as Error & {
        rejection: { code: string; message: string; detail: Record<string, unknown> };
      };
      error.rejection = {
        code: "immutable_state_unavailable",
        message: "The local Demo cannot resolve artifact, context, or design-system preconditions.",
        detail: { candidateSetId: input.candidateSet.id },
      };
      throw error;
    },
  }, native);
  return async (raw: unknown) => {
    if (requestMethod(raw) === "GET") {
      return handleCandidatePreviewRequest(raw, {
        facade: previewFacade,
        depsFor: () => ({ requesterActorId: config.agentActorId }),
      });
    }
    return handleCandidateApplyRequest(raw, {
      facadePorts: { atomicApply: applyFacade },
      depsFor: (request) => {
        const acceptedAt = identity.now();
        const commandId = identity.newId();
        return {
          boardId: request.boardId,
          commandId,
          clientTimestamp: acceptedAt,
          boardContext: {
            tenantId: config.tenantId,
            actor: { actorId: config.agentActorId, actorType: "agent" },
            transactionId: identity.newId(),
            acceptedAt,
            snapshotId: identity.newId(),
            outboxEventId: identity.newId(),
            correlationId: `candidate-apply:${request.candidateSetId}`,
          },
        };
      },
    });
  };
}

function withoutArtifactCapabilities(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !Object.hasOwn(raw, "artifactCapabilities")) return raw;
  const { artifactCapabilities: _capabilities, ...transport } = raw as Record<string, unknown>;
  void _capabilities;
  return transport;
}

export function createPostgresRuntimeComposition(
  config: ProductRuntimeConfig,
  httpFactory: PostgresRuntimeHttpFactory,
  options: PostgresRuntimeCompositionOptions = {},
): RuntimeComposition<PostgresRuntimePool> {
  const generationInteractions = new GenerationInteractionBroker();
  return {
    async openPool() {
      const pool = new Pool({
        connectionString: config.databaseUrl,
        max: config.databasePoolSize,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
      });
      pool.on("error", (error) => {
        logRuntimeLoopError("postgres-pool", error);
      });
      return { pool, sql: createPgSqlClient(pool), close: () => pool.end() };
    },
    async migrate(resource) {
      await migratePostgresPersistence(resource.sql);
      await ensureWorkspaceBaseline(resource.sql, config);
    },
    async recover(resource) {
      await recoverUndoLineageProjection(resource.sql);
    },
    async buildLifecycle(resource) {
      const facade = new PostgresAgentLifecycleFacade(resource.sql);
      const adapter = new PostgresPersistenceAdapter(resource.sql);
      const artifactStore = new PostgresPrototypeArtifactStore(resource.sql);
      const canvasStore = new PostgresCanvasStore(resource.sql);
      const workflowGraphStore = new PostgresWorkflowGraphStore(resource.sql);
      const workflowScheduleStore = new PostgresWorkflowScheduleStore(resource.sql);
      const workflowBranchDecisions = new PostgresWorkflowBranchDecisionStore(resource.sql);
      const agentOrchestrationStore = new PostgresAgentOrchestrationStore(resource.sql);
      const projectContextStore = new PostgresProjectContextStore(resource.sql);
      const researchSourceStore = new PostgresResearchSourceStore(resource.sql);
      const researchFolderStore = new PostgresResearchFolderStore(resource.sql);
      const imageArtifactStore = new PostgresImageArtifactStore(resource.sql);
      const generationImages: GenerationImageReader = {
        readGenerationImage: async (projectId, revisionId, actorId) => {
          const content = await imageArtifactStore.readContent(projectId, revisionId, actorId);
          if (content === undefined || content.record.artifact.deletedAt !== undefined || content.record.artifact.projectId !== projectId
            || content.record.revision.id !== revisionId || !["image/png", "image/jpeg", "image/webp", "image/svg+xml"].includes(content.record.mediaType)) return undefined;
          const inspected = inspectImageBytes(content.bytes, content.record.mediaType, content.record.mediaType === "image/svg+xml");
          const raster = inspected.mediaType === "image/svg+xml"
            ? ensureRasterWorkflowImage(inspected)
            : { ...inspected, mediaType: inspected.mediaType };
          return { revisionId, mediaType: raster.mediaType, base64: Buffer.from(raster.bytes).toString("base64"), width: raster.width, height: raster.height };
        },
      };
      const projectMembershipStore = new PostgresProjectMembershipStore(resource.sql);
      const projectShareLinkStore = new PostgresProjectShareLinkStore(resource.sql);
      const projectApiTokenStore = new PostgresProjectApiTokenStore(resource.sql);
      const projectWebhookStore = new PostgresProjectWebhookStore(resource.sql);
      const canvasCommentStore = new PostgresCanvasCommentStore(resource.sql);
      const userModelConnectionStore = new PostgresUserModelConnectionStore(resource.sql);
      const projectContextSaveFacade = new PostgresProjectContextSaveFacade(resource.sql, { shareAcrossProjectBoards: true, legacyBoardId: config.boardId });
      const draftSaveFacade = new PostgresPrototypeDraftSaveFacade(resource.sql);
      const boardService = new BoardService(adapter);
      const relayLoop = new RelayLoop(adapter, config.relayPollMs);
      await relayLoop.drainInitial();
      const blobStore = new PostgresA26BlobStore(resource.sql);
      const webhookSigningKey = config.webhookSigningKeyFile === undefined
        ? undefined
        : await readProjectWebhookSigningKey(config.webhookSigningKeyFile);
      const modelCredentialCipher = config.modelConnectionEncryptionKeyFile === undefined
        ? undefined
        : await loadModelCredentialCipher(config.modelConnectionEncryptionKeyFile);
      const htmlAppInspector = config.browserRunnerUrl === undefined || config.browserRunnerTokenFile === undefined
        ? undefined : new HttpHtmlAppInspector({ baseUrl: config.browserRunnerUrl, tokenFile: config.browserRunnerTokenFile, timeoutMs: config.browserRunnerTimeoutMs });
      let githubCopilot: GitHubCopilotIntegration | undefined;
      let copilotConnections: GitHubCopilotConnectionService | undefined;
      if (config.githubCopilot !== undefined) {
        if (modelCredentialCipher === undefined) throw new Error("GitHub Copilot requires account credential encryption.");
        const store = new PostgresGitHubCopilotConnectionStore(resource.sql);
        const client = await GitHubCopilotOAuthClient.create(config.githubCopilot);
        copilotConnections = new GitHubCopilotConnectionService(store, {
          ...(htmlAppInspector === undefined ? {} : { htmlAppInspector }),
          tenantId: config.tenantId, cipher: modelCredentialCipher, now,
          refreshCredential: (credential) => client.refreshCredential(credential),
        });
        githubCopilot = { connections: copilotConnections, oauth: new GitHubCopilotOAuthService(store, copilotConnections, client, config.tenantId) };
      }
      const userModelConnections = new UserModelConnectionService(userModelConnectionStore, {
        ...(htmlAppInspector === undefined ? {} : { htmlAppInspector }),
        ...(copilotConnections === undefined ? {} : { copilot: copilotConnections }),
        tenantId: config.tenantId,
        ...(modelCredentialCipher === undefined ? {} : { cipher: modelCredentialCipher }),
        allowLoopbackHttp: config.nodeEnv !== "production",
        now,
      });
      const userModelConnectionHandler = createUserModelConnectionHandler(userModelConnections);
      const accountModels = options.accountModels ?? {
        async resolveRoute(actorId: string) {
          const copilot = await copilotConnections?.status(actorId);
          if (copilot?.selected) {
            if (!copilot.authorized || !copilot.model) throw new Error("Reconnect GitHub Copilot before editing.");
            return { providerId: "github-copilot", modelOrAgentId: copilot.model };
          }
          const connection = await userModelConnections.get(actorId);
          return connection === undefined ? undefined : { providerId: "account-model-connection", modelOrAgentId: connection.model };
        },
        providerFor: (actorId: string) => userModelConnections.providerFor(actorId),
      };
      const aerialOptions = {
        ...(htmlAppInspector === undefined ? {} : { htmlAppInspector }),
        baseUrl: config.aerialBaseUrl,
        apiKeyFile: config.aerialApiKeyFile!,
        model: config.modelOrAgentId,
        timeoutMs: config.aerialTimeoutMs,
      };
      const generationProvider = config.providerMode === "aerial"
        ? inspectedHtmlGenerationProvider(new AerialPrototypeGenerationProvider(aerialOptions), htmlAppInspector)
        : deterministicPrototypeGenerationProvider;
      const rawSemanticEditProvider = config.providerMode === "aerial"
        ? new AerialPrototypeSemanticEditProvider(aerialOptions)
        : deterministicPrototypeSemanticEditProvider;
      const semanticEditProvider: PrototypeSemanticEditProvider = {
        id: rawSemanticEditProvider.id,
        edit(input) {
          return rawSemanticEditProvider.edit(input);
        },
      };
      const nativeRenderer = options.nativeExportRenderer ?? new CompositeNativeExportRenderer(
        config.browserRunnerUrl === undefined || config.browserRunnerTokenFile === undefined ? undefined : new HttpNativeExportRenderer({
          baseUrl: config.browserRunnerUrl, tokenFile: config.browserRunnerTokenFile, timeoutMs: config.browserRunnerTimeoutMs,
        }));
      const nativeExportConcurrency = new NativeExportConcurrency(2);
      const nativeGenerationReviewer = options.nativeExportRenderer !== undefined || config.browserRunnerUrl !== undefined && config.browserRunnerTokenFile !== undefined
        ? new RenderedNativeGenerationReviewer(nativeRenderer) : undefined;
      const provider = new PrototypeCandidateLifecycleProvider(
        adapter,
        artifactStore,
        projectContextStore,
        blobStore,
        semanticEditProvider,
        agentOrchestrationStore,
        config,
        undefined,
        async (task, attempt) => {
          if (task.requestedByActorId === undefined) throw new Error("Account editing task is missing its authenticated requester.");
          const route = await accountModels.resolveRoute(task.requestedByActorId);
          if (route === undefined) throw new Error("Connect an account model before editing this artifact.");
          if (route.providerId !== attempt.providerId || route.modelOrAgentId !== attempt.modelOrAgentId) throw new Error("The selected account model changed while this edit was queued. Retry with the selected model.");
          return new AccountPrototypeSemanticEditProvider(accountModels.providerFor(task.requestedByActorId));
        },
        generationInteractions,
        (taskId) => facade.getCurrentTaskAttempt(taskId),
        generationImages,
        { store: new PostgresEditableArtifactStore(resource.sql), ...(nativeGenerationReviewer === undefined ? {} : { reviewer: nativeGenerationReviewer }), async provider(task, attempt) {
          if (task.requestedByActorId === undefined) return generationProvider;
          const route = await accountModels.resolveRoute(task.requestedByActorId);
          if (route === undefined || route.providerId !== attempt.providerId || route.modelOrAgentId !== attempt.modelOrAgentId) throw new Error("The selected account model changed while this native edit was queued.");
          return accountModels.providerFor(task.requestedByActorId);
        }, resources(task) {
          // Candidate application runs under the recorded service actor after
          // authorizing the applicant. Keep its private uploads in that scope.
          const actor = { tenantId: config.tenantId, projectId: config.projectId, actorId: task.actorId };
          const store = new PostgresArtifactResourceStore(resource.sql, {
            async authorize(tx, scope) {
              if (task.actorId !== config.agentActorId || task.projectId !== config.projectId || scope.actorId !== actor.actorId || scope.projectId !== actor.projectId || scope.tenantId !== actor.tenantId) throw new PlacementMutationError(403, "project_write_forbidden", "Native task resource scope changed.");
              if (task.requestedByActorId !== undefined) {
                const membership = await tx.query("SELECT role FROM project_membership WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 FOR SHARE", [actor.tenantId, actor.projectId, task.requestedByActorId]);
                if (!["owner", "editor"].includes(String(membership.rows[0]?.["role"]))) throw new PlacementMutationError(403, "project_write_forbidden", "Native task editing permission is no longer available.");
              }
            },
            admitDocument: options.nativeArtifactAdmission ?? ((document, read) => admitNativeArtifactResources(document, read, { validateFontSources: validatePosterFontSources })),
          });
          return {
            async stageResource(ref, bytes) {
              const staged = await store.upload({ schemaVersion: 1, uploadId: randomUUID(), resource: ref, dataBase64: Buffer.from(bytes).toString("base64") }, actor);
              return { hash: staged.resource.hash, source: { kind: "upload", uploadId: staged.uploadId } };
            },
            async readResource(ref) {
              const revisionId = task.selectionProjection.selectedArtifactRevisionId;
              const revision = revisionId === undefined ? undefined : await new PostgresEditableArtifactStore(resource.sql).getRevision(revisionId);
              if (!revision || revision.projectId !== task.projectId) throw new Error("The native task's pinned resource is unavailable.");
              return (await store.read(ref.hash, { kind: "revision", artifactId: revision.artifactId, revisionId: revision.revisionId }, actor)).bytes;
            },
            async readResourceBinding(binding) {
              return store.read(binding.hash, binding.source, actor);
            },
          };
        } },
      );
      const service = new AgentLifecycleService(facade, provider, {
        now,
        computeFinalRequestHash: (taskAttempt) => hash(taskAttempt),
      });
      const agentWorkerClock = new RealWorkerClock();
      const agentWorker = new AgentLifecycleWorker(service, {
        clock: agentWorkerClock,
        heartbeat: facade,
        getCurrentTaskAttempt: (taskId) => facade.getCurrentTaskAttempt(taskId),
        mintLeaseToken: randomUUID,
        owner: config.workerOwner,
        leaseMs: config.workerLeaseMs,
        heartbeatMs: config.workerHeartbeatMs,
        idleBackoffMs: config.workerIdleBackoffMs,
        maxBackoffMs: 5_000,
        stopDrainTimeoutMs: 15_000,
        onStopAbort: () => {
          generationInteractions.close();
          agentWorkerClock.wake();
        },
        onPollError: (error, backoffMs) => {
          logRuntimeLoopError("agent-lifecycle-worker", error, { backoffMs });
        },
      });
      const workspacePort: Parameters<typeof createWorkspaceReadHandler>[0] = {
        generationRuns: new PostgresGenerationRunStore(resource.sql),
        readGenerationImage: generationImages.readGenerationImage,
        getLatestBoardSnapshot: (boardId) => adapter.getLatestBoardSnapshot(boardId),
        readArtifactPlacement: (projectId, artifactId, revisionId) => new PostgresArtifactLibraryReader(resource.sql, {
          tenantId: config.tenantId, projectId, legacyBoardId: config.boardId, canWrite: false,
        }).readPlacement(artifactId, revisionId),
        readArtifactPlacementsBatch: (projectId, requests) => new PostgresArtifactLibraryReader(resource.sql, {
          tenantId: config.tenantId, projectId, legacyBoardId: config.boardId, canWrite: false,
        }).readPlacementsBatch(requests),
        getProjectContextRevision: (projectId, revisionId) => projectContextStore.getRevision(projectId, revisionId),
        getDesignSystemProjection: (projectId, revisionId) => projectContextStore.getDesignSystemProjection(projectId, revisionId),
        getArtifact: (artifactId) => artifactStore.getArtifact(artifactId),
        getRevision: (revisionId) => artifactStore.getRevision(revisionId),
        listArtifactRevisions: (artifactId) => artifactStore.listArtifactRevisions(artifactId),
        commitDraftSave: (input) => draftSaveFacade.saveDraft(input),
        markRevisionKept: (artifactId, revisionId) => artifactStore.markRevisionKept(artifactId, revisionId),
        discardDraft: (artifactId, revisionId, deletedAt) => artifactStore.discardDraft(artifactId, revisionId, deletedAt),
        applyCommand: (command, context) => boardService.applyCommand(command, context),
      };
      const folderSynthesisProvider = config.providerMode === "aerial"
        ? new AerialResearchFolderSynthesisProvider(aerialOptions)
        : deterministicResearchFolderSynthesisProvider;
      const uiRenderer = config.browserRunnerUrl === undefined || config.browserRunnerTokenFile === undefined
        ? undefined
        : new HttpUiDeliverableRenderer({
          baseUrl: config.browserRunnerUrl,
          tokenFile: config.browserRunnerTokenFile,
          timeoutMs: config.browserRunnerTimeoutMs,
        });
      const createProjectRuntime = (config: ProductRuntimeConfig) => {
      const nativeExportActor = (identity: ProductRequestIdentity, workflowRunId?: string): NativeExportActor => ({ tenantId: config.tenantId, projectId: config.projectId, actorId: identity.actorId,
        authorization: { authMethod: identity.authMethod, ...(identity.apiTokenId === undefined ? {} : { apiTokenId: identity.apiTokenId }),
          ...(identity.apiTokenProjectId === undefined ? {} : { apiTokenProjectId: identity.apiTokenProjectId }), ...(identity.apiTokenScope === undefined ? {} : { apiTokenScope: identity.apiTokenScope }),
          ...(workflowRunId === undefined ? {} : { workflowRunId }) } });
      const nativeExports = new PostgresNativeExportStore(resource.sql, {
        async authorize(tx, actor, mode) {
          if (mode === "write" && actor.authorization.workflowRunId !== undefined) {
            const run = (await tx.query("SELECT status,cancel_requested_at,created_by FROM workflow_run WHERE project_id=$1 AND run_id=$2 FOR SHARE", [actor.projectId, actor.authorization.workflowRunId])).rows[0];
            if (run?.["status"] !== "running" || run["cancel_requested_at"] !== null || run["created_by"] !== actor.actorId) throw new NativeExportStoreError(409, "artifact_export_workflow_inactive", "The originating Workflow is no longer running.");
          }
          const identity: ProductRequestIdentity = { actorId: actor.actorId, email: "", displayName: "", ...actor.authorization };
          if (mode === "write") await authorizeProjectWrite(tx, actor, identity, config.agentActorId);
          else await authorizeArtifactLibraryRead(tx, actor, identity, config.agentActorId);
        },
        admitDocument: options.nativeArtifactAdmission ?? ((document, read) => admitNativeArtifactResources(document, read, { validateFontSources: validatePosterFontSources })),
      });
      const nativeExportWorker = new NativeExportWorker(nativeExports, nativeRenderer, config, nativeExportConcurrency);
      const workflowRunStore = new PostgresWorkflowRunStore(resource.sql, {
        tenantId: config.tenantId,
        boardId: config.boardId,
      }, async (tx, run) => {
        if (run.createdBy === config.agentActorId || config.devAuthEnabled && config.nodeEnv !== "production") return;
        try {
          await authorizeProjectWrite(tx, { tenantId: config.tenantId, projectId: run.projectId, actorId: run.createdBy },
            { actorId: run.createdBy, email: "", displayName: "", authMethod: "google" }, config.agentActorId);
        } catch (error) {
          if (error instanceof PlacementMutationError) throw new WorkflowBlockExecutionError(error.code, error.message, false);
          throw error;
        }
      });
      const projectAccess = new ProjectAccessAuthorizer(projectMembershipStore, config, now, false);
      const projectApiTokenHandler = createProjectApiTokenHandler(
        projectApiTokenStore,
        { tenantId: config.tenantId, projectId: config.projectId },
        { now, newId: randomUUID, newSecret: mintProjectApiTokenSecret },
      );
      const projectWebhookHandler = createProjectWebhookHandler(
        projectWebhookStore,
        {
          tenantId: config.tenantId,
          projectId: config.projectId,
          production: config.nodeEnv === "production",
          ...(webhookSigningKey === undefined ? {} : { signingKey: webhookSigningKey }),
        },
        { now, newId: randomUUID },
      );
      const projectShareLinkHandler = createProjectShareLinkHandler(
        projectShareLinkStore,
        {
          readTarget: async (link) => {
            if (link.target.kind === "artifact_revision") {
              const projected = await workspacePort.readArtifactPlacement?.(config.projectId, link.target.artifactId, link.target.revisionId);
              if (projected === undefined) return undefined;
              const artifact = await new PostgresEditableArtifactStore(resource.sql).getArtifact(link.target.artifactId);
              const revision = projected.revision;
              if (
                artifact === undefined
                || revision === undefined
                || artifact.deletedAt !== undefined
                || artifact.projectId !== config.projectId
                || revision.projectId !== config.projectId
                || revision.artifactId !== link.target.artifactId
              ) return undefined;
              return { kind: "artifact_revision", artifact, revision };
            }
            const canvas = await canvasStore.get(config.tenantId, config.projectId, link.target.boardId, { includeDeleted: true });
            if (canvas?.deletedAt !== undefined) return undefined;
            const snapshot = await adapter.getBoardSnapshot(link.target.snapshotId);
            if (
              snapshot === undefined
              || snapshot.boardId !== link.target.boardId
              || snapshot.boardSequence !== link.target.boardSequence
              || snapshot.document.projectId !== config.projectId
            ) return undefined;
            return {
              kind: "board_snapshot",
              workspace: await buildWorkspaceProjection(
                workspacePort,
                snapshot,
                config.projectId,
                link.target.boardId,
              ),
            };
          },
        },
        { tenantId: config.tenantId, projectId: config.projectId },
        { now, newId: randomUUID },
      );
      const projectMembershipHandler = createProjectMembershipHandler(
        projectMembershipStore,
        projectAccess,
        { tenantId: config.tenantId, projectId: config.projectId },
        { now, newId: randomUUID },
      );
      const canvasCommentHandlerFor = (boardId: string) => createCanvasCommentHandler(
        canvasCommentStore,
        {
          tenantId: config.tenantId,
          projectId: config.projectId,
          ...(boardId === config.boardId ? {} : { boardId }),
          getLiveElementIds: async () => {
            const snapshot = await adapter.getLatestBoardSnapshot(boardId);
            return snapshot === undefined ? undefined : Object.keys(snapshot.document.elements);
          },
        },
        { now, newId: randomUUID },
      );
      const presenceCoordinator = new ProjectPresenceCoordinator();
      const projectPresenceHandlerFor = (boardId: string) => createProjectPresenceHandler(
        presenceCoordinator,
        { projectId: config.projectId, boardId },
      );
      const agentPresenceHandler = createPresenceRequestHandler({ port: adapter });
      const canvasSummary = async (
        boardId: string,
        preloaded?: {
          snapshot?: { document: BoardDocument; createdAt: ISODateTime };
          prototypes?: readonly unknown[];
        },
      ): Promise<CanvasSummary | undefined> => {
        const snapshot = preloaded?.snapshot ?? await adapter.getLatestBoardSnapshot(boardId);
        if (snapshot === undefined || snapshot.document.projectId !== config.projectId) return undefined;
        const record = await canvasStore.get(config.tenantId, config.projectId, boardId, { includeDeleted: true });
        if (record?.deletedAt !== undefined) return undefined;
        if (record === undefined && boardId !== config.boardId) return undefined;
        const prototypes = Object.values(snapshot.document.elements).filter((element) => element.type === "ui" || element.type === "diagram" || element.type === "poster" || element.type === "model3d");
        let placements: Array<{ revision?: { document?: unknown; createdBy?: string } } | undefined>;
        if (preloaded?.prototypes !== undefined && preloaded.prototypes.length === prototypes.length) {
          placements = preloaded.prototypes as Array<{ revision?: { document?: unknown; createdBy?: string } } | undefined>;
        } else {
          placements = prototypes.length === 0
            ? []
            : await workspacePort.readArtifactPlacementsBatch!(
                config.projectId,
                prototypes.map((element) => ({ artifactId: element.artifactId, revisionId: element.artifactRevisionId })),
              );
        }
        const firstRevision = placements[0]?.revision;
        const firstDocument = firstRevision?.document as { name?: string } | undefined;
        const counts = { app: 0, web: 0, diagram: 0, poster: 0, scene: 0 };
        for (let i = 0; i < prototypes.length; i++) {
          const element = prototypes[i]!;
          const doc = placements[i]?.revision?.document as { kind?: unknown; preset?: unknown; schemaVersion?: unknown } | undefined;
          if (doc === undefined || (doc.schemaVersion !== undefined && doc.schemaVersion !== 1)) continue;
          if (element.type === "ui" && (doc.kind === "ui" || doc.kind === "html")) {
            if (doc.preset === "mobile") counts.app += 1;
            else counts.web += 1;
          } else if (element.type === "diagram" && doc.kind === "diagram") {
            counts.diagram += 1;
          } else if (element.type === "poster" && doc.kind === "poster") {
            counts.poster += 1;
          } else if (element.type === "model3d" && doc.kind === "scene") {
            counts.scene += 1;
          }
        }
        const generation = await canvasStore.generationSummary(config.tenantId, config.projectId, boardId);
        return {
          ...(record ?? { tenantId: config.tenantId, projectId: config.projectId, canvasId: boardId, title: firstDocument?.name ?? "Previous canvas", intent: "", createdBy: firstRevision?.createdBy ?? config.agentActorId, createdAt: snapshot.document.createdAt }),
          updatedAt: [record?.createdAt ?? snapshot.createdAt, snapshot.createdAt, generation.updatedAt ?? snapshot.createdAt].sort().at(-1)!,
          prototypeCount: prototypes.length,
          categoryCounts: counts,
          ...(generation.generationActivity === undefined ? {} : { generationActivity: generation.generationActivity }),
        };
      };
      const canvasSummaryFromBody = (
        boardId: string,
        body: Record<string, unknown>,
      ): Promise<CanvasSummary | undefined> => {
        const board = body["board"] as BoardDocument | undefined;
        const prototypes = Array.isArray(body["prototypes"]) ? body["prototypes"] : undefined;
        if (board !== undefined && typeof board === "object" && typeof board.updatedAt === "string") {
          return canvasSummary(boardId, {
            snapshot: { document: board, createdAt: board.updatedAt as ISODateTime },
            ...(prototypes === undefined ? {} : { prototypes }),
          });
        }
        return canvasSummary(boardId);
      };
      const resolveBoard = async (raw: unknown) => {
        const scope = canvasBoardScope(raw, config.boardId);
        if (scope === undefined) return undefined;
        const canvas = await canvasStore.get(config.tenantId, config.projectId, scope.boardId, { includeDeleted: true });
        if (canvas?.deletedAt !== undefined || (scope.boardId !== config.boardId && canvas === undefined)) return undefined;
        const ownerProjectId = await adapter.resolveBoardProjectId(scope.boardId);
        return ownerProjectId === config.projectId ? scope : undefined;
      };
      const boardNotFound = () => ({ statusCode: 404, body: { rejection: { code: "workspace_not_found", message: "Canvas was not found." } } });
      const canvasCollection = (actorId: string) => createCanvasCollectionHandler({
        async list() {
          const canvases = await canvasStore.list(config.tenantId, config.projectId);
          const legacySnapshot = !canvases.some((canvas) => canvas.canvasId === config.boardId)
            ? await adapter.getLatestBoardSnapshot(config.boardId)
            : undefined;
          if (legacySnapshot !== undefined) {
            const legacy = await canvasSummary(config.boardId, { snapshot: legacySnapshot });
            if (legacy !== undefined && (Object.keys(legacySnapshot.document.elements).length > 0 || legacy.generationActivity !== undefined)) canvases.push(legacy);
          }
          return canvases.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.canvasId.localeCompare(right.canvasId));
        },
        async create(input) {
          if (input.canvasId === config.boardId) throw Object.assign(new Error("The original Canvas already exists."), { code: "invalid_input" });
          const result = await resource.sql.transaction(async (tx) => {
            const bound = bindSqlClientToTransaction(tx);
            const existing = await new PostgresPersistenceAdapter(bound).getLatestBoardSnapshot(input.canvasId);
            if (existing !== undefined && existing.document.projectId !== config.projectId) throw Object.assign(new Error("Canvas id is unavailable."), { code: "idempotency_conflict" });
            await ensureWorkspaceBaseline(bound, { ...config, boardId: input.canvasId });
            return new PostgresCanvasStore(bound).create({ ...input, tenantId: config.tenantId, projectId: config.projectId });
          });
          const canvas = await canvasSummary(result.canvas.canvasId);
          if (canvas === undefined) throw new Error("Created Canvas could not be read.");
          return { canvas, replayed: result.replayed };
        },
        async delete(canvasId) {
          const legacy = canvasId === config.boardId ? await canvasSummary(canvasId) : undefined;
          return resource.sql.transaction(async (tx) => {
            await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify([config.tenantId, config.projectId, canvasId])}`]);
            const store = new PostgresCanvasStore(bindSqlClientToTransaction(tx));
            const existing = await store.get(config.tenantId, config.projectId, canvasId, { includeDeleted: true });
            if (existing?.deletedAt !== undefined) return true;
            if (existing === undefined) {
              if (legacy === undefined) return false;
              await store.create(legacy);
            }
            // The lifecycle lock also covers legacy boards without a canvas catalog record.
            const deleted = await store.delete(config.tenantId, config.projectId, canvasId, now());
            const active = await tx.query(
              `SELECT generation_id FROM canvas_generation_run
               WHERE tenant_id = $1 AND project_id = $2 AND board_id = $3
                 AND status = 'running' AND lease_expires_at > clock_timestamp() LIMIT 1`,
              [config.tenantId, config.projectId, canvasId],
            );
            if (active.rowCount > 0) throw Object.assign(new Error("Canvas generation is still running."), { code: "canvas_busy" });
            return deleted;
          });
        },
      }, { projectId: config.projectId, actorId, now });
      const authorizeRequest = async (
        raw: unknown,
        suppliedIdentity: ProductRequestIdentity | undefined,
      ): Promise<AuthorizedRuntimeRequest> => {
        const identity = requestIdentity(config, suppliedIdentity);
        if (identity === undefined) {
          return { status: "denied", response: await unauthenticatedRuntimeResponse() };
        }
        const authorization = await projectAccess.authorize(raw, identity);
        if (authorization.status !== "allowed") {
          return { status: "denied", response: projectAccessDeniedResponse(authorization) };
        }
        return { status: "allowed", identity, access: authorization.access };
      };
      const workspaceHandlerFor = (actorId: string, boardId: string, identity: ProductRequestIdentity) => {
        const authorizeProject = (projectId: string) => projectId === config.projectId;
        const resourceOptions: ArtifactResourceStoreOptions = {
          async authorize(tx, actor, mode) {
            if (actor.actorId !== identity.actorId) throw new PlacementMutationError(403, "project_write_forbidden", "Resource actor does not match the authenticated identity.");
            if (mode === "write") await authorizeProjectWrite(tx, actor, identity, config.agentActorId);
            else await authorizeArtifactLibraryRead(tx, actor, identity, config.agentActorId);
          },
          admitDocument: options.nativeArtifactAdmission ?? ((document, read) => admitNativeArtifactResources(document, read, { validateFontSources: validatePosterFontSources })),
        };
        const workspaceLifecycleHandler = createWorkspaceReadHandler({ ...workspacePort,
          generationRuns: new PostgresGenerationRunStore(resource.sql, undefined, tx =>
            authorizeProjectWrite(tx, { tenantId: config.tenantId, projectId: config.projectId, actorId }, identity, config.agentActorId)),
          async readNativeGeneration(generationId, generationActorId) {
            const receipt = await adapter.getIdempotencyRecord({ tenantId: config.tenantId, actorId: generationActorId, operation: "artifact-mutation-v1", boardId }, generationId);
            return receipt?.result as unknown as Awaited<ReturnType<NonNullable<WorkspaceProductPort["readNativeGeneration"]>>>;
          },
          readNativeGenerationResource: binding => new PostgresArtifactResourceStore(resource.sql, resourceOptions).read(binding.hash, binding.source, { tenantId: config.tenantId, projectId: config.projectId, actorId }),
          async stageNativeGenerationResource(ref, bytes) {
            const staged = await new PostgresArtifactResourceStore(resource.sql, resourceOptions).upload({ schemaVersion: 1, uploadId: randomUUID(), resource: ref, dataBase64: Buffer.from(bytes).toString("base64") }, { tenantId: config.tenantId, projectId: config.projectId, actorId });
            return { hash: staged.resource.hash, source: { kind: "upload", uploadId: staged.uploadId } };
          },
          commitNativeGeneration: (mutation, artifactCapabilities, fence, variant) => commitNativeGeneration(resource.sql, fence, sql => new PostgresArtifactMutationFacade(sql, {
            authorize: (tx, current) => authorizePlacementMutation(tx, current, identity, config.agentActorId), resources: resourceOptions, now,
          }).createGenerated(mutation, { tenantId: config.tenantId, projectId: config.projectId, boardId, actorId,
            actorType: identity.authMethod === "service" ? "agent" : "human", artifactCapabilities }, variant)),
        }, {
          projectId: config.projectId,
          boardId,
          ...(boardId === config.boardId ? {} : { idempotencyScope: boardId }),
          tenantId: config.tenantId,
          actorId,
          enabledModelIds: config.enabledModelIds,
        }, undefined, actorId === config.agentActorId ? generationProvider : accountModels.providerFor(actorId), uiRenderer, nativeGenerationReviewer);
        const projectContextHandler = createProjectContextHandler(
          projectContextStore,
          projectContextSaveFacade,
          {
            tenantId: config.tenantId,
            projectId: config.projectId,
            boardId,
            actorId,
            authorizeProject,
            now,
            newId: randomUUID,
          },
        );
        const researchSourceHandler = createResearchSourceHandler(researchSourceStore, {
          projectId: config.projectId,
          actorId,
          authorizeProject,
          now,
          newId: randomUUID,
        }, options.researchUrlImporter, options.youtubeTranscriptImporter);
        const researchFolderHandler = createResearchFolderHandler(
          researchFolderStore,
          researchSourceHandler,
          {
            projectId: config.projectId,
            actorId,
            authorizeProject,
            now,
            newId: randomUUID,
          },
        );
        const researchFolderSynthesisHandler = createResearchFolderSynthesisHandler(
          researchFolderStore,
          researchSourceStore,
          folderSynthesisProvider,
          {
            projectId: config.projectId,
            actorId,
            authorizeProject,
            allowedModelIds: config.enabledModelIds,
            defaultModelId: config.modelOrAgentId,
            timeoutMs: config.aerialTimeoutMs,
            now,
            newId: randomUUID,
          },
        );
        const imageAssetHandler = createImageAssetHandler(imageArtifactStore, {
          projectId: config.projectId,
          actorId,
          authorizeProject,
        });
        return (raw: unknown, signal?: AbortSignal, ...callbacks: GenerationRequestCallbacks) => {
          const path = typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)["path"]
            : undefined;
          if (typeof path === "string" && /^\/api\/projects\/[^/]+\/context(?:\?|$)/u.test(path)) return projectContextHandler(raw);
          const closedRaw = withoutArtifactCapabilities(raw);
          if (typeof path === "string" && /^\/api\/projects\/[^/]+\/research-sources(?:\/|\?|$)/u.test(path)) return researchSourceHandler(closedRaw);
          if (typeof path === "string" && /^\/api\/projects\/[^/]+\/research-folders\/[^/]+\/syntheses(?:\/|\?|$)/u.test(path)) {
            if (actorId !== config.agentActorId && !(config.devAuthEnabled && config.nodeEnv !== "production")
              && (raw as Record<string, unknown>)["method"] === "POST") {
              return Promise.resolve({ statusCode: 422, body: { rejection: {
                code: "account_model_not_supported",
                message: "Folder synthesis does not yet support personal model connections.",
              } } });
            }
            return researchFolderSynthesisHandler(closedRaw);
          }
          if (typeof path === "string" && /^\/api\/projects\/[^/]+\/research-folders(?:\/|\?|$)/u.test(path)) return researchFolderHandler(closedRaw);
          if (typeof path === "string" && /^\/api\/projects\/[^/]+\/image-assets(?:\/|\?|$)/u.test(path)) return imageAssetHandler(closedRaw);
          return workspaceLifecycleHandler(raw, undefined, signal, ...callbacks);
        };
      };
      const workspaceHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity, signal, onProgress, onInteraction, onClaimed) => {
        const closedRaw = withoutArtifactCapabilities(raw);
        if (isUserModelConnectionRequest(closedRaw)) {
          return userModelConnectionHandler(closedRaw, requestIdentity(config, suppliedIdentity), signal, onProgress, onInteraction);
        }
        if (isProjectWebhookRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          if (identity === undefined) return unauthenticatedRuntimeResponse();
          const authorization = await projectAccess.authorize(closedRaw, identity);
          return authorization.status === "allowed"
            ? projectWebhookHandler(closedRaw, identity, authorization.access)
            : projectAccessDeniedResponse(authorization);
        }
        if (isProjectApiTokenRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          if (identity === undefined) return unauthenticatedRuntimeResponse();
          const access = await projectAccess.resolve(identity);
          return access === undefined
            ? projectAccessDeniedResponse({ status: "not_found" })
            : projectApiTokenHandler(closedRaw, identity, access);
        }
        if (isProjectMembershipManagementRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          return identity === undefined
            ? unauthenticatedRuntimeResponse()
            : projectMembershipHandler(closedRaw, identity);
        }
        if (isProjectShareLinkRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          if (identity === undefined) return unauthenticatedRuntimeResponse();
          const access = await projectAccess.resolve(identity);
          if (access === undefined) return projectAccessDeniedResponse({ status: "not_found" });
          try { return await projectShareLinkHandler(closedRaw, identity, access); }
          catch (error) {
            if (error instanceof ArtifactLibraryReadError) return artifactLibraryRejection(error.statusCode, error.code, error.message);
            throw error;
          }
        }
        if (isCanvasCommentRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          if (identity === undefined) return unauthenticatedRuntimeResponse();
          const access = await projectAccess.resolve(identity);
          if (access === undefined) return projectAccessDeniedResponse({ status: "not_found" });
          const scope = await resolveBoard(closedRaw);
          if (scope === undefined) return boardNotFound();
          return canvasCommentHandlerFor(scope.boardId)(closedRaw, identity, access);
        }
        if (isProjectPresenceRequest(closedRaw)) {
          const identity = requestIdentity(config, suppliedIdentity);
          if (identity === undefined) return unauthenticatedRuntimeResponse();
          const access = await projectAccess.resolve(identity);
          if (access === undefined) return projectAccessDeniedResponse({ status: "not_found" });
          const scope = await resolveBoard(closedRaw);
          if (scope === undefined) return boardNotFound();
          return projectPresenceHandlerFor(scope.boardId)(closedRaw, identity, access, signal);
        }
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        if (isProjectMembershipRequest(raw, config.projectId)) {
          return projectAccessResponse(authorized.access);
        }
        if (isCanvasCollectionRequest(raw)) {
          const response = await canvasCollection(authorized.identity.actorId)(raw);
          if (authorized.identity.authMethod === "api_token" && typeof response.body === "object" && response.body && "canvases" in response.body) {
            const readOnly = authorized.identity.apiTokenScope === "read" || !authorized.access.capabilities.edit;
            return { ...response, body: { ...response.body, readOnly } };
          }
          return response;
        }
        if (isNativeExportRequest(raw)) return createNativeExportHandler(nativeExports, nativeExportActor(authorized.identity))(raw);
        if (isAppUserReviewRequest(raw)) {
          const identity = authorized.identity;
          return createAppUserReviewHandler(new PostgresAppUserReviewStore(resource.sql, {
            async authorize(tx, actor, mode) {
              if (mode === "write") await authorizeProjectWrite(tx, actor, identity, config.agentActorId);
              else await authorizeArtifactLibraryRead(tx, actor, identity, config.agentActorId);
            },
          }), { tenantId: config.tenantId, projectId: config.projectId, actorId: identity.actorId, displayName: identity.displayName,
            interactive: identity.authMethod === "google" || identity.authMethod === "development" && config.devAuthEnabled && config.nodeEnv !== "production" })(raw);
        }
        if (isNativeUserReviewRequest(raw)) {
          const identity = authorized.identity;
          return createNativeUserReviewHandler(new PostgresNativeUserReviewStore(resource.sql, {
            async authorize(tx, actor, mode) {
              if (mode === "write") await authorizeProjectWrite(tx, actor, identity, config.agentActorId);
              else await authorizeArtifactLibraryRead(tx, actor, identity, config.agentActorId);
            },
          }), { tenantId: config.tenantId, projectId: config.projectId, actorId: identity.actorId, displayName: identity.displayName,
            interactive: identity.authMethod === "google" || identity.authMethod === "development" && config.devAuthEnabled && config.nodeEnv !== "production" })(raw);
        }
        // Revision reads are project resources and use the composed codec for native and legacy kinds.
        const revisionRequest = raw as { method?: string; path?: string };
        const revisionPath = revisionRequest.method === "GET" && typeof revisionRequest.path === "string"
          ? /^\/api\/projects\/[^/]+\/artifacts\/([^/]+)\/revisions\/([^/?]+)(?:\?boardId=[^&]+)?$/u.exec(revisionRequest.path) : null;
        if (revisionPath) {
          try {
            const artifactId = decodeURIComponent(revisionPath[1]!), revisionId = decodeURIComponent(revisionPath[2]!);
            return await resource.sql.transaction(async tx => {
              await authorizeArtifactLibraryRead(tx, config, authorized.identity, config.agentActorId);
              const found = await tx.query("SELECT revision_id FROM prototype_artifact_revision WHERE project_id=$1 AND artifact_id=$2 AND revision_id=$3", [config.projectId, artifactId, revisionId]);
              if (!found.rowCount) return artifactLibraryRejection(404, "artifact_revision_not_found", "Artifact revision was not found.");
              const store = new PostgresEditableArtifactStore(bindSqlClientToTransaction(tx));
              const artifact = await store.getArtifact(artifactId), revision = await store.getRevision(revisionId);
              if (!artifact || artifact.deletedAt || artifact.projectId !== config.projectId || !revision || revision.projectId !== config.projectId || revision.artifactId !== artifactId) return artifactLibraryRejection(404, "artifact_revision_not_found", "Artifact revision was not found.");
              return { statusCode: 200, body: { schemaVersion: 1, artifact, revision }, headers: { "cache-control": "no-store" } };
            });
          } catch (error) {
            if (error instanceof URIError) return artifactLibraryRejection(400, "invalid_artifact_revision", "Artifact revision URL is invalid.");
            if (error instanceof ArtifactValidationError) return artifactLibraryRejection(409, "artifact_revision_unsupported", "Use the resource library to inspect this unsupported revision.");
            if (error instanceof ArtifactLibraryReadError) return artifactLibraryRejection(error.statusCode, error.code, error.message);
            throw error;
          }
        }
        if (isArtifactLibraryRequest(raw)) {
          try {
            return await resource.sql.transaction(async tx => {
              await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
              const canWrite = await authorizeArtifactLibraryRead(tx, config, authorized.identity, config.agentActorId);
              return createArtifactLibraryHandler(new PostgresArtifactLibraryReader(tx, {
                tenantId: config.tenantId, projectId: config.projectId, legacyBoardId: config.boardId, canWrite,
              }), config.projectId)(raw);
            });
          } catch (error) {
            if (error instanceof ArtifactLibraryReadError) return artifactLibraryRejection(error.statusCode, error.code, error.message);
            throw error;
          }
        }
        const resourceOptions: ArtifactResourceStoreOptions = {
          async authorize(tx, actor, mode) {
            if (actor.actorId !== authorized.identity.actorId) throw new PlacementMutationError(403, "project_write_forbidden", "Resource actor does not match the authenticated identity.");
            if (mode === "write") await authorizeProjectWrite(tx, actor, authorized.identity, config.agentActorId);
            else await authorizeArtifactLibraryRead(tx, actor, authorized.identity, config.agentActorId);
          },
          admitDocument: options.nativeArtifactAdmission ?? ((document, read) => admitNativeArtifactResources(document, read, { validateFontSources: validatePosterFontSources })),
        };
        if (isArtifactResourceRequest(raw)) {
          return createArtifactResourceHandler(new PostgresArtifactResourceStore(resource.sql, resourceOptions), new PostgresArtifactDraftStore(resource.sql, resourceOptions), {
            tenantId: config.tenantId, projectId: config.projectId, actorId: authorized.identity.actorId,
          })(raw);
        }
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        if (revisionRequest.method === "GET" && /^\/api\/projects\/[^/]+\/canvas-board(?:\?|$)/u.test(revisionRequest.path ?? "")) {
          const snapshot = await adapter.getLatestBoardSnapshot(scope.boardId);
          if (!snapshot || snapshot.document.projectId !== config.projectId) return boardNotFound();
          return { statusCode: 200, headers: { "cache-control": "no-store" }, body: {
            schemaVersion: 1, projectId: config.projectId, boardId: scope.boardId, board: snapshot.document,
          } };
        }
        const mutationContext = {
          tenantId: config.tenantId, projectId: config.projectId, boardId: scope.boardId,
          actorId: authorized.identity.actorId, actorType: authorized.identity.authMethod === "service" ? "agent" as const : "human" as const,
        };
        if (isArtifactMutationRequest(raw)) {
          return createArtifactMutationHandler(new PostgresArtifactMutationFacade(resource.sql, {
            authorize: (tx, current) => authorizePlacementMutation(tx, current, authorized.identity, config.agentActorId),
            resources: resourceOptions, now,
          }), mutationContext)(raw);
        }
        if (isBoardHistoryRequest(raw)) {
          return createBoardHistoryHandler(new PostgresBoardHistoryFacade(resource.sql, {
            authorize: (tx, current) => authorizePlacementMutation(tx, current, authorized.identity, config.agentActorId), now,
          }), mutationContext)(raw);
        }
        if (isPlacementMutationRequest(raw)) {
          return createPlacementMutationHandler(new PostgresPlacementMutationFacade(resource.sql, {
            authorize: (tx, current) => authorizePlacementMutation(tx, current, authorized.identity, config.agentActorId), now,
          }), mutationContext)(raw);
        }
        const legacyRequest = raw as { method?: string; path?: string; artifactCapabilities?: unknown };
        if (legacyRequest.method === "POST" && /\/(?:drafts\/[^/]+\/(?:save|keep|discard)|artifacts\/[^/]+\/revisions\/[^/]+\/restore|canvas-organization)(?:\?|$)/u.test(legacyRequest.path ?? "")) {
          // Keep and Discard span artifact and Board writes. Bind the complete old request to one transaction.
          class LegacyResponseRollback extends Error {
            constructor(readonly response: Awaited<ReturnType<ProductRuntimeApiHandler>>) { super("Legacy placement request rejected."); }
          }
          try {
            const response = await resource.sql.transaction(async tx => {
              await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify([config.tenantId, config.projectId, scope.boardId])}`]);
              const bound = bindSqlClientToTransaction(tx);
              const canvas = await new PostgresCanvasStore(bound).get(config.tenantId, config.projectId, scope.boardId, { includeDeleted: true });
              if (canvas?.deletedAt !== undefined) return boardNotFound();
              await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [scope.boardId]);
              await authorizePlacementMutation(tx, mutationContext, authorized.identity, config.agentActorId);
              const boundAdapter = new PostgresPersistenceAdapter(bound);
              const boundStore = new PostgresPrototypeArtifactStore(bound);
              const snapshot = await boundAdapter.getLatestBoardSnapshot(scope.boardId);
              if (snapshot === undefined || snapshot.document.projectId !== config.projectId) return boardNotFound();
              const artifactIds = Object.values(snapshot.document.elements).flatMap(element => element.type === "ui" || element.type === "diagram" || element.type === "poster" || element.type === "model3d" ? [element.artifactId] : []).sort();
              await tx.query("SELECT artifact_id FROM prototype_artifact WHERE artifact_id = ANY($1::text[]) ORDER BY artifact_id FOR UPDATE", [artifactIds]);
              const readArtifactPlacement: NonNullable<WorkspaceProductPort["readArtifactPlacement"]> = (projectId, artifactId, revisionId) => new PostgresArtifactLibraryReader(bound, {
                tenantId: config.tenantId, projectId, legacyBoardId: config.boardId, canWrite: false,
              }).readPlacement(artifactId, revisionId);
              const readArtifactPlacementsBatch: NonNullable<WorkspaceProductPort["readArtifactPlacementsBatch"]> = (projectId, requests) => new PostgresArtifactLibraryReader(bound, {
                tenantId: config.tenantId, projectId, legacyBoardId: config.boardId, canWrite: false,
              }).readPlacementsBatch(requests);
              const organization = /\/canvas-organization(?:\?|$)/u.test(legacyRequest.path ?? "");
              const compatibilityReader = organization ? { getRevision: async (revisionId: string) => {
                const element = Object.values(snapshot.document.elements).find(item => "artifactRevisionId" in item && item.artifactRevisionId === revisionId);
                return element !== undefined && "artifactId" in element ? (await readArtifactPlacement(config.projectId, element.artifactId, revisionId))?.revision : undefined;
              } } : boundStore;
              await assertWorkspaceArtifactCompatibility(compatibilityReader, snapshot.document, config.projectId, legacyRequest.artifactCapabilities);
              if (!organization) {
                await assertLegacyPlacementCompatibility(boundStore, snapshot.document);
              }
              if (/\/discard(?:\?|$)/u.test(legacyRequest.path ?? "")) {
                // Artifact locks also serialize new placement creation on other Boards.
                // Legacy Discard soft-deletes content, so sharing requires placement-only removal.
                const shared = await tx.query(`SELECT 1 FROM board_head AS head
                  JOIN LATERAL (SELECT document FROM board_snapshot WHERE board_id = head.board_id ORDER BY board_sequence DESC, snapshot_id ASC LIMIT 1) AS snapshot ON true,
                  LATERAL jsonb_each(snapshot.document->'elements') AS element
                  WHERE head.board_id <> $1 AND snapshot.document->>'projectId' = $2
                    AND element.value->>'artifactId' = ANY($3::text[]) AND element.value->>'type' IN ('ui', 'diagram') LIMIT 1`,
                [scope.boardId, config.projectId, artifactIds]);
                if (shared.rowCount > 0) throw new ArtifactCompatibilityError(409, "placement_protocol_required", "This Canvas references shared artifacts; remove the placement instead of discarding content.");
              }
              const boundPort: WorkspaceProductPort = {
                ...(workspacePort as WorkspaceProductPort),
                readArtifactPlacement,
                readArtifactPlacementsBatch,
                getLatestBoardSnapshot: boardId => boundAdapter.getLatestBoardSnapshot(boardId),
                getArtifact: artifactId => boundStore.getArtifact(artifactId),
                getRevision: revisionId => boundStore.getRevision(revisionId),
                listArtifactRevisions: artifactId => boundStore.listArtifactRevisions(artifactId),
                commitDraftSave: input => new PostgresPrototypeDraftSaveFacade(bound).saveDraft(input),
                markRevisionKept: (artifactId, revisionId) => boundStore.markRevisionKept(artifactId, revisionId),
                discardDraft: (artifactId, revisionId, deletedAt) => boundStore.discardDraft(artifactId, revisionId, deletedAt),
                applyCommand: (command, context) => new BoardService(boundAdapter).applyCommand(command, context),
              };
              const response = requiredRuntimeResponse(await createWorkspaceReadHandler(boundPort, {
                projectId: config.projectId, boardId: scope.boardId, tenantId: config.tenantId, actorId: authorized.identity.actorId,
                organizationBoardOnly: authorized.identity.authMethod === "api_token",
                ...(scope.boardId === config.boardId ? {} : { idempotencyScope: scope.boardId }), enabledModelIds: config.enabledModelIds,
              }, undefined, generationProvider, uiRenderer)(raw));
              if (response.statusCode >= 400) throw new LegacyResponseRollback(response);
              return response;
            });
            if (response.statusCode === 200 && typeof response.body === "object" && response.body !== null && "board" in response.body) {
              if (authorized.identity.authMethod === "api_token" && "organization" in response.body) return response;
              const canvas = await canvasSummaryFromBody(scope.boardId, response.body as Record<string, unknown>);
              if (canvas !== undefined) return { ...response, body: { ...response.body, canvas: canvasView(canvas) } };
            }
            return response;
          } catch (error) {
            if (error instanceof LegacyResponseRollback) return error.response;
            if (error instanceof ArtifactCompatibilityError || error instanceof PlacementMutationError || error instanceof ArtifactLibraryReadError) return { statusCode: error.statusCode, body: { rejection: { code: error.code, message: error.message } } };
            throw error;
          }
        }
        const result = requiredRuntimeResponse(await workspaceHandlerFor(authorized.identity.actorId, scope.boardId, authorized.identity)(raw, signal, onProgress, onInteraction, onClaimed));
        if (result.statusCode === 200 && typeof result.body === "object" && result.body !== null && "board" in result.body) {
          const canvas = await canvasSummaryFromBody(scope.boardId, result.body as Record<string, unknown>);
          if (canvas !== undefined) return { ...result, body: { ...result.body, canvas: canvasView(canvas) } };
        }
        return result;
      };
      const serviceIdentity: ProductRequestIdentity = {
        actorId: config.agentActorId,
        email: `${config.agentActorId}@service.invalid`,
        displayName: "Canvas Agent",
        authMethod: "service",
      };
      const internalWorkspaceHandler = (raw: unknown) => workspaceHandler(raw, serviceIdentity);
      const researchProvider = config.providerMode === "aerial"
        ? new AerialWorkflowResearchProvider(aerialOptions)
        : deterministicWorkflowResearchProvider;
      const listProvider = config.providerMode === "aerial"
        ? new AerialWorkflowListProvider(aerialOptions)
        : deterministicWorkflowListProvider;
      const tableProvider = config.providerMode === "aerial"
        ? new AerialWorkflowTableProvider(aerialOptions)
        : deterministicWorkflowTableProvider;
      const deepResearchProvider = config.providerMode === "aerial"
        ? new AerialWorkflowDeepResearchProvider(aerialOptions)
        : deterministicWorkflowDeepResearchProvider;
      const browserProvider = config.providerMode === "aerial"
        ? new AerialWorkflowBrowserProvider({
          ...aerialOptions,
          runner: new HttpWorkflowBrowserRunner({
            baseUrl: config.browserRunnerUrl!,
            tokenFile: config.browserRunnerTokenFile!,
            timeoutMs: config.browserRunnerTimeoutMs,
          }),
        })
        : deterministicWorkflowBrowserProvider;
      const imageProvider = !config.imageGenerationEnabled
        ? undefined
        : config.providerMode === "aerial"
          ? new AerialWorkflowImageProvider({ ...aerialOptions, model: config.imageModelId! })
          : deterministicWorkflowImageProvider;
      const MAX_WORKFLOW_EXECUTORS = 128;
      const workflowExecutors = new Map<string, ProductWorkflowBlockExecutor>();
      const workflowEngine = new WorkflowRunEngine({
        graphReader: workflowGraphStore,
        runStore: workflowRunStore,
        executor: {
          async executeBlock(input) {
            const run = await workflowRunStore.getRunSnapshot(config.projectId, input.runId);
            if (run === undefined) throw new Error("Workflow requester is unavailable.");
            const actorId = run.run.createdBy;
            const serviceRun = actorId === config.agentActorId
              || (config.devAuthEnabled && config.nodeEnv !== "production");
            const membership = actorId === config.agentActorId ? undefined : await projectMembershipStore.getMembership(config.tenantId, config.projectId, actorId);
            if (!serviceRun && membership?.role !== "owner" && membership?.role !== "editor") {
              throw new Error("Workflow requester no longer has edit access to this project.");
            }
            const requester: ProductRequestIdentity | undefined = membership === undefined ? undefined : {
              actorId, email: membership.email, displayName: membership.displayName, authMethod: "google",
            };
            const executorKey = `${actorId}\0${serviceRun ? "1" : "0"}\0${requester?.email ?? ""}\0${requester?.displayName ?? ""}`;
            let executor = workflowExecutors.get(executorKey);
            if (executor !== undefined) {
              // Refresh LRU order.
              workflowExecutors.delete(executorKey);
              workflowExecutors.set(executorKey, executor);
            } else {
              executor = new ProductWorkflowBlockExecutor(
              {
                projectId: config.projectId,
                actorId,
                allowServiceModels: serviceRun,
                defaultModelId: config.modelOrAgentId,
                allowedModelIds: config.enabledModelIds,
              },
              {
                workspaceHandler: requester === undefined ? internalWorkspaceHandler : (raw) => workspaceHandler(raw, requester),
                nativeReview: reference => nativeExports.review(reference.artifactId, reference.revisionId, nativeExportActor(requester ?? serviceIdentity)),
                nativeExport: (input, reference, document) => executeNativeWorkflowExport(input, reference, document, {
                  create: async (artifactId, revisionId, request) => (await nativeExports.create(artifactId, revisionId, request, nativeExportActor(requester ?? serviceIdentity, input.runId), tx => authorizeNativeWorkflowApply(tx, input, config.projectId, actorId))).job,
                  get: exportId => nativeExports.get(exportId, nativeExportActor(requester ?? serviceIdentity)),
                  assertExecution: () => resource.sql.transaction(tx => authorizeNativeWorkflowApply(tx, input, config.projectId, actorId)),
                  cancelIfWorkflowCancelled: async exportId => {
                    const run = (await resource.sql.query("SELECT cancel_requested_at,status FROM workflow_run WHERE project_id=$1 AND run_id=$2", [config.projectId, input.runId])).rows[0];
                    if (run?.["cancel_requested_at"] || run?.["status"] === "cancelled") await nativeExports.control(exportId, "cancel", nativeExportActor(requester ?? serviceIdentity));
                  },
                }),
                nativeEdit: input => executeNativeWorkflowEdit(input, {
                  tenantId: config.tenantId, projectId: config.projectId, actorId,
                  boards: adapter, artifacts: new PostgresEditableArtifactStore(resource.sql),
                  lifecycle: raw => lifecycleApiHandler(raw, requester),
                  candidate: raw => executeCandidateRequest(raw, requester, input.signal, input),
                }),
                researchProvider,
                listProvider,
                tableProvider,
                ...(serviceRun ? {} : { personalStructuredProviders: async (input: WorkflowBlockExecutionInput) => {
                  const assertAuthorized = () => resource.sql.transaction(async tx => {
                    await authorizeNativeWorkflowApply(tx, input, config.projectId, actorId);
                    await authorizeProjectWrite(tx, { tenantId: config.tenantId, projectId: config.projectId, actorId }, requester!, config.agentActorId);
                  });
                  await assertAuthorized();
                  const providers = await userModelConnections.workflowProvidersFor(actorId);
                  return {
                    listProvider: { ...providers.listProvider, async generate(request) {
                      await assertAuthorized(); const result = await providers.listProvider.generate(request); await assertAuthorized(); return result;
                    } },
                    tableProvider: { ...providers.tableProvider, async generate(request) {
                      await assertAuthorized(); const result = await providers.tableProvider.generate(request); await assertAuthorized(); return result;
                    } },
                  };
                } }),
                deepResearchProvider,
                browserProvider,
                ...(imageProvider === undefined ? {} : { imageProvider }),
                imageAssets: {
                  getRevision: (projectId, revisionId) => imageArtifactStore.getRevision(projectId, revisionId),
                  readContent: (projectId, revisionId, reader) => imageArtifactStore.readContent(projectId, revisionId, reader),
                  writeRevision: (revision, input) => resource.sql.transaction(async tx => {
                    // Keep the run lease, cancellation, membership and image bytes
                    // in one transaction. Cached executors receive each current input.
                    await authorizeNativeWorkflowApply(tx, input, config.projectId, actorId);
                    if (!serviceRun) await authorizeProjectWrite(tx, { tenantId: config.tenantId, projectId: config.projectId, actorId }, requester!, config.agentActorId);
                    return new PostgresImageArtifactStore(bindSqlClientToTransaction(tx)).writeRevision(revision);
                  }),
                },
              },
            );
              if (workflowExecutors.size >= MAX_WORKFLOW_EXECUTORS) {
                const oldestKey = workflowExecutors.keys().next().value;
                if (oldestKey !== undefined) workflowExecutors.delete(oldestKey);
              }
              workflowExecutors.set(executorKey, executor);
            }
            return executor.executeBlock(input);
          },
        },
        clock: { now },
        mintEventId: randomUUID,
      });
      const workflowWorker = new ResilientWorkflowRunWorker(workflowRunStore, workflowEngine, {
        projectId: config.projectId,
        owner: `${config.workerOwner}:workflow`,
        leaseMs: config.workerLeaseMs,
        heartbeatMs: config.workerHeartbeatMs,
        idleBackoffMs: config.workerIdleBackoffMs,
        maxBackoffMs: 5_000,
        mintLeaseToken: randomUUID,
      });
      const workflowScheduleWorker = new WorkflowScheduleWorker({
        schedules: workflowScheduleStore,
        graphs: workflowGraphStore,
        runs: workflowRunStore,
        tenantId: config.tenantId,
        projectId: config.projectId,
        actorId: config.agentActorId,
        owner: `${config.workerOwner}:workflow-schedules`,
        pollMs: config.workflowSchedulePollMs,
        leaseMs: config.workerLeaseMs,
        now,
        newId: randomUUID,
      });
      const webhookWorker = webhookSigningKey === undefined
        ? undefined
        : new ProjectWebhookWorker({
          store: projectWebhookStore,
          client: options.webhookDeliveryClient ?? new SafeProjectWebhookDeliveryClient({
            production: config.nodeEnv === "production",
            timeoutMs: config.webhookTimeoutMs,
          }),
          tenantId: config.tenantId,
          projectId: config.projectId,
          signingKey: webhookSigningKey,
          owner: `${config.workerOwner}:webhooks`,
          pollMs: config.webhookPollMs,
          leaseMs: Math.max(config.webhookTimeoutMs + 5_000, 15_000),
          now,
          newId: randomUUID,
        });
      const workflowGraphHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity) => {
        raw = withoutArtifactCapabilities(raw);
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        return requiredRuntimeResponse(await createWorkflowGraphHandler(workflowGraphStore, {
          projectId: config.projectId,
          boardId: scope.boardId,
          ...(scope.boardId === config.boardId ? {} : { idempotencyScope: scope.boardId }),
          actorId: authorized.identity.actorId,
          authorizeProject: (projectId) => projectId === config.projectId,
        })(withoutCanvasBoardQuery(raw)));
      };
      const scopedWorkflowRequest = (raw: unknown, boardId: string): unknown => {
        const request = withoutCanvasBoardQuery(withoutArtifactCapabilities(raw));
        if (boardId === config.boardId || typeof request !== "object" || request === null || !("body" in request)) return request;
        const body = request.body;
        if (typeof body !== "object" || body === null || !("idempotencyKey" in body) || typeof body.idempotencyKey !== "string") return request;
        return { ...request, body: { ...body, idempotencyKey: `${boardId}:${body.idempotencyKey}` } };
      };
      const workflowRunHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity) => {
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        const serviceModelsAvailable = authorized.identity.actorId === config.agentActorId || config.devAuthEnabled && config.nodeEnv !== "production";
        return requiredRuntimeResponse(await createWorkflowRunHandler({
          graphReader: workflowGraphStore,
          runStore: workflowRunStore,
          branchDecisions: workflowBranchDecisions,
          engine: workflowEngine,
        }, {
          projectId: config.projectId,
          boardId: scope.boardId,
          actorId: authorized.identity.actorId,
          authorizeProject: (projectId) => projectId === config.projectId,
          modelRoutes: serviceModelsAvailable ? config.enabledModelIds.map((modelId) => ({
            providerId: config.providerId,
            modelId,
            displayName: modelId,
          })) : [],
          ...(serviceModelsAvailable ? {} : { resolveModelRoutes: async () => {
            const route = await accountModels.resolveRoute(authorized.identity.actorId);
            return route ? [{ providerId: route.providerId, modelId: route.modelOrAgentId, displayName: route.modelOrAgentId }] : [];
          } }),
          capabilities: {
            imageGeneration: {
              enabled: serviceModelsAvailable && config.imageGenerationEnabled,
              ...(!serviceModelsAvailable || config.imageModelId === undefined ? {} : { modelId: config.imageModelId }),
            },
          },
        })(scopedWorkflowRequest(raw, scope.boardId)));
      };
      const workflowScheduleHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity) => {
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        return createWorkflowScheduleHandler({
          schedules: workflowScheduleStore,
          graphs: workflowGraphStore,
        }, {
          tenantId: config.tenantId,
          projectId: config.projectId,
          boardId: scope.boardId,
        })(scopedWorkflowRequest(raw, scope.boardId), authorized.identity, authorized.access);
      };
      const lifecycleApiHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity) => {
        raw = withoutArtifactCapabilities(raw);
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        raw = withoutCanvasBoardQuery(raw);
        const actorId = authorized.identity.actorId;
        const path = typeof raw === "object" && raw !== null && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)["path"]
          : undefined;
        const pathname = typeof path === "string" ? path.split("?", 1)[0] ?? "" : "";
        if (/^\/api\/boards\/[^/]+\/agent-tasks\/[^/]+\/orchestration-runs(?:\/|$)/u.test(pathname)) {
          return requiredRuntimeResponse(await createAgentOrchestrationHandler(
            agentOrchestrationStore,
            facade,
            blobStore,
            {
              projectId: config.projectId,
              boardId: scope.boardId,
              callerActorId: actorId,
              agentActorId: config.agentActorId,
              authorizeBoard: (boardId) => boardId === scope.boardId,
              now,
            },
          )(raw));
        }
        let callerConfig = authenticatedConfig({ ...config, boardId: scope.boardId }, actorId);
        const requestedByActorId = suppliedIdentity === undefined || actorId === config.agentActorId ? undefined : actorId;
        let decoded: DecodedAgentLifecycleRequest | undefined;
        try { decoded = decodeAgentLifecycleRequest(raw); } catch { /* The closed transport below returns the request error. */ }
        if (requestedByActorId !== undefined && decoded !== undefined && (decoded.kind === "create" || decoded.kind === "retry")) {
          const current = decoded.kind === "retry" ? await facade.getCurrentTaskAttempt(decoded.taskId) : undefined;
          if (decoded.kind === "retry" && (current === undefined || current.task.task.requestedByActorId !== actorId)) return { statusCode: 404, body: { rejection: { code: "agent_task_not_found", message: "Agent task was not found." } } };
          if (decoded.kind === "create" || current?.task.task.requestedByActorId !== undefined) {
            try {
              const route = await accountModels.resolveRoute(actorId);
              if (route === undefined) return { statusCode: 422, body: { rejection: { code: "model_connection_required", message: "Connect an account model before editing this artifact." } } };
              callerConfig = { ...callerConfig, ...route };
            } catch (error) {
              return { statusCode: 422, body: { rejection: { code: "model_connection_unavailable", message: error instanceof Error ? error.message : "The selected account model is unavailable." } } };
            }
          }
        }
        return requiredRuntimeResponse(await createPostgresLifecycleHandler(
          facade,
          callerConfig,
          undefined,
          generationInteractions,
          requestedByActorId,
        )(raw));
      };
      const executeCandidateRequest = async (raw: unknown, suppliedIdentity?: ProductRequestIdentity, signal?: AbortSignal, workflow?: WorkflowBlockExecutionInput): Promise<ProductRuntimeApiResponse> => {
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        const scope = await resolveBoard(raw);
        if (scope === undefined) return boardNotFound();
        const requestEnvelope = raw as Record<string, unknown>, artifactCapabilities = requestEnvelope["artifactCapabilities"];
        if (Object.hasOwn(requestEnvelope, "artifactCapabilities")) {
          const { artifactCapabilities: _capabilities, ...transport } = requestEnvelope;
          void _capabilities;
          raw = transport;
        }
        raw = withoutCanvasBoardQuery(raw);
        let requestedCandidateSetId: string | undefined;
        const candidate = createPostgresCandidateHandler(resource.sql, config, undefined, {
          tenantId: config.tenantId, projectId: config.projectId, artifactCapabilities,
          async beforeApply(tx) {
            signal?.throwIfAborted();
            if (workflow !== undefined) await authorizeNativeWorkflowApply(tx, workflow, config.projectId, authorized.identity.actorId);
          },
          async authorize(tx, boardId) {
            if (boardId !== scope.boardId) throw new PlacementMutationError(404, "canvas_not_found", "Canvas was not found.");
            const canvas = (await tx.query("SELECT tenant_id, project_id, deleted_at FROM canvas WHERE canvas_id=$1 FOR SHARE", [boardId])).rows[0];
            if (canvas !== undefined && (canvas["tenant_id"] !== config.tenantId || canvas["project_id"] !== config.projectId || canvas["deleted_at"] !== null)) throw new PlacementMutationError(404, "canvas_not_found", "Canvas was not found.");
            await authorizeProjectWrite(tx, { tenantId: config.tenantId, projectId: config.projectId, actorId: authorized.identity.actorId }, authorized.identity, config.agentActorId);
            const authority = (await tx.query(`SELECT cs.visibility, task.payload->>'requestedByActorId' AS requester FROM candidate_set cs
              JOIN agent_task task ON task.task_id=cs.task_id
              WHERE cs.candidate_set_id=$1 AND task.tenant_id=$2 AND task.project_id=$3 AND task.board_id=$4 AND task.actor_id=$5 FOR SHARE OF cs, task`,
            [requestedCandidateSetId, config.tenantId, config.projectId, boardId, config.agentActorId])).rows[0];
            if (authority === undefined || (authority["requester"] !== null && authority["requester"] !== authorized.identity.actorId && authority["visibility"] !== "shared")) throw new PlacementMutationError(404, "candidate_set_not_found", "Candidate set was not found.");
          },
          resources: {
            async authorize(tx, actor, mode) {
              if (actor.actorId !== config.agentActorId || actor.tenantId !== config.tenantId || actor.projectId !== config.projectId) throw new PlacementMutationError(403, "project_write_forbidden", "Candidate resource authority is invalid.");
              if (mode === "write") await authorizeProjectWrite(tx, { ...actor, actorId: authorized.identity.actorId }, authorized.identity, config.agentActorId);
              else await authorizeArtifactLibraryRead(tx, actor, authorized.identity, config.agentActorId);
            },
            admitDocument: options.nativeArtifactAdmission ?? ((document, read) => admitNativeArtifactResources(document, read, { validateFontSources: validatePosterFontSources })),
          },
        });
        const path = typeof raw === "object" && raw !== null && "path" in raw && typeof raw.path === "string" ? raw.path : "";
        const match = /\/candidate-sets\/([^/]+)\/(?:preview|apply)(?:\?|$)/u.exec(path);
        if (match !== null) {
          let candidateSetId: string;
          try { candidateSetId = decodeURIComponent(match[1]!); } catch { return requiredRuntimeResponse(await candidate(raw)); }
          requestedCandidateSetId = candidateSetId;
          const found = await resource.sql.query("SELECT task_id, visibility FROM candidate_set WHERE candidate_set_id = $1", [candidateSetId]);
          const row = found.rows[0];
          const task = row === undefined || typeof row["task_id"] !== "string" ? undefined : (await facade.getCurrentTaskAttempt(row["task_id"]))?.task.task;
          if (task === undefined || task.projectId !== config.projectId || task.boardId !== scope.boardId || (task.requestedByActorId !== undefined && task.requestedByActorId !== authorized.identity.actorId && row?.["visibility"] !== "shared")) return { statusCode: 404, body: { rejection: { code: "candidate_set_not_found", message: "Candidate set was not found." } } };
        }
        try { return requiredRuntimeResponse(await candidate(raw)); }
        catch (error) {
          if (error instanceof ArtifactCompatibilityError || error instanceof ArtifactResourceStoreError || error instanceof PlacementMutationError) return artifactLibraryRejection(error.statusCode, error.code, error.message);
          if (error instanceof ArtifactValidationError) return artifactLibraryRejection(409, "invalid_native_candidate", error.message);
          if (error instanceof WorkflowRunStoreError) return artifactLibraryRejection(409, error.code, error.message);
          throw error;
        }
      };
      const candidateHandler: ProductRuntimeApiHandler = (raw, identity, signal) => executeCandidateRequest(raw, identity, signal);
      const presenceHandler: ProductRuntimeApiHandler = async (raw, suppliedIdentity) => {
        raw = withoutArtifactCapabilities(raw);
        const authorized = await authorizeRequest(raw, suppliedIdentity);
        if (authorized.status === "denied") return authorized.response;
        if (await resolveBoard(raw) === undefined) return boardNotFound();
        return agentPresenceHandler(withoutCanvasBoardQuery(raw));
      };
      return {
        workspaceHandler,
        workflowGraphHandler,
        workflowRunHandler,
        workflowScheduleHandler,
        handler: lifecycleApiHandler,
        candidateHandler,
        presenceHandler,
        worker: new CompositeRuntimeWorker([
          nativeExportWorker,
          workflowScheduleWorker,
          workflowWorker,
          ...(webhookWorker === undefined ? [] : [webhookWorker]),
        ]),
      };
      };
      const directory = new PersonalWorkspaceDirectory(resource.sql, config, (sql, scope) =>
        ensureWorkspaceBaseline(sql, { ...config, ...scope, devAuthEnabled: false }));
      const discoveredProjects = new Set<string>();
      const projects = new Map<string, ReturnType<typeof createProjectRuntime>>();
      const projectWorkers = new ProjectWorkerSupervisor(
        async () => {
          for (const scope of await directory.list()) {
            // Only enroll newly discovered projects; already-evicted idle projects spin back up on demand.
            if (!discoveredProjects.has(scope.projectId)) {
              discoveredProjects.add(scope.projectId);
              if (!projects.has(scope.projectId)) projectRuntimeFor(scope);
            }
          }
        },
        {
          pollMs: 30_000,
          maxActiveWorkers: 64,
          idleEvictMs: 15 * 60_000,
          maxBackoffMs: 5_000,
          onEvict: (projectId) => {
            projects.delete(projectId);
          },
        },
      );
      const projectRuntimeFor = (scope: PersonalWorkspaceScope) => {
        discoveredProjects.add(scope.projectId);
        let project = projects.get(scope.projectId);
        if (project === undefined || !projectWorkers.has(scope.projectId)) {
          project = createProjectRuntime({
            ...config, ...scope,
            // Google owner enrollment is done once by the actor-bound home directory.
            workspaceOwnerEmails: [],
            ...(scope.projectId === config.projectId ? {} : { devAuthEnabled: false }),
          });
          projectWorkers.add(scope.projectId, project.worker);
          projects.set(scope.projectId, project);
        } else {
          projectWorkers.touch(scope.projectId);
        }
        return project;
      };
      for (const scope of await directory.list()) projectRuntimeFor(scope);
      const hiddenWorkspace = () => projectAccessDeniedResponse({ status: "not_found" });
      const scopeFor = async (raw: unknown, identity: ProductRequestIdentity): Promise<PersonalWorkspaceScope | undefined> => {
        const request = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : undefined;
        const path = typeof request?.["path"] === "string" ? request["path"].split("?", 1)[0]! : "";
        if (path === "/api/workspace-access") {
          if (identity.authMethod === "google" && request?.["method"] === "GET") return directory.home(identity);
          return identity.authMethod === "development" ? { projectId: config.projectId, boardId: config.boardId } : undefined;
        }
        const match = /^\/api\/(projects|boards|share-links)\/([^/]+)(?:\/|$)/u.exec(path);
        if (match === null) return undefined;
        let id: string;
        try { id = decodeURIComponent(match[2]!); } catch { return undefined; }
        if (id.length === 0 || id.length > 240 || id.includes("/")) return undefined;
        if (match[1] === "projects") return directory.findByProject(id);
        if (match[1] === "boards") return directory.findByBoard(id);
        // The share handler still requires a current membership and a live link.
        const found = await resource.sql.query(
          "SELECT project_id FROM project_share_link WHERE tenant_id = $1 AND link_id = $2",
          [config.tenantId, id],
        );
        const projectId = found.rows[0]?.["project_id"];
        return typeof projectId === "string" ? directory.findByProject(projectId) : undefined;
      };
      type ProjectHandlerKey = Exclude<keyof ReturnType<typeof createProjectRuntime>, "worker">;
      const dispatch = (key: ProjectHandlerKey): ProductRuntimeApiHandler => async (raw, suppliedIdentity, signal, onProgress, onInteraction, onClaimed) => {
        const identity = requestIdentity(config, suppliedIdentity);
        if (identity === undefined) return unauthenticatedRuntimeResponse();
        const closedRaw = withoutArtifactCapabilities(raw);
        if (key === "workspaceHandler" && isUserModelConnectionRequest(closedRaw)) {
          return userModelConnectionHandler(closedRaw, identity, signal, onProgress, onInteraction);
        }
        const scope = await scopeFor(raw, identity);
        if (scope === undefined) return hiddenWorkspace();
        if (scope.projectId === config.projectId && identity.authMethod === "google"
          && identity.email.trim().toLowerCase() === config.workspaceOwnerEmails[0]
          && await directory.ownerOfProject(scope.projectId) === undefined) {
          await directory.home(identity);
        }
        return projectRuntimeFor(scope)[key](raw, suppliedIdentity, signal, onProgress, onInteraction, onClaimed);
      };
      return {
        generationInteractions,
        ...(githubCopilot === undefined ? {} : { githubCopilot }),
        workspaceHandler: dispatch("workspaceHandler"),
        workflowGraphHandler: dispatch("workflowGraphHandler"),
        workflowRunHandler: dispatch("workflowRunHandler"),
        workflowScheduleHandler: dispatch("workflowScheduleHandler"),
        handler: dispatch("handler"),
        candidateHandler: dispatch("candidateHandler"),
        presenceHandler: dispatch("presenceHandler"),
        authStore: new PostgresGoogleAuthStore(resource.sql, config.tenantId),
        apiTokenStore: projectApiTokenStore,
        worker: new CompositeRuntimeWorker([agentWorker, projectWorkers], () => generationInteractions.close()),
        relay: relayLoop,
      };
    },
    buildHttp(input) {
      return httpFactory.build(input);
    },
  };
}
