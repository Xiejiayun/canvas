import { artifactDocument, prototypeDocumentForContext, prototypeFromGeneratedDocument, prototypeFromRevision, type ArtifactDocument, type RevisionPayload, type PlacementPayload } from "../shared/artifact-projection";
import {
  diagramTypeForIntent,
  isDiagramType,
  parseHtmlAppPurpose,
  validatePrototypeArtifactDocumentLight as validatePrototypeArtifactDocument,
  type PrototypeArtifactDocument,
} from "@societas/prototype-artifacts/light";
import {
  validateProjectContextRevision,
  type ProjectContextRevision,
} from "@societas/project-context";

import {
  createBlankPrototype,
  createDiagramPrototype,
  createMobilePrototype,
  createPlaceholder,
  createWebPrototype,
  generationProgressFields,
  normalizeWorkspaceSnapshot,
  generationPlaceholderForKind,
  type EntryRequest,
  type CanvasFrame,
  type CanvasOrganizationRequest,
  type DiagramType,
  type GenerationPhase,
  type GenerationProgressUpdate,
  type GenerationRequest,
  type ResumeGenerationRequest,
  type Prototype,
  type UiPrototype,
  type WorkspaceSnapshot,
} from "./model";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import type { CanvasDesktopBridge } from "./desktop-runtime";
import type { LocalGeneratedArtifactResources } from "../../../desktop/src/shared/artifact-storage";
import { validateArtifactResourceRef } from "@societas/blob-store-contracts";
import { parseGenerationProgress, readGenerationResponse, type GenerationResponse, type PrototypeGenerationProgress } from "./generation-progress";
import { withBoardScope } from "./canvas-sessions";
import { nextClientId } from "./client-id";
import { parseArtifactResourceBindings, readBrowserArtifactDocument } from "@societas/editable-artifact-contracts/browser";
import { NATIVE_ARTIFACT_HEADERS } from "./native-artifact-capabilities";
import { isNativeGenerationKind, nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";
import { isLegacyPrototype } from "./model";
export { prototypeDocumentForContext } from "../shared/artifact-projection";

export interface ProductAdapter {
  respondToGenerationInteraction?(id: string, response: GenerationInteractionResponse): Promise<void>;
  loadWorkspace(): Promise<WorkspaceSnapshot>;
  loadArtifactHistory(artifactId: string): Promise<ArtifactHistory>;
  restoreArtifactRevision(
    artifactId: string,
    sourceRevisionId: string,
    expectedCurrentRevisionId: string,
    current: WorkspaceSnapshot,
    placementId?: string,
  ): Promise<ArtifactRestoreResult>;
  loadProjectContext(): Promise<ProjectContextRevision>;
  saveProjectContext(request: ProjectContextSaveRequest): Promise<ProjectContextRevision>;
  createWorkspace(request: EntryRequest): Promise<WorkspaceCreationResult>;
  generate(request: GenerationRequest): Promise<PrototypeGenerationResult>;
  resumeGeneration?(request: ResumeGenerationRequest): Promise<PrototypeGenerationResult>;
  takeOverGeneration?(generationId: string): Promise<PrototypeGenerationResult>;
  saveDraft(prototype: Prototype): Promise<DraftSaveResult>;
  keep(prototype: Prototype): Promise<Prototype>;
  discard(prototype: Prototype): Promise<void>;
  organize(request: CanvasOrganizationRequest, current: WorkspaceSnapshot): Promise<WorkspaceSnapshot>;
}

export interface ArtifactHistoryRevision {
  revisionId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  restoredFromRevisionId?: string;
  status: "draft" | "kept";
  contentHash: string;
  createdBy: string;
  createdAt: string;
  prototype: Prototype;
}

export interface ArtifactHistory {
  artifactId: string;
  currentRevisionId: string;
  kind: "ui" | "html" | "diagram" | "blank";
  createdBy: string;
  createdAt: string;
  revisions: ArtifactHistoryRevision[];
}

export interface ArtifactRestoreResult {
  restoredRevisionId: string;
  history: ArtifactHistory;
  workspace: WorkspaceSnapshot;
}

export type ProjectContextSaveRequest = Pick<
  ProjectContextRevision,
  "projectGoals" | "targetAudiences" | "brandVoice" | "semanticRationale" | "accessibilityPolicy" | "forbiddenPatterns" | "designSystemRevisionId"
> & {
  expectedRevisionNumber: number;
  expectedBoardRevision: number;
  idempotencyKey: string;
};

export interface DraftSaveResult {
  prototype: Prototype;
  boardId?: string;
  boardRevision?: number;
  contextRevisionId?: string;
}

export interface WorkspaceCreationResult extends WorkspaceSnapshot, LocalGeneratedArtifactResources {}

export interface PrototypeGenerationResult extends LocalGeneratedArtifactResources {
  prototype: Prototype;
  boardId?: string;
  boardRevision?: number;
  contextRevisionId?: string;
}

export interface FixtureAdapterOptions {
  delayMs?: number;
  now?: () => string;
}

export interface LlmProductAdapterOptions {
  fetch?: FetchLike;
  now?: () => string;
  connection?: () => unknown;
  endpoint?: string;
  respondToGenerationInteraction?(id: string, response: GenerationInteractionResponse): Promise<void>;
}

function defaultProjectContext(now: string): ProjectContextRevision {
  return {
    id: "context-demo",
    projectId: "project-demo",
    revisionNumber: 1,
    projectGoals: ["Create a clear, editable spatial workspace"],
    targetAudiences: ["Product teams"],
    brandVoice: ["Clear", "Direct"],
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
    createdAt: now,
  };
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function reportProgress(request: { onProgress?(phase: GenerationPhase): void }, phase: GenerationPhase): void {
  request.onProgress?.(phase);
}

function finishFixtureGeneration(request: { onProgress?(phase: GenerationPhase): void }, prototype: Prototype): Prototype {
  reportProgress(request, "validating");
  reportProgress(request, "rendering");
  return prototype;
}

function assertCompletedProgress(progress: PrototypeGenerationProgress | undefined): void {
  if (progress?.steps.some((step) => step.status !== "complete" && step.status !== "skipped")) throw new Error("Generation returned before its TODO plan was completed.");
}

function generatedPrototype(request: EntryRequest): Prototype {
  if (request.preset === "mobile") return createMobilePrototype(request.placeholderId, request.intent, request.anchor);
  if (request.preset === "web") return createWebPrototype(request.placeholderId, request.intent, request.anchor);
  if (request.customOutput === "software-diagram") {
    return createDiagramPrototype(request.placeholderId, request.intent, request.anchor, request.diagramType ?? "architecture");
  }
  return createBlankPrototype(request.placeholderId, request.intent, request.anchor, request.customSize);
}

function revisedPrototype(prototype: Prototype, prompt: string, selectedNodeIds: string[]): Prototype {
  if (!isLegacyPrototype(prototype)) throw new Error("This document requires its native editor.");
  const next = structuredClone(prototype);
  next.version += 1;
  next.status = "draft";
  next.title = `${prototype.title.replace(/ · v\d+$/, "")} · v${next.version}`;
  if (next.kind === "mobile" || next.kind === "web") {
    const selected = new Set(selectedNodeIds);
    let changed = false;
    for (const page of next.pages) {
      for (const node of page.nodes) {
        if (selected.size === 0 || selected.has(node.id)) {
          if (node.text !== undefined) node.text = `${node.text} · ${prompt.slice(0, 28)}`;
          node.fill = node.fill === "#ffffff" ? "#eef3ff" : node.fill;
          changed = true;
          if (selected.size === 0) break;
        }
      }
      if (changed && selected.size === 0) break;
    }
  } else if (next.kind === "diagram") {
    const selected = new Set(selectedNodeIds);
    const target = next.nodes.find((node) => selected.has(node.id)) ?? next.nodes[0];
    if (target !== undefined) target.label = `${target.label} · ${prompt.slice(0, 24)}`;
  } else {
    next.nodes.push({
      id: `${next.id}:node:${next.nodes.length + 1}`,
      kind: "text",
      label: "Prompt result",
      x: 48,
      y: 48 + next.nodes.length * 64,
      width: 320,
      height: 44,
      fill: "#ffffff",
      color: "#1f2933",
      text: prompt,
      borderRadius: 12,
    });
  }
  return next;
}

function variantPrototype(source: Prototype, placeholderId: string, anchor: { x: number; y: number }, variantNumber: number): Prototype {
  if (source.kind === "mobile") return createMobilePrototype(placeholderId, source.title, anchor, variantNumber);
  if (source.kind === "web") return createWebPrototype(placeholderId, source.title, anchor, variantNumber);
  const next = structuredClone(source);
  next.id = placeholderId;
  next.artifactId = placeholderId;
  delete next.boardElementId;
  delete next.elementRevision;
  delete next.artifactRevisionId;
  delete next.artifactHeadRevisionId;
  delete next.placementIdentityUnresolved;
  next.title = `${source.title} · variant ${variantNumber}`;
  next.x = anchor.x;
  next.y = anchor.y;
  next.status = "draft";
  next.variantOf = source.artifactId;
  next.version = 1;
  return next;
}

function applyFixtureOrganization(request: CanvasOrganizationRequest, current: WorkspaceSnapshot): WorkspaceSnapshot {
  const next = structuredClone(current);
  const frames = next.frames ?? [];
  const prototype = (elementId: string) => next.prototypes.find((item) => (item.boardElementId ?? item.id) === elementId);
  if (request.action === "create_frame") {
    const frameId = `fixture-frame:${request.idempotencyKey}`;
    frames.push({ id: frameId, name: request.name, ...request.frame, locked: false, collapsed: false, bookmarked: false, childElementIds: request.children.map((child) => child.elementId) });
    request.children.forEach((child) => {
      const item = prototype(child.elementId);
      if (item !== undefined) Object.assign(item, { frameId, x: child.x, y: child.y });
    });
  } else if (request.action === "update_frame") {
    const frame = frames.find((item) => item.id === request.frameId);
    if (frame !== undefined) Object.assign(frame, request.fields);
  } else if (request.action === "set_bookmark") {
    const frame = frames.find((item) => item.id === request.elementId);
    if (frame !== undefined) frame.bookmarked = request.bookmarked;
    const item = prototype(request.elementId);
    if (item !== undefined) item.bookmarked = request.bookmarked;
  } else if (request.action === "move_element") {
    const item = prototype(request.elementId);
    if (item !== undefined) {
      item.x = request.x;
      item.y = request.y;
      if (request.frameId === undefined) delete item.frameId;
      else item.frameId = request.frameId;
    }
    frames.forEach((frame) => { frame.childElementIds = frame.childElementIds.filter((id) => id !== request.elementId); });
    const target = request.frameId === undefined ? undefined : frames.find((frame) => frame.id === request.frameId);
    if (target !== undefined) {
      target.childElementIds.push(request.elementId);
      if (request.frameWidth !== undefined) target.width = request.frameWidth;
      if (request.frameHeight !== undefined) target.height = request.frameHeight;
    }
  } else if (request.action === "move_frame") {
    const frame = frames.find((item) => item.id === request.frameId);
    if (frame !== undefined) Object.assign(frame, { x: request.x, y: request.y });
  } else {
    request.children.forEach((child) => {
      const item = prototype(child.elementId);
      if (item !== undefined) { item.x = child.x; item.y = child.y; delete item.frameId; }
    });
    next.frames = frames.filter((frame) => frame.id !== request.frameId);
  }
  if (request.action !== "delete_frame") next.frames = frames;
  next.boardRevision = request.expectedBoardRevision + 1;
  return next;
}

export function createFixtureProductAdapter(options: FixtureAdapterOptions = {}): ProductAdapter {
  const delayMs = options.delayMs ?? 260;
  const now = options.now ?? (() => new Date().toISOString());
  let variantNumber = 1;
  let projectContext = defaultProjectContext(now());
  return {
    async loadWorkspace() {
      return { projectId: "project-demo", projectName: "Untitled project", intent: "", prototypes: [], conversations: [] };
    },
    async loadProjectContext() { return structuredClone(projectContext); },
    async saveProjectContext(request) {
      projectContext = {
        id: `context-fixture-${request.expectedRevisionNumber + 1}`,
        projectId: projectContext.projectId,
        revisionNumber: request.expectedRevisionNumber + 1,
        ...(request.expectedRevisionNumber === 0 ? {} : { parentRevisionId: projectContext.id }),
        projectGoals: structuredClone(request.projectGoals),
        targetAudiences: structuredClone(request.targetAudiences),
        brandVoice: structuredClone(request.brandVoice),
        semanticRationale: structuredClone(request.semanticRationale),
        accessibilityPolicy: structuredClone(request.accessibilityPolicy),
        forbiddenPatterns: structuredClone(request.forbiddenPatterns),
        ...(request.designSystemRevisionId === undefined ? {} : { designSystemRevisionId: request.designSystemRevisionId }),
        createdBy: "human-demo",
        createdAt: now(),
      };
      return structuredClone(projectContext);
    },
    async createWorkspace(request) {
      reportProgress(request, "structuring");
      await wait(delayMs);
      const prototype = finishFixtureGeneration(request, generatedPrototype(request));
      return {
        projectId: `project:${request.placeholderId}`,
        projectName: request.intent.trim().slice(0, 42) || "Untitled project",
        intent: request.intent,
        prototypes: [prototype],
        conversations: [
          { id: `${request.placeholderId}:prompt`, role: "user", text: request.intent, createdAt: now() },
          { id: `${request.placeholderId}:result`, role: "assistant", text: `Created a structured ${prototype.kind} draft.`, createdAt: now() },
        ],
      };
    },
    async generate(request) {
      reportProgress(request, "structuring");
      await wait(delayMs);
      if (request.currentPrototype !== undefined && request.createVariant === true) {
        const result = variantPrototype(request.currentPrototype, request.placeholderId, request.anchor, variantNumber);
        result.variantOf = request.currentPrototype.artifactRevisionId ?? request.currentPrototype.artifactId;
        const baseRevisionId = request.variantBaseRevisionId ?? request.currentPrototype.artifactRevisionId;
        if (baseRevisionId !== undefined) result.variantBaseRevisionId = baseRevisionId;
        result.variantBranchId = `fixture-variant:${request.placeholderId}`;
        if (request.modelId !== undefined) {
          result.variantModelRoute = { providerId: "deterministic-demo", modelId: request.modelId, displayName: request.modelId };
        }
        variantNumber += 1;
        return { prototype: finishFixtureGeneration(request, result) };
      }
      if (request.currentPrototype !== undefined && request.scope !== "canvas" && request.scope !== "generate-here") {
        const revised = revisedPrototype(request.currentPrototype, request.prompt, request.selectedNodeIds);
        return { prototype: finishFixtureGeneration(request, revised) };
      }
      const normalized = request.prompt.toLowerCase();
      if (normalized.includes("mobile") || normalized.includes("app")) return { prototype: finishFixtureGeneration(request, createMobilePrototype(request.placeholderId, request.prompt, request.anchor)) };
      if (normalized.includes("web") || normalized.includes("dashboard") || normalized.includes("site")) return { prototype: finishFixtureGeneration(request, createWebPrototype(request.placeholderId, request.prompt, request.anchor)) };
      const diagramType = diagramTypeForIntent(request.prompt);
      if (diagramType !== undefined || normalized.includes("diagram") || request.prompt.includes("图")) {
        return { prototype: finishFixtureGeneration(request, createDiagramPrototype(request.placeholderId, request.prompt, request.anchor, diagramType ?? "architecture")) };
      }
      return { prototype: finishFixtureGeneration(request, createBlankPrototype(request.placeholderId, request.prompt, request.anchor)) };
    },
    async saveDraft(prototype) { return { prototype: structuredClone(prototype) }; },
    async loadArtifactHistory() { throw new Error("Artifact history requires the durable Product runtime."); },
    async restoreArtifactRevision() { throw new Error("Artifact Restore requires the durable Product runtime."); },
    async keep(prototype) { return { ...structuredClone(prototype), status: "kept" }; },
    async discard() {},
    async organize(request, current) { return applyFixtureOrganization(request, current); },
  };
}

function desktopGenerationResources(body: Record<string, unknown>, expectedSessionId?: string): LocalGeneratedArtifactResources {
  if (body["generatedResources"] === undefined && body["resourceSessionId"] === undefined) return {};
  const resourceSessionId = body["resourceSessionId"];
  if (expectedSessionId === undefined || resourceSessionId !== expectedSessionId) throw new Error("Generated resources belong to a different Canvas session.");
  const resources = body["generatedResources"];
  if (!Array.isArray(resources) || resources.length > 512) throw new Error("Generated resources are malformed.");
  const bindings = parseArtifactResourceBindings(resources.map(value => object(value)["binding"]));
  const generatedResources = resources.map((value, index) => {
    const resource = object(value)["resource"], binding = bindings[index]!;
    validateArtifactResourceRef(resource);
    if (resource.hash !== binding.hash) throw new Error("Generated resource binding does not match its content.");
    return { resource: structuredClone(resource), binding };
  });
  return { resourceSessionId, generatedResources };
}

async function generateLlmPrototype(
  fetcher: FetchLike,
  intent: string,
  placeholderId: string,
  anchor: { x: number; y: number },
  artifactKind: "mobile" | "web" | "diagram" | "poster" | "scene" | DiagramType,
  connection: unknown,
  endpoint: string,
  onProgress?: (progress: GenerationProgressUpdate) => void,
  onInteraction?: (interaction: GenerationInteraction) => void,
  artifactEdit?: ArtifactEditInput,
  images?: EntryRequest | GenerationRequest,
): Promise<PrototypeGenerationResult> {
  onProgress?.("structuring");
  let progress: PrototypeGenerationProgress | undefined;
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({
      intent,
      prototypeId: placeholderId,
      artifactKind,
      ...(images?.desktopSessionId === undefined ? {} : { desktopSessionId: images.desktopSessionId }),
      ...(images?.purpose === undefined ? {} : { purpose: images.purpose }),
      ...(artifactEdit === undefined ? {} : { artifactEdit }),
      ...(images?.referenceImages?.length ? { referenceImages: images.referenceImages } : {}),
      ...(images?.imageReferences?.length ? { imageReferences: images.imageReferences } : {}),
      ...(isDiagramType(artifactKind) ? { diagramType: artifactKind } : {}),
      ...(connection === undefined ? {} : { connection }),
    }),
  }, images);
  const result = await readGenerationResponse(response, (update) => { progress = update; onProgress?.(update); }, onInteraction);
  const body = object(result.body);
  if (result.statusCode >= 400) {
    const error = body["error"];
    const message = typeof error === "object" && error !== null && typeof object(error)["message"] === "string"
      ? object(error)["message"] as string
      : `LLM artifact generation failed (${result.statusCode}).`;
    throw new Error(message);
  }
  const documentRead = readBrowserArtifactDocument(body["document"]);
  if (documentRead.status !== "supported") throw new Error("Generated artifact kind is unsupported.");
  const document = documentRead.document;
  if (body["progress"] !== undefined) { progress = parseGenerationProgress(body["progress"]); onProgress?.(progress); }
  assertCompletedProgress(progress);
  onProgress?.("validating");
  if (isNativeGenerationKind(artifactKind) && document.kind !== artifactKind) throw new Error("Generated artifact does not match the requested native type.");
  if (artifactEdit !== undefined && document.prototypeId !== artifactEdit.document.prototypeId) throw new Error("The edited artifact must preserve its identity.");
  const prototype = prototypeFromGeneratedDocument(document as PrototypeArtifactDocument as unknown as ArtifactDocument, placeholderId, anchor);
  onProgress?.("rendering");
  return { prototype: { ...prototype, ...(images?.desktopSubmissionId === undefined ? {} : { generationId: images.desktopSubmissionId }), ...(progress === undefined ? {} : generationProgressFields(progress)) }, ...desktopGenerationResources(body, images?.desktopSessionId) };
}

export function createLlmProductAdapter(options: LlmProductAdapterOptions = {}): ProductAdapter {
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date().toISOString());
  const endpoint = options.endpoint ?? "/api/dev/prototype-generation";
  const fixture = createFixtureProductAdapter({ delayMs: 0, now });
  return {
    ...(options.respondToGenerationInteraction === undefined ? {} : { respondToGenerationInteraction: options.respondToGenerationInteraction }),
    loadWorkspace: fixture.loadWorkspace,
    loadArtifactHistory: fixture.loadArtifactHistory,
    restoreArtifactRevision: fixture.restoreArtifactRevision,
    loadProjectContext: fixture.loadProjectContext,
    saveProjectContext: fixture.saveProjectContext,
    async createWorkspace(request) {
      const artifactKind = request.artifactKind ?? (request.preset === "custom" && request.customOutput === "software-diagram"
        ? nativeKindForIntent(request.intent) ?? request.diagramType ?? "diagram"
        : request.preset === "mobile" || request.preset === "web"
          ? request.preset
          : undefined);
      if (artifactKind === undefined) return fixture.createWorkspace(request);
      const { prototype, ...resources } = request.referenceScenario !== undefined && (artifactKind === "web" || artifactKind === "mobile")
        ? { prototype: prototypeFromRevision({ revisionId: `development:${request.placeholderId}`, revisionNumber: 1, status: "draft", document: (await import("@societas/prototype-artifacts")).createUiReferencePrototype({ scenario: request.referenceScenario, preset: artifactKind, prototypeId: request.placeholderId, now: now() }) as unknown as ArtifactDocument }, { transform: request.anchor }) }
        : await generateLlmPrototype(fetcher, request.intent, request.placeholderId, request.anchor, artifactKind, options.connection?.(), endpoint, request.onProgress, request.onInteraction, undefined, request);
      if (request.referenceScenario !== undefined) reportProgress(request, "rendering");
      return {
        ...resources,
        projectId: `project:${request.placeholderId}`,
        projectName: request.intent.trim().slice(0, 42) || "Untitled project",
        intent: request.intent,
        prototypes: [prototype],
        conversations: [
          { id: `${request.placeholderId}:prompt`, role: "user", text: request.intent, createdAt: now() },
          { id: `${request.placeholderId}:result`, role: "assistant", text: request.referenceScenario === undefined ? `Interpreted the request as a ${prototype.kind === "diagram" ? prototype.diagramType : prototype.kind} and generated validated editable data.` : "Opened an editable reference example. Interactions simulate local data; review the design and try Preview.", createdAt: now() },
        ],
      };
    },
    async generate(request) {
      const modifyingArtifact = request.currentPrototype !== undefined
        && request.createVariant !== true
        && request.scope !== "canvas"
        && request.scope !== "generate-here";
      const inferredDiagramType = diagramTypeForIntent(request.prompt);
      const normalizedPrompt = request.prompt.toLowerCase();
      const requestedKind = modifyingArtifact
        ? request.currentPrototype?.kind === "diagram" ? request.currentPrototype.diagramType : request.currentPrototype?.kind
        : request.artifactKind ?? nativeKindForIntent(request.prompt) ?? inferredDiagramType
          ?? (normalizedPrompt.includes("diagram") || request.prompt.includes("图") ? "diagram" : undefined)
          ?? (normalizedPrompt.includes("mobile") || normalizedPrompt.includes("app") ? "mobile" : undefined)
          ?? (normalizedPrompt.includes("web") || normalizedPrompt.includes("dashboard") || normalizedPrompt.includes("site") ? "web" : undefined);
      if (modifyingArtifact && requestedKind === "blank") throw new Error("Blank artifacts do not support semantic edits.");
      if (requestedKind === undefined || requestedKind === "blank") return fixture.generate(request);
      if (requestedKind === "unsupported" || modifyingArtifact && isNativeGenerationKind(requestedKind)) throw new Error("This document requires its native editing workflow.");
      const current = modifyingArtifact ? request.currentPrototype : undefined;
      const artifactEdit = current === undefined ? undefined : (await import("@societas/product-runtime/artifact-edit-input")).parseArtifactEditInput({
        document: prototypeDocumentForContext(current), scope: request.scope,
        ...((current.kind === "mobile" || current.kind === "web") && request.scope !== "prototype" ? { pageId: request.pageId ?? current.activePageId } : {}),
        semanticObjectIds: request.scope === "selection" ? request.selectedNodeIds : [],
      }, current.artifactId, requestedKind);
      const result = await generateLlmPrototype(fetcher, request.prompt, current?.artifactId ?? request.placeholderId, current === undefined ? request.anchor : { x: current.x, y: current.y }, requestedKind, options.connection?.(), endpoint, request.onProgress, request.onInteraction, artifactEdit, request);
      if (current === undefined) return result;
      const { prototype: generated, ...resources } = result;
      return {
        ...resources,
        prototype: {
          ...current, ...generated, id: current.id, artifactId: current.artifactId, x: current.x, y: current.y, locked: current.locked,
          artifactRevisionId: current.artifactRevisionId, version: current.version + 1,
          ...((current.kind === "mobile" || current.kind === "web") && (generated.kind === "mobile" || generated.kind === "web") ? { deviceFrame: generated.deviceFrame } : {}),
          ...(current.kind === "diagram" && generated.kind === "diagram" ? { width: Math.max(current.width, generated.width), height: Math.max(current.height, generated.height) } : {}),
          ...((current.kind === "mobile" || current.kind === "web") && (generated.kind === "mobile" || generated.kind === "web") && generated.pages.some((page) => page.id === current.activePageId) ? { activePageId: current.activePageId } : {}),
        },
      };
    },
    keep: fixture.keep,
    saveDraft: fixture.saveDraft,
    discard: fixture.discard,
    organize: fixture.organize,
  };
}

export function createDesktopProductAdapter(bridge: CanvasDesktopBridge): ProductAdapter {
  return createLlmProductAdapter({
    respondToGenerationInteraction: (id, response) => bridge.models.respondToGenerationInteraction(id, response),
    fetch: async (input, init, originalRequest) => {
      if (input !== "/api/dev/prototype-generation" || init?.method !== "POST" || typeof init.body !== "string") {
        return { ok: false, status: 404, json: async () => ({ error: { message: "Desktop model route was not found." } }) };
      }
      try {
        const body = object(JSON.parse(init.body) as unknown);
        const intent = body["intent"];
        const prototypeId = body["prototypeId"];
        const artifactKind = body["artifactKind"];
        const purpose = parseHtmlAppPurpose(body["purpose"]);
        const sessionId = body["desktopSessionId"];
        if (typeof intent !== "string" || typeof prototypeId !== "string" || typeof artifactKind !== "string") {
          throw new Error("Desktop artifact generation request is invalid.");
        }
        if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 240)) throw new Error("Desktop generation session is invalid.");
        const artifactEdit = body["artifactEdit"] === undefined ? undefined : (await import("@societas/product-runtime/artifact-edit-input")).parseArtifactEditInput(body["artifactEdit"], prototypeId, artifactKind);
        const generation = { intent, prototypeId, artifactKind, ...(sessionId === undefined ? {} : { sessionId }), ...(purpose === undefined ? {} : { purpose }), ...(body["referenceImages"] === undefined ? {} : { referenceImages: body["referenceImages"] as EntryRequest["referenceImages"] }), ...(body["imageReferences"] === undefined ? {} : { imageReferences: body["imageReferences"] as EntryRequest["imageReferences"] }), ...(artifactEdit === undefined ? {} : { artifactEdit }) };
        const recovery = bridge.models.retainedGeneration;
        let retained: { sessionId: string; submissionId: string } | undefined;
        if (recovery !== undefined) {
          if (sessionId === undefined || originalRequest?.desktopSubmissionId === undefined) throw new Error("Save the original Canvas and submission identity before generating.");
          // Keep the user-facing request separately from its normalized model
          // input. Only the known live callbacks are omitted from the JSON record.
          const request = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(originalRequest).filter(([key]) => !["onProgress", "onInteraction", "onDesktopPrepared"].includes(key))))) as Record<string, unknown>;
          const record = await recovery.prepare({ submissionId: originalRequest.desktopSubmissionId, generation,
            presentation: { surface: "intent" in originalRequest ? "home" : "canvas", request },
            ...(originalRequest.desktopExpectedAccountId === undefined ? {} : { expectedAccountId: originalRequest.desktopExpectedAccountId }),
          });
          retained = { sessionId, submissionId: record.id };
          await originalRequest.onDesktopPrepared?.(record);
        }
        let closed = false;
        const encoder = new TextEncoder();
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (value: unknown) => { if (!closed) controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`)); };
            const onProgress = (progress: PrototypeGenerationProgress) => send({ type: "progress", progress });
            const onInteraction = (interaction: GenerationInteraction) => send({ type: "interaction", interaction });
            const generate = retained !== undefined && recovery !== undefined
              ? recovery.resume(retained, onProgress, onInteraction).then(outcome => {
                if (outcome.status === "unconfirmed") throw new Error(outcome.message);
                return outcome.result;
              })
              : bridge.models.generatePrototype(generation, onProgress, onInteraction);
            void generate.then(
              (body) => send({ type: "result", statusCode: 200, body }),
              (error: unknown) => send({ type: "result", statusCode: 502, body: { error: { message: error instanceof Error ? error.message : "Desktop generation failed." } } }),
            ).finally(() => { if (!closed) { closed = true; controller.close(); } });
          },
          cancel() { closed = true; },
        }), { headers: { "content-type": "application/x-ndjson" } });
      } catch (error) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: { message: error instanceof Error ? error.message : "Desktop artifact generation failed." } }),
        };
      }
    },
  });
}

type FetchLike = (input: string, init?: RequestInit, localRequest?: EntryRequest | GenerationRequest) => Promise<GenerationResponse>;

interface HttpAdapterOptions {
  projectId?: string;
  boardId?: string;
  fetch?: FetchLike;
  now?: () => string;
}

export class ProductApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProductApiError";
  }
}

interface DraftPayload { generationId: string; revision: RevisionPayload; placement?: PlacementPayload }

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Product API returned a malformed response.");
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Product API returned a malformed string.");
  return value;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error("Product API returned a malformed revision number.");
  }
  return value as number;
}

function revision(value: unknown): RevisionPayload {
  const record = object(value);
  const rawDocument = object(record["document"]);
  let document = rawDocument as unknown as ArtifactDocument;
  if (rawDocument["kind"] === "poster" || rawDocument["kind"] === "scene" || !["ui", "html", "diagram", "blank"].includes(String(rawDocument["kind"])) || rawDocument["schemaVersion"] !== undefined && rawDocument["schemaVersion"] !== 1) {
    const read = readBrowserArtifactDocument(rawDocument);
    document = read.status === "supported" ? read.document as ArtifactDocument : { kind: "unsupported", prototypeId: read.artifactId, name: read.name, envelope: read };
  }
  const status = record["status"];
  if (status !== "draft" && status !== "kept") throw new Error("Product API returned an unsupported revision status.");
  const variantValue = record["variant"];
  let variant: RevisionPayload["variant"];
  if (variantValue !== undefined) {
    const lineage = object(variantValue);
    const route = object(lineage["modelRoute"]);
    variant = {
      branchId: string(lineage["branchId"]),
      baseArtifactRevisionId: string(lineage["baseArtifactRevisionId"]),
      baseContentHash: string(lineage["baseContentHash"]),
      modelRoute: {
        providerId: string(route["providerId"]),
        modelId: string(route["modelId"]),
        displayName: string(route["displayName"]),
      },
    };
  }
  return {
    revisionId: string(record["revisionId"]),
    revisionNumber: number(record["revisionNumber"], 1),
    ...(record["restoredFromRevisionId"] === undefined ? {} : { restoredFromRevisionId: string(record["restoredFromRevisionId"]) }),
    status,
    document,
    ...(variant === undefined ? {} : { variant }),
  };
}

function exactFields(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const fields = new Set(allowed);
  if (Object.keys(record).some((key) => !fields.has(key))) throw new Error(`Product API returned an unsupported ${label} field.`);
}

function canonicalTimestamp(value: unknown): string {
  const timestamp = string(value);
  if (Number.isNaN(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp) {
    throw new Error("Product API returned a malformed timestamp.");
  }
  return timestamp;
}

function historyRevision(value: unknown, artifactId: string, projectId: string, kind: ArtifactHistory["kind"]): ArtifactHistoryRevision {
  const record = object(value);
  exactFields(record, [
    "revisionId", "artifactId", "projectId", "revisionNumber", "parentRevisionId", "restoredFromRevisionId", "variant",
    "status", "document", "contentHash", "createdBy", "createdAt",
  ], "artifact revision");
  if (record["artifactId"] !== artifactId || record["projectId"] !== projectId) {
    throw new Error("Product API returned artifact history outside the requested scope.");
  }
  const document = record["document"];
  validatePrototypeArtifactDocument(document);
  if (document.kind !== kind) throw new Error("Product API returned mixed artifact kinds in one history.");
  if (document.prototypeId !== artifactId) throw new Error("Product API returned artifact history outside the requested scope.");
  const parsed = revision(record);
  const revisionNumber = safeInteger(record["revisionNumber"]);
  if (revisionNumber < 1) throw new Error("Product API returned a malformed revision number.");
  const contentHash = string(record["contentHash"]);
  if (!/^(?:sha256:)?[a-f0-9]{64}$/u.test(contentHash)) throw new Error("Product API returned a malformed artifact content hash.");
  return {
    revisionId: parsed.revisionId,
    revisionNumber,
    ...(record["parentRevisionId"] === undefined ? {} : { parentRevisionId: string(record["parentRevisionId"]) }),
    ...(record["restoredFromRevisionId"] === undefined ? {} : { restoredFromRevisionId: string(record["restoredFromRevisionId"]) }),
    status: parsed.status,
    contentHash,
    createdBy: string(record["createdBy"]),
    createdAt: canonicalTimestamp(record["createdAt"]),
    prototype: prototypeFromRevision({ ...parsed, document: document as ArtifactDocument }),
  };
}

function artifactHistory(value: unknown, projectId: string): ArtifactHistory {
  const body = object(value);
  exactFields(body, ["schemaVersion", "artifact", "revisions"], "artifact history response");
  if (body["schemaVersion"] !== 1) throw new Error("Product API returned an unsupported artifact history schema.");
  const artifact = object(body["artifact"]);
  exactFields(artifact, ["artifactId", "projectId", "kind", "currentRevisionId", "createdBy", "createdAt", "deletedAt"], "artifact");
  const artifactId = string(artifact["artifactId"]);
  if (artifact["projectId"] !== projectId || artifact["deletedAt"] !== undefined) {
    throw new Error("Product API returned artifact history outside the requested Project.");
  }
  const kind = artifact["kind"];
  if (kind !== "ui" && kind !== "html" && kind !== "diagram" && kind !== "blank") throw new Error("Product API returned an unsupported artifact kind.");
  const revisionsValue = body["revisions"];
  if (!Array.isArray(revisionsValue) || revisionsValue.length < 1 || revisionsValue.length > 1_000) {
    throw new Error("Product API returned malformed artifact history.");
  }
  const revisions = revisionsValue.map((item) => historyRevision(item, artifactId, projectId, kind));
  const revisionIndexById = new Map<string, number>();
  for (let i = 0; i < revisions.length; i += 1) {
    const id = revisions[i]!.revisionId;
    if (revisionIndexById.has(id)) throw new Error("Product API returned duplicate artifact revisions.");
    revisionIndexById.set(id, i);
  }
  revisions.forEach((item, index) => {
    if (index > 0 && item.revisionNumber !== revisions[index - 1]!.revisionNumber + 1) {
      throw new Error("Product API returned non-contiguous artifact history.");
    }
    if (index === 0 ? item.parentRevisionId !== undefined : item.parentRevisionId !== revisions[index - 1]?.revisionId) {
      throw new Error("Product API returned invalid artifact revision lineage.");
    }
    if (item.restoredFromRevisionId !== undefined) {
      const sourceIndex = revisionIndexById.get(item.restoredFromRevisionId) ?? -1;
      if (sourceIndex < 0 || sourceIndex >= index || item.restoredFromRevisionId === item.parentRevisionId || item.status !== "kept") {
        throw new Error("Product API returned invalid artifact Restore provenance.");
      }
    }
  });
  const currentRevisionId = string(artifact["currentRevisionId"]);
  if (revisions.at(-1)?.revisionId !== currentRevisionId) {
    throw new Error("Product API returned artifact history without its current head.");
  }
  return {
    artifactId,
    currentRevisionId,
    kind,
    createdBy: string(artifact["createdBy"]),
    createdAt: canonicalTimestamp(artifact["createdAt"]),
    revisions,
  };
}

function placement(value: unknown): PlacementPayload {
  const record = object(value);
  const transform = typeof record["transform"] === "object" && record["transform"] !== null ? object(record["transform"]) : undefined;
  return {
    ...(typeof record["elementId"] === "string" ? { elementId: record["elementId"] } : {}),
    ...(record["elementRevision"] === undefined ? {} : { elementRevision: safeInteger(record["elementRevision"]) }),
    ...(record["artifactHeadRevisionId"] === undefined ? {} : { artifactHeadRevisionId: string(record["artifactHeadRevisionId"]) }),
    ...(typeof record["parentId"] === "string" ? { parentId: record["parentId"] } : {}),
    ...(transform === undefined ? {} : { transform: { x: number(transform["x"]), y: number(transform["y"]) } }),
    width: number(record["width"]),
    height: number(record["height"]),
    locked: record["locked"] === true,
    bookmarked: record["bookmarked"] === true,
    ...(record["revision"] === undefined ? {} : { revision: revision(record["revision"]) }),
  };
}

function canvasFrame(value: unknown): CanvasFrame {
  const record = object(value);
  const transform = object(record["transform"]);
  const childElementIds = record["childElementIds"];
  if (!Array.isArray(childElementIds)) throw new Error("Product API returned malformed Frame children.");
  return {
    id: string(record["elementId"]),
    name: string(record["name"]),
    x: number(transform["x"]),
    y: number(transform["y"]),
    width: number(record["width"]),
    height: number(record["height"]),
    locked: record["locked"] === true,
    collapsed: record["collapsed"] === true,
    bookmarked: record["bookmarked"] === true,
    childElementIds: childElementIds.map(string),
  };
}

function draft(value: unknown): DraftPayload {
  const record = object(value);
  return {
    generationId: string(record["generationId"]),
    revision: revision(record["revision"]),
    ...(record["placement"] === undefined ? {} : { placement: placement(record["placement"]) }),
  };
}

export function prototypeFromRevisionResponse(value: unknown): Prototype {
  return prototypeFromRevision(revision(value));
}

export function workspaceSnapshotFromBody(
  value: unknown,
  projectId: string,
  current?: WorkspaceSnapshot,
): WorkspaceSnapshot {
  const body = object(value);
  const values = body["prototypes"];
  const prototypes = Array.isArray(values) ? values.map((item) => {
    const placed = placement(item);
    if (placed.revision === undefined) throw new Error("Workspace placement is missing its artifact revision.");
    return prototypeFromRevision(placed.revision, placed);
  }) : [];
  if (prototypes.some((prototype) => prototype.boardElementId === undefined) || new Set(prototypes.map((prototype) => prototype.id)).size !== prototypes.length) throw new Error("Workspace placements must have unique Board element identities.");
  const frameValues = body["frames"];
  const frames = Array.isArray(frameValues) ? frameValues.map(canvasFrame) : [];
  const board = object(body["board"]);
  const canvas = body["canvas"] === undefined ? undefined : object(body["canvas"]);
  if (canvas !== undefined && (canvas["projectId"] !== projectId || canvas["canvasId"] !== body["boardId"])) throw new Error("Workspace canvas belongs to another scope.");
  const intent = canvas === undefined ? "" : canvas["intent"];
  if (typeof intent !== "string") throw new Error("Workspace canvas prompt is invalid.");
  const conversations = [...(current?.conversations ?? [])];
  const conversationIds = new Set(conversations.map((entry) => entry.id));
  const placementsByArtifactId = new Map<string, Prototype[]>();
  for (let i = 0; i < prototypes.length; i += 1) {
    const prototype = prototypes[i]!;
    let list = placementsByArtifactId.get(prototype.artifactId);
    if (list === undefined) {
      list = [];
      placementsByArtifactId.set(prototype.artifactId, list);
    }
    list.push(prototype);
  }
  const generations = body["generations"];
  if (Array.isArray(generations)) for (const value of generations) {
    const run = object(value);
    const generationId = string(run["generationId"]), prototypeId = string(run["prototypeId"]);
    const placeholderId = run["idempotencyKey"] === undefined ? prototypeId : string(run["idempotencyKey"]);
    const prompt = string(run["intent"]), createdAt = string(run["createdAt"]), updatedAt = string(run["updatedAt"]);
    const status = run["status"], kind = run["kind"];
    if (!["running", "interrupted", "failed", "completed"].includes(String(status))
      || !(kind === "mobile" || kind === "web" || kind === "diagram" || isNativeGenerationKind(kind) || isDiagramType(kind))) throw new Error("Saved generation is invalid.");
    const progress = run["progress"] === undefined ? undefined : parseGenerationProgress(run["progress"]);
    const promptId = `${generationId}:prompt`;
    if (!conversationIds.has(promptId)) {
      conversationIds.add(promptId);
      conversations.push({ id: promptId, role: "user", text: prompt, createdAt });
    }
    const placements = placementsByArtifactId.get(prototypeId) ?? [];
    const completed = placements.length === 1 ? placements[0] : placements.find((prototype) => prototype.id === run["placementId"]);
    if (completed !== undefined) {
      completed.generationId = generationId;
      completed.generationPlaceholderId = placeholderId;
      if (progress !== undefined) Object.assign(completed, generationProgressFields(progress));
    }
    if (status === "completed") {
      const resultId = `${generationId}:result`;
      if (!conversationIds.has(resultId)) {
        conversationIds.add(resultId);
        conversations.push({ id: resultId, role: "assistant", text: progress?.warnings?.some(warning => warning.code === "generation_native_manual_takeover") ? "Saved the existing draft for manual editing. Review its unfinished checks before using it." : "Created an editable Draft.", createdAt: updatedAt, ...(progress === undefined ? {} : { generationProgress: progress }) });
      }
      continue;
    }
    if (placements.length > 0) continue;
    const anchor = object(run["anchor"]);
    if (typeof anchor["x"] !== "number" || !Number.isFinite(anchor["x"]) || typeof anchor["y"] !== "number" || !Number.isFinite(anchor["y"])) throw new Error("Saved generation position is invalid.");
    const targetKind = kind as Parameters<typeof generationPlaceholderForKind>[0];
    const presentation = generationPlaceholderForKind(targetKind, prompt);
    const placeholder = createPlaceholder(placeholderId, { x: anchor["x"], y: anchor["y"] }, presentation.label, presentation.size, targetKind);
    const previews = run["pagePreviews"];
    if (!Array.isArray(previews)) throw new Error("Saved generation previews are invalid.");
    const documents = new Map(previews.map((value) => {
      const preview = object(value), pageId = string(preview["pageId"]), document = preview["document"];
      validatePrototypeArtifactDocument(document);
      const page = progress?.pages?.find((page) => page.id === pageId);
      if (document.kind !== "html" || page === undefined || page.entrypoint !== document.entrypoint) throw new Error("Saved generation preview does not match its page.");
      return [pageId, document];
    }));
    const failure = run["failure"] === undefined ? undefined : object(run["failure"]);
    Object.assign(placeholder, {
      status: "interrupted",
      generationId,
      generationPlaceholderId: placeholderId,
      generationRecovery: { intent: prompt, status, canResume: run["canResume"] === true, ...(typeof run["hasCheckpoint"] === "boolean" ? { hasCheckpoint: run["hasCheckpoint"] } : {}), ...(typeof run["hasNativeDraft"] === "boolean" ? { hasNativeDraft: run["hasNativeDraft"] } : {}), createdAt },
      ...(progress === undefined ? {} : generationProgressFields(progress)),
      generationStartedAt: Date.parse(createdAt),
      generationUpdatedAt: Date.parse(updatedAt),
      generationLabel: status === "running" ? "Checking the previous run. Saved work will be available to resume if it has stopped."
        : typeof failure?.["message"] === "string" ? failure["message"] : "Generation was interrupted. Your saved progress is available.",
      generationPages: progress?.pages?.map((page) => ({ ...page, ...(documents.has(page.id) ? { document: documents.get(page.id) } : {}) })),
    });
    prototypes.push(placeholder);
  }
  return normalizeWorkspaceSnapshot({
    projectId,
    boardId: string(body["boardId"]),
    boardRevision: safeInteger(board["boardRevision"]),
    contextRevisionId: string(board["contextRevisionId"]),
    projectName: current?.projectName ?? (canvas === undefined ? undefined : string(canvas["title"])) ?? prototypes[0]?.title ?? "Untitled project",
    intent: current?.intent ?? intent,
    prototypes,
    frames,
    conversations,
  });
}

function draftPlacement(prototype: Prototype) {
  return {
    x: prototype.x,
    y: prototype.y,
    ...(prototype.kind === "diagram" || prototype.kind === "blank" ? { width: prototype.width, height: prototype.height } : {}),
    locked: prototype.locked,
  };
}

function generationKind(intent: string, preset?: EntryRequest["preset"], output?: EntryRequest["customOutput"], diagramType?: EntryRequest["diagramType"]): "mobile" | "web" | "diagram" | "poster" | "scene" | DiagramType {
  if (preset === "mobile") return "mobile";
  if (preset === "web") return "web";
  if (output !== undefined && output !== "software-diagram") throw new Error("The durable backend does not support Blank or custom-size generation yet.");
  if (diagramType !== undefined) return diagramType;
  return nativeKindForIntent(intent) ?? diagramTypeForIntent(intent) ?? "diagram";
}

export function createHttpProductAdapter(options: HttpAdapterOptions = {}): ProductAdapter {
  const projectId = options.projectId ?? "project-demo";
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date().toISOString());
  let knownPlacements: Prototype[] = [];
  const rememberWorkspace = (snapshot: WorkspaceSnapshot) => {
    knownPlacements = snapshot.prototypes;
    return snapshot;
  };
  const assertLegacyWrite = (prototype: Prototype) => {
    if (prototype.placementIdentityUnresolved || knownPlacements.filter((candidate) => candidate.artifactId === prototype.artifactId).length > 1) {
      throw new Error("This action requires placement-aware saving. Other placements of this artifact were kept unchanged.");
    }
  };
  const etagCache = new Map<string, { etag: string; body: Record<string, unknown> }>();
  const request = async (path: string, init?: RequestInit, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void) => {
    const url = withBoardScope(`/api/projects/${encodeURIComponent(projectId)}${path}`, options.boardId);
    const isConditionalGet = (init?.method === undefined || init.method.toUpperCase() === "GET") && path === "/workspace";
    const cached = isConditionalGet ? etagCache.get(url) : undefined;
    const mergedHeaders: Record<string, string> = {
      ...NATIVE_ARTIFACT_HEADERS,
      ...Object.fromEntries(new Headers(init?.headers).entries()),
    };
    if (cached !== undefined && !("if-none-match" in mergedHeaders)) {
      mergedHeaders["if-none-match"] = cached.etag;
    }
    const response = await fetcher(url, { ...init, headers: mergedHeaders });
    if (response.status === 304 && cached !== undefined) {
      return cached.body;
    }
    const result = await readGenerationResponse(response, onProgress, onInteraction);
    const body = result.body;
    if (result.statusCode >= 400) {
      const rejection = object(body)["rejection"] ?? object(body)["error"];
      const parsed = typeof rejection === "object" && rejection !== null ? object(rejection) : {};
      const message = typeof parsed["message"] === "string" ? parsed["message"] : `Product API request failed (${result.statusCode}).`;
      const code = typeof parsed["code"] === "string" ? parsed["code"] : "product_api_failed";
      const detail = typeof parsed["detail"] === "object" && parsed["detail"] !== null && !Array.isArray(parsed["detail"])
        ? parsed["detail"] as Record<string, unknown>
        : undefined;
      throw new ProductApiError(message, result.statusCode, code, detail);
    }
    const parsedBody = object(body);
    if (isConditionalGet) {
      const etag = response.headers?.get("etag");
      if (etag) etagCache.set(url, { etag, body: parsedBody });
    } else if (init?.method !== undefined && init.method.toUpperCase() !== "GET") {
      etagCache.clear();
    }
    return parsedBody;
  };
  const nativeDraftResult = (body: Record<string, unknown>, generationId: string): PrototypeGenerationResult => {
    const generation = object(body["generation"]), progress = parseGenerationProgress(generation["progress"]);
    if (generation["generationId"] !== generationId || generation["status"] !== "completed") throw new Error("Product API returned another generation's draft.");
    if (generation["completion"] === "manual") {
      if (!progress.warnings?.some(warning => warning.code === "generation_native_manual_takeover")) throw new Error("Manual draft response is missing its review warning.");
    } else assertCompletedProgress(progress);
    const drafts = body["drafts"];
    if (!Array.isArray(drafts) || drafts.length !== 1) throw new Error("Product API returned no unique saved draft.");
    const saved = draft(drafts[0]), prototype = prototypeFromRevision(saved.revision, saved.placement, saved.generationId);
    if (saved.generationId !== generationId || (prototype.kind !== "poster" && prototype.kind !== "scene")) throw new Error("Product API returned a different native draft.");
    return { prototype: { ...prototype, ...generationProgressFields(progress) }, boardId: string(body["boardId"]),
      boardRevision: safeInteger(body["boardRevision"]), contextRevisionId: string(body["contextRevisionId"]) };
  };
  const create = async (
    intent: string,
    kind: ReturnType<typeof generationKind>,
    scope: string,
    anchor: { x: number; y: number },
    idempotencyKey: string,
    contextRevisionId?: string,
    artifactReferences: GenerationRequest["artifactReferences"] = [],
    modelId?: string,
    variantBaseRevisionId?: string,
    onProgress?: (progress: GenerationProgressUpdate) => void,
    onInteraction?: (interaction: GenerationInteraction) => void,
  referenceScenario?: EntryRequest["referenceScenario"],
    imageReferences?: EntryRequest["imageReferences"],
    purpose?: EntryRequest["purpose"],
  ) => {
    onProgress?.("structuring");
    let progress: PrototypeGenerationProgress | undefined;
    const body = await request("/generations", { method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" }, body: JSON.stringify({
      idempotencyKey,
      intent,
      kind,
      scope,
      anchor,
      ...(contextRevisionId === undefined ? {} : { contextRevisionId }),
      artifactReferences,
      ...(imageReferences?.length ? { imageReferences } : {}),
      ...(purpose === undefined ? {} : { purpose }),
      ...(modelId === undefined ? {} : { modelId }),
      ...(variantBaseRevisionId === undefined ? {} : { variantBaseRevisionId }),
      ...(referenceScenario === undefined ? {} : { referenceScenario }),
    }) }, (update) => { progress = update; onProgress?.(update); }, onInteraction);
    const terminalProgress = typeof body["generation"] === "object" && body["generation"] !== null ? object(body["generation"])["progress"] : undefined;
    if (terminalProgress !== undefined) { progress = parseGenerationProgress(terminalProgress); onProgress?.(progress); }
    assertCompletedProgress(progress);
    const drafts = body["drafts"];
    if (!Array.isArray(drafts) || drafts[0] === undefined) throw new Error("Product API returned no generated Draft.");
    onProgress?.("validating");
    const generated = draft(drafts[0]);
    const prototype = prototypeFromRevision(generated.revision, generated.placement, generated.generationId);
    if (isNativeGenerationKind(kind) && prototype.kind !== kind) throw new Error("Generated artifact does not match the requested native type.");
    onProgress?.("rendering");
    return {
      prototype: { ...prototype, ...(progress === undefined ? {} : generationProgressFields(progress)) },
      boardId: string(body["boardId"]),
      boardRevision: safeInteger(body["boardRevision"]),
      contextRevisionId: string(body["contextRevisionId"]),
    };
  };
  const load = async (): Promise<WorkspaceSnapshot> => {
    const snapshot = workspaceSnapshotFromBody(await request("/workspace"), projectId);
    if (options.boardId !== undefined && snapshot.boardId !== options.boardId) throw new Error("Loaded workspace belongs to another canvas.");
    return rememberWorkspace(snapshot);
  };
  return {
    loadWorkspace: load,
    async loadArtifactHistory(artifactId) {
      return artifactHistory(await request(`/artifacts/${encodeURIComponent(artifactId)}/revisions`), projectId);
    },
    async restoreArtifactRevision(artifactId, sourceRevisionId, expectedCurrentRevisionId, current, placementId) {
      const candidates = current.prototypes.filter((prototype) => prototype.artifactId === artifactId);
      const selected = placementId === undefined ? candidates.length === 1 ? candidates[0] : undefined : candidates.find((prototype) => prototype.id === placementId);
      if (selected === undefined) throw new Error("Choose one Canvas placement to restore.");
      if (selected.boardElementId !== undefined && selected.elementRevision !== undefined && options.boardId !== undefined) {
        if (selected.artifactRevisionId === undefined) throw new Error("Placement revision identity is missing.");
        const mutationId = nextClientId("placement-restore");
        const body = await request("/placement-mutations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
          operation: "restore", mutationId, clientTimestamp: now(), sourceRevisionId, expectedHeadRevisionId: expectedCurrentRevisionId,
          target: { placementId: selected.id, artifactId, revisionId: selected.artifactRevisionId, elementRevision: selected.elementRevision },
        }) });
        const restored = revision(body["revision"]);
        const element = object(body["placement"]);
        if (body["mutationId"] !== mutationId || body["operation"] !== "restore" || element["id"] !== selected.id
          || element["artifactId"] !== artifactId || element["artifactRevisionId"] !== restored.revisionId
          || restored.document.prototypeId !== artifactId || restored.restoredFromRevisionId !== sourceRevisionId
          || element["elementRevision"] === undefined) throw new Error("Product API returned a different placement Restore target.");
        const updated = prototypeFromRevision(restored, placement({ ...element, elementId: element["id"], artifactHeadRevisionId: restored.revisionId }), selected.generationId);
        const workspace = rememberWorkspace({ ...current, boardRevision: safeInteger(body["boardRevision"]), prototypes: current.prototypes.map((prototype) => prototype.id === selected.id ? updated : prototype.artifactId === artifactId ? { ...prototype, artifactHeadRevisionId: restored.revisionId } : prototype) });
        const history = artifactHistory(await request(`/artifacts/${encodeURIComponent(artifactId)}/revisions`), projectId);
        return { restoredRevisionId: restored.revisionId, history, workspace };
      }
      if (candidates.length !== 1) throw new Error("This server cannot restore an individual Canvas placement.");
      assertLegacyWrite(selected);
      const body = await request(
        `/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(sourceRevisionId)}/restore`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedCurrentRevisionId }),
        },
      );
      const restored = revision(body["revision"]);
      if (restored.restoredFromRevisionId !== sourceRevisionId) {
        throw new Error("Product API returned mismatched artifact Restore provenance.");
      }
      const history = artifactHistory({
        schemaVersion: body["schemaVersion"],
        artifact: body["artifact"],
        revisions: body["revisions"],
      }, projectId);
      if (history.artifactId !== artifactId || history.currentRevisionId !== restored.revisionId) {
        throw new Error("Product API returned an inconsistent restored artifact head.");
      }
      const workspace = rememberWorkspace(workspaceSnapshotFromBody(body, projectId, current));
      const placements = workspace.prototypes.filter((prototype) => prototype.artifactId === artifactId);
      if (placements.length === 0 || placements.some((prototype) => prototype.artifactRevisionId !== restored.revisionId)) {
        throw new Error("Product API did not repin every restored Canvas placement.");
      }
      return { restoredRevisionId: restored.revisionId, history, workspace };
    },
    async respondToGenerationInteraction(id, response) {
      const result = await fetcher(`/api/account/generation-interactions/${encodeURIComponent(id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(response) });
      if (result.status !== 204) throw new Error(result.status === 404 ? "This generation request is no longer active." : "The response could not be sent. Try again.");
    },
    async loadProjectContext() {
      return validateProjectContextRevision((await request("/context"))["context"]);
    },
    async saveProjectContext(context) {
      return validateProjectContextRevision((await request("/context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(context),
      }))["context"]);
    },
    async createWorkspace(entry) {
      const created = await create(entry.intent, entry.artifactKind ?? generationKind(entry.intent, entry.preset, entry.customOutput, entry.diagramType), "project", entry.anchor, entry.placeholderId, undefined, [], undefined, undefined, entry.onProgress, entry.onInteraction, entry.referenceScenario, entry.imageReferences, entry.purpose);
      return { projectId, boardId: created.boardId, boardRevision: created.boardRevision, contextRevisionId: created.contextRevisionId, projectName: entry.intent.trim().slice(0, 42) || "Untitled project", intent: entry.intent, prototypes: [created.prototype], conversations: [
        { id: `${created.prototype.generationId ?? entry.placeholderId}:prompt`, role: "user", text: entry.intent, createdAt: now() },
        { id: `${created.prototype.generationId ?? entry.placeholderId}:result`, role: "assistant", text: isNativeGenerationKind(created.prototype.kind) ? `Created an editable ${created.prototype.kind === "scene" ? "3D Scene" : "Poster"}.` : `Created a durable ${created.prototype.kind} Draft.`, createdAt: now() },
      ] };
    },
    async generate(generation) {
      const modifiesExisting = generation.scope === "prototype" || generation.scope === "page" || generation.scope === "selection";
      const kind = modifiesExisting && generation.currentPrototype?.kind === "mobile" ? "mobile" : modifiesExisting && generation.currentPrototype?.kind === "web" ? "web" : modifiesExisting && generation.currentPrototype?.kind === "diagram" ? generation.currentPrototype.diagramType : generation.artifactKind ?? generationKind(generation.prompt);
      const scope = generation.scope === "canvas" || generation.scope === "generate-here" ? "project" : generation.scope;
      return create(
        generation.prompt,
        kind,
        scope,
        generation.anchor,
        generation.placeholderId,
        generation.contextRevisionId,
        generation.artifactReferences,
        generation.modelId,
        generation.variantBaseRevisionId,
        generation.onProgress,
        generation.onInteraction,
        undefined,
        generation.imageReferences,
        generation.purpose,
      );
    },
    async resumeGeneration(resume) {
      let progress: PrototypeGenerationProgress | undefined;
      const body = await request(`/generations/${encodeURIComponent(resume.generationId)}/resume`, {
        method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" }, body: "{}",
      }, (update) => { progress = update; resume.onProgress?.(update); }, resume.onInteraction);
      if (typeof body["generation"] === "object" && body["generation"] !== null && object(body["generation"])["completion"] === "manual") return nativeDraftResult(body, resume.generationId);
      const terminalProgress = typeof body["generation"] === "object" && body["generation"] !== null ? object(body["generation"])["progress"] : undefined;
      if (terminalProgress !== undefined) { progress = parseGenerationProgress(terminalProgress); resume.onProgress?.(progress); }
      assertCompletedProgress(progress);
      const drafts = body["drafts"];
      if (!Array.isArray(drafts) || drafts[0] === undefined) throw new Error("Product API returned no resumed Draft.");
      const generated = draft(drafts[0]);
      if (generated.generationId !== resume.generationId) throw new Error("Product API returned another generation's Draft.");
      const prototype = prototypeFromRevision(generated.revision, generated.placement, generated.generationId);
      return {
        prototype: { ...prototype, ...(progress === undefined ? {} : generationProgressFields(progress)) },
        boardId: string(body["boardId"]),
        boardRevision: safeInteger(body["boardRevision"]),
        contextRevisionId: string(body["contextRevisionId"]),
      };
    },
    async takeOverGeneration(generationId) {
      const body = await request(`/generations/${encodeURIComponent(generationId)}/takeover`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      return nativeDraftResult(body, generationId);
    },
    async saveDraft(prototype) {
      if (prototype.artifactRevisionId === undefined) throw new Error("Draft revision identity is missing.");
      if (prototype.artifactHeadRevisionId !== undefined && prototype.artifactHeadRevisionId !== prototype.artifactRevisionId) throw new Error("This placement is pinned to history. Fork it before saving edits.");
      if (prototype.boardElementId !== undefined && prototype.elementRevision !== undefined && options.boardId !== undefined) {
        const mutationId = nextClientId("placement-save");
        const body = await request("/placement-mutations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
          operation: "save", mutationId, clientTimestamp: now(),
          target: { placementId: prototype.id, artifactId: prototype.artifactId, revisionId: prototype.artifactRevisionId, elementRevision: prototype.elementRevision },
          expectedHeadRevisionId: prototype.artifactRevisionId,
          document: artifactDocument(prototype, now()),
        }) });
        const saved = revision(body["revision"]);
        const element = object(body["placement"]);
        if (body["mutationId"] !== mutationId || body["operation"] !== "save" || element["id"] !== prototype.id
          || element["artifactId"] !== prototype.artifactId || element["artifactRevisionId"] !== saved.revisionId
          || saved.document.prototypeId !== prototype.artifactId || element["elementRevision"] === undefined) throw new Error("Product API returned a different placement save target.");
        const placed = placement({ ...element, elementId: element["id"], artifactHeadRevisionId: saved.revisionId });
        const updated = prototypeFromRevision(saved, placed, prototype.generationId);
        knownPlacements = knownPlacements.map((candidate) => candidate.id === updated.id ? updated : candidate);
        return { prototype: updated, boardId: options.boardId, boardRevision: safeInteger(body["boardRevision"]) };
      }
      assertLegacyWrite(prototype);
      const savedPlacement = draftPlacement(prototype);
      const body = await request(`/drafts/${encodeURIComponent(prototype.artifactRevisionId)}/save`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: artifactDocument(prototype, now()), placement: savedPlacement, ...((prototype.kind === "web" || prototype.kind === "mobile") && prototype.html === undefined ? { uiExperienceVersion: 1 } : {}) }) });
      const saved = revision(body["draft"]);
      if (saved.document.prototypeId !== prototype.artifactId) throw new Error("Product API returned a different artifact save target.");
      return {
        prototype: {
          ...prototypeFromRevision(saved, { elementId: prototype.boardElementId ?? prototype.id, elementRevision: prototype.elementRevision, transform: savedPlacement, ...savedPlacement }, prototype.generationId),
          boardElementId: prototype.boardElementId,
          ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
          ...(prototype.bookmarked === undefined ? {} : { bookmarked: prototype.bookmarked }),
        },
        boardId: string(body["boardId"]),
        boardRevision: safeInteger(body["boardRevision"]),
        contextRevisionId: string(body["contextRevisionId"]),
      };
    },
    async keep(prototype) {
      if (prototype.artifactRevisionId === undefined) throw new Error("Draft revision identity is missing.");
      assertLegacyWrite(prototype);
      const placement = draftPlacement(prototype);
      const body = await request(`/drafts/${encodeURIComponent(prototype.artifactRevisionId)}/keep`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: artifactDocument(prototype, now()), placement, ...((prototype.kind === "web" || prototype.kind === "mobile") && prototype.html === undefined ? { uiExperienceVersion: 1 } : {}) }) });
      const kept = revision(body["draft"]);
      if (kept.document.prototypeId !== prototype.artifactId) throw new Error("Product API returned a different artifact Keep target.");
      return {
        ...prototypeFromRevision(kept, { elementId: prototype.boardElementId ?? prototype.id, elementRevision: prototype.elementRevision, transform: placement, ...placement }, prototype.generationId),
        boardElementId: prototype.boardElementId,
        ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }),
        ...(prototype.bookmarked === undefined ? {} : { bookmarked: prototype.bookmarked }),
      };
    },
    async discard(prototype) {
      if (prototype.artifactRevisionId === undefined) throw new Error("Draft revision identity is missing.");
      assertLegacyWrite(prototype);
      await request(`/drafts/${encodeURIComponent(prototype.artifactRevisionId)}/discard`, { method: "POST" });
    },
    async organize(organization, current) {
      return rememberWorkspace(workspaceSnapshotFromBody(await request("/canvas-organization", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(organization),
      }), projectId, current));
    },
  };
}

export function activePage(prototype: UiPrototype) {
  return prototype.pages.find((page) => page.id === prototype.activePageId) ?? prototype.pages[0];
}
