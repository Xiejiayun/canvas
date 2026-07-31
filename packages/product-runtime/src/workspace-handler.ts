import { createHash } from "node:crypto";

import type {
  BoardCommand,
  BoardElement,
  BoardOperation,
  CreateElementOperation,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import type { ApplyCommandContext, ApplyCommandResult } from "@societas/board-service";
import type { BoardSnapshotRecord } from "@societas/persistence-ports";
import {
  DIAGRAM_TYPES,
  validatePrototypeArtifactDocument,
  type DemoGenerationKind,
  type PrototypeArtifactDocument,
  type PrototypeArtifactRecord,
  type PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";
import {
  buildPromptContextProjection,
  validateArtifactReferencePins,
  type ArtifactReferencePin,
  type ArtifactReferenceSource,
  type ProjectContextRevision,
} from "@societas/project-context";

import { diagramToPng, diagramToSvg } from "./diagram-export.js";
import {
  deterministicPrototypeGenerationProvider,
  type PrototypeGenerationProvider,
} from "./prototype-generation-provider.js";

export interface WorkspaceReadPort {
  getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined>;
}

export interface WorkspaceProductPort extends WorkspaceReadPort {
  getProjectContextRevision(projectId: ID, revisionId: ID): Promise<ProjectContextRevision | undefined>;
  getArtifact(artifactId: ID): Promise<PrototypeArtifactRecord | undefined>;
  getRevision(revisionId: ID): Promise<PrototypeArtifactRevisionRecord | undefined>;
  listArtifactRevisions(artifactId: ID): Promise<PrototypeArtifactRevisionRecord[]>;
  commitDraftSave(input: {
    revision?: {
      artifact: PrototypeArtifactRecord;
      revision: PrototypeArtifactRevisionRecord;
      expectedBaseRevisionId?: ID;
    };
    board?: { command: BoardCommand; context: ApplyCommandContext };
  }): Promise<ApplyCommandResult | undefined>;
  markRevisionKept(artifactId: ID, revisionId: ID): Promise<PrototypeArtifactRevisionRecord>;
  discardDraft(artifactId: ID, revisionId: ID, deletedAt: ISODateTime): Promise<PrototypeArtifactRecord>;
  applyCommand(command: BoardCommand, context: ApplyCommandContext): Promise<ApplyCommandResult>;
}

export interface WorkspaceReadConfig {
  projectId: ID;
  boardId: ID;
  tenantId?: ID;
  actorId?: ID;
  enabledModelIds?: ID[];
}

export interface WorkspaceIdentitySource {
  now(): ISODateTime;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

interface GenerationInput {
  idempotencyKey: string;
  intent: string;
  kind: Exclude<DemoGenerationKind, "blank">;
  scope: "project" | "prototype" | "page" | "selection";
  anchor: { x: number; y: number };
  contextRevisionId?: string;
  artifactReferences: ArtifactReferencePin[];
  modelId?: string;
  variantBaseRevisionId?: string;
}

interface DraftPlacementInput {
  x: number;
  y: number;
  width?: number;
  height?: number;
  locked: boolean;
}

type KeepDocumentResult =
  | { valid: true; document?: PrototypeArtifactDocument; placement?: DraftPlacementInput }
  | { valid: false };

const DEFAULT_IDENTITY: WorkspaceIdentitySource = {
  now: () => new Date().toISOString() as ISODateTime,
};

const GENERATION_KINDS = new Set<GenerationInput["kind"]>([
  "mobile",
  "web",
  "diagram",
  ...DIAGRAM_TYPES,
]);
const GENERATION_SCOPES = new Set<GenerationInput["scope"]>([
  "project",
  "prototype",
  "page",
  "selection",
]);

function rejection(statusCode: number, code: string, message: string, detail?: unknown): HandlerResponse {
  return {
    statusCode,
    body: {
      rejection: detail === undefined ? { code, message } : { code, message, detail },
    },
  };
}

function requestEnvelope(raw: unknown): RequestEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record["method"] !== "string" || typeof record["path"] !== "string") return undefined;
  return {
    method: record["method"],
    path: record["path"],
    ...(Object.hasOwn(record, "body") ? { body: record["body"] } : {}),
  };
}

function decodePathSegment(encoded: string | undefined): string | undefined {
  if (encoded === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(encoded);
    return decoded.length === 0 ? undefined : decoded;
  } catch {
    return undefined;
  }
}

function productPort(port: WorkspaceReadPort): WorkspaceProductPort | undefined {
  const candidate = port as Partial<WorkspaceProductPort>;
  return typeof candidate.getArtifact === "function"
    && typeof candidate.getProjectContextRevision === "function"
    && typeof candidate.getRevision === "function"
    && typeof candidate.listArtifactRevisions === "function"
    && typeof candidate.commitDraftSave === "function"
    && typeof candidate.markRevisionKept === "function"
    && typeof candidate.discardDraft === "function"
    && typeof candidate.applyCommand === "function"
    ? candidate as WorkspaceProductPort
    : undefined;
}

function prototypePlacement(element: BoardElement): Record<string, unknown> | undefined {
  if (element.type !== "ui" && element.type !== "diagram") return undefined;
  return {
    elementId: element.id,
    kind: element.type,
    artifactId: element.artifactId,
    artifactRevisionId: element.artifactRevisionId,
    width: element.width,
    height: element.height,
    transform: element.transform,
    opacity: element.opacity,
    visible: element.visible,
    locked: element.locked,
  };
}

function closedObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => allowedKeys.includes(key)) ? record : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function generationInput(body: unknown): GenerationInput | undefined {
  const record = closedObject(body, ["idempotencyKey", "intent", "kind", "scope", "anchor", "contextRevisionId", "artifactReferences", "modelId", "variantBaseRevisionId"]);
  if (record === undefined) return undefined;
  const idempotencyKey = nonEmptyString(record["idempotencyKey"]);
  const intent = nonEmptyString(record["intent"]);
  const kind = record["kind"];
  const scope = record["scope"] ?? "project";
  const anchor = closedObject(record["anchor"], ["x", "y"]);
  const x = finiteNumber(anchor?.["x"]);
  const y = finiteNumber(anchor?.["y"]);
  const contextRevisionId = record["contextRevisionId"] === undefined
    ? undefined
    : nonEmptyString(record["contextRevisionId"]);
  const modelId = record["modelId"] === undefined ? undefined : nonEmptyString(record["modelId"]);
  const variantBaseRevisionId = record["variantBaseRevisionId"] === undefined
    ? undefined
    : nonEmptyString(record["variantBaseRevisionId"]);
  let artifactReferences: ArtifactReferencePin[];
  try {
    artifactReferences = validateArtifactReferencePins(record["artifactReferences"]);
  } catch {
    return undefined;
  }
  if (
    idempotencyKey === undefined
    || intent === undefined
    || intent.length > 4_000
    || !GENERATION_KINDS.has(kind as GenerationInput["kind"])
    || !GENERATION_SCOPES.has(scope as GenerationInput["scope"])
    || x === undefined
    || y === undefined
    || (record["contextRevisionId"] !== undefined && contextRevisionId === undefined)
    || (record["modelId"] !== undefined && modelId === undefined)
    || (record["variantBaseRevisionId"] !== undefined && variantBaseRevisionId === undefined)
    || (variantBaseRevisionId !== undefined && modelId === undefined)
  ) return undefined;
  return {
    idempotencyKey,
    intent,
    kind: kind as GenerationInput["kind"],
    scope: scope as GenerationInput["scope"],
    anchor: { x, y },
    ...(contextRevisionId === undefined ? {} : { contextRevisionId }),
    ...(modelId === undefined ? {} : { modelId }),
    ...(variantBaseRevisionId === undefined ? {} : { variantBaseRevisionId }),
    artifactReferences,
  };
}

function keepDocument(body: unknown): KeepDocumentResult {
  if (body === undefined) return { valid: true };
  const record = closedObject(body, ["document", "placement"]);
  if (record === undefined) return { valid: false };
  let document: PrototypeArtifactDocument | undefined;
  try {
    if (record["document"] !== undefined) {
      document = record["document"] as PrototypeArtifactDocument;
      validatePrototypeArtifactDocument(document);
    }
  } catch {
    return { valid: false };
  }
  const rawPlacement = record["placement"];
  if (rawPlacement === undefined) return { valid: true, ...(document === undefined ? {} : { document }) };
  const placement = closedObject(rawPlacement, ["x", "y", "width", "height", "locked"]);
  const x = finiteNumber(placement?.["x"]);
  const y = finiteNumber(placement?.["y"]);
  const hasWidth = placement !== undefined && Object.hasOwn(placement, "width");
  const hasHeight = placement !== undefined && Object.hasOwn(placement, "height");
  const width = hasWidth ? finiteNumber(placement["width"]) : undefined;
  const height = hasHeight ? finiteNumber(placement["height"]) : undefined;
  const locked = placement?.["locked"];
  if (
    placement === undefined
    || x === undefined
    || y === undefined
    || typeof locked !== "boolean"
    || (hasWidth && width === undefined)
    || (hasHeight && height === undefined)
    || (width !== undefined && width < 0)
    || (height !== undefined && height < 0)
  ) {
    return { valid: false };
  }
  return {
    valid: true,
    ...(document === undefined ? {} : { document }),
    placement: { x, y, locked, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) },
  };
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function contentHash(value: unknown): string {
  const canonical = (input: unknown): string => {
    if (input === null || typeof input !== "object") return JSON.stringify(input);
    if (Array.isArray(input)) return `[${input.map(canonical).join(",")}]`;
    const record = input as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  };
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function documentMatchesRevision(
  document: PrototypeArtifactDocument,
  revision: PrototypeArtifactRevisionRecord,
): boolean {
  return contentHash({
    ...document,
    createdAt: revision.document.createdAt,
    updatedAt: revision.document.updatedAt,
  }) === revision.contentHash;
}

function generatedIds(projectId: ID, idempotencyKey: string) {
  const key = digest(`${projectId}\0${idempotencyKey}`);
  const artifactId = `artifact:${key}`;
  return {
    key,
    generationId: `generation:${key}`,
    prototypeId: artifactId,
    artifactId,
    revisionId: `revision:${key}:1`,
    elementId: `prototype-element:${key}`,
  };
}

function revisionIdForGeneration(generationId: string): string | undefined {
  const match = /^generation:([a-f0-9]{24})$/.exec(generationId);
  return match?.[1] === undefined ? undefined : `revision:${match[1]}:1`;
}

function artifactSize(document: PrototypeArtifactDocument): { width: number; height: number } {
  if (document.kind === "ui") return document.defaultViewport;
  if (document.kind === "diagram") return Object.values(document.nodes).reduce(
    (size, node) => ({ width: Math.max(size.width, node.x + node.width + 40), height: Math.max(size.height, node.y + node.height + 40) }),
    { width: 960, height: 620 },
  );
  return { width: 720, height: 480 };
}

function artifactElement(
  document: PrototypeArtifactDocument,
  ids: ReturnType<typeof generatedIds>,
  anchor: GenerationInput["anchor"],
): CreateElementOperation["element"] {
  if (document.kind === "blank") throw new TypeError("Blank artifacts cannot be placed by the Demo generator.");
  const size = artifactSize(document);
  return {
    id: ids.elementId,
    type: document.kind,
    schemaVersion: 1,
    transform: { x: anchor.x, y: anchor.y, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    artifactId: ids.artifactId,
    artifactRevisionId: ids.revisionId,
    width: size.width,
    height: size.height,
  };
}

async function placementWithRevision(
  port: WorkspaceReadPort,
  element: BoardElement,
): Promise<Record<string, unknown> | undefined> {
  if (element.type !== "ui" && element.type !== "diagram") return undefined;
  const placement = prototypePlacement(element);
  if (placement === undefined) return undefined;
  const products = productPort(port);
  if (products === undefined) return placement;
  const revision = await products.getRevision(element.artifactRevisionId);
  return revision === undefined ? placement : { ...placement, revision };
}

function draftBody(
  generationId: string,
  artifact: PrototypeArtifactRecord,
  revision: PrototypeArtifactRevisionRecord,
  placement?: Record<string, unknown>,
) {
  return {
    draftId: revision.revisionId,
    generationId,
    artifact,
    revision,
    ...(placement === undefined ? {} : { placement }),
  };
}

type DraftWriteResult =
  | { status: "saved"; artifact: PrototypeArtifactRecord; revision: PrototypeArtifactRevisionRecord }
  | { status: "rejected"; response: HandlerResponse };

async function writeEditedDraft(
  products: WorkspaceProductPort,
  config: WorkspaceReadConfig,
  identity: WorkspaceIdentitySource,
  projectId: ID,
  artifact: PrototypeArtifactRecord,
  revision: PrototypeArtifactRevisionRecord,
  document: PrototypeArtifactDocument | undefined,
  placement: DraftPlacementInput | undefined,
): Promise<DraftWriteResult> {
  const documentChanged = document !== undefined && !documentMatchesRevision(document, revision);
  if (!documentChanged && placement === undefined) {
    return { status: "saved", artifact, revision };
  }

  const artifactId = artifact.artifactId;
  const createdAt = identity.now();
  const nextDocument = documentChanged
    ? { ...document!, createdAt: revision.document.createdAt, updatedAt: createdAt }
    : revision.document;
  const nextHash = documentChanged ? contentHash(nextDocument) : revision.contentHash;
  const revisionKey = digest(`${revision.revisionId}\0${nextHash}`);
  const nextRevisionId = documentChanged
    ? `revision:${revisionKey}:${revision.revisionNumber + 1}`
    : revision.revisionId;
  const nextRevision: PrototypeArtifactRevisionRecord = documentChanged
    ? {
        revisionId: nextRevisionId,
        artifactId,
        projectId,
        revisionNumber: revision.revisionNumber + 1,
        parentRevisionId: revision.revisionId,
        ...(revision.variant === undefined ? {} : { variant: structuredClone(revision.variant) }),
        status: "draft",
        document: nextDocument,
        contentHash: nextHash,
        createdBy: config.actorId ?? "human-demo",
        createdAt,
      }
    : revision;
  const nextArtifact: PrototypeArtifactRecord = documentChanged
    ? { ...artifact, currentRevisionId: nextRevisionId }
    : artifact;

  const snapshot = await products.getLatestBoardSnapshot(config.boardId);
  if (snapshot === undefined) {
    return { status: "rejected", response: rejection(404, "workspace_not_found", "Project workspace was not found.") };
  }
  const placedElements = Object.values(snapshot.document.elements)
    .filter((element): element is Extract<BoardElement, { type: "ui" | "diagram" }> =>
      (element.type === "ui" || element.type === "diagram") && element.artifactId === artifactId);
  if (placement !== undefined && placedElements.length === 0) {
    return { status: "rejected", response: rejection(409, "draft_placement_not_found", "Draft is not placed on this Canvas.") };
  }
  const placementHash = placement === undefined ? "unchanged" : contentHash(placement);
  const key = digest(`${revision.revisionId}\0${nextRevisionId}\0${placementHash}`);
  const operations: BoardOperation[] = [];
  placedElements.forEach((element, index) => {
    const operationPrefix = `operation:${key}:${index + 1}`;
    if (documentChanged && element.artifactRevisionId !== nextRevisionId) {
      operations.push({
        operationId: `${operationPrefix}:pin`,
        schemaVersion: 1,
        type: "replaceArtifactRevision",
        elementId: element.id,
        artifactId,
        artifactRevisionId: nextRevisionId,
      });
    }
    if (placement !== undefined && (element.transform.x !== placement.x || element.transform.y !== placement.y)) {
      operations.push({
        operationId: `${operationPrefix}:place`,
        schemaVersion: 1,
        type: "transformElements",
        transforms: [{
          elementId: element.id,
          transform: { ...element.transform, x: placement.x, y: placement.y },
        }],
      });
    }
    if (placement !== undefined) {
      const fields: Record<string, unknown> = {};
      if (element.locked !== placement.locked) fields["locked"] = placement.locked;
      if (placement.width !== undefined && element.width !== placement.width) fields["width"] = placement.width;
      if (placement.height !== undefined && element.height !== placement.height) fields["height"] = placement.height;
      if (Object.keys(fields).length > 0) {
        operations.push({
          operationId: `${operationPrefix}:fields`,
          schemaVersion: 1,
          type: "updateElementFields",
          elementId: element.id,
          fields,
        });
      }
    }
  });
  if (!documentChanged && operations.length === 0) {
    return { status: "saved", artifact, revision };
  }
  const result = await products.commitDraftSave({
    ...(documentChanged ? {
      revision: {
        artifact: nextArtifact,
        revision: nextRevision,
        expectedBaseRevisionId: revision.revisionId,
      },
    } : {}),
    ...(operations.length === 0 ? {} : {
      board: {
        command: {
          commandId: `command:${key}:save`,
          boardId: config.boardId,
          idempotencyKey: `draft:${key}:save:${snapshot.boardSequence}`,
          baseBoardRevision: snapshot.boardSequence,
          preconditions: [{ entityType: "board", entityId: config.boardId, expectedRevision: snapshot.boardSequence }],
          operations,
          clientTimestamp: createdAt,
        },
        context: {
          tenantId: config.tenantId ?? "tenant-demo",
          actor: { actorId: config.actorId ?? "human-demo", actorType: "human" },
          transactionId: `transaction:${key}:save:${snapshot.boardSequence}`,
          acceptedAt: createdAt,
          snapshotId: `snapshot:${key}:save:${snapshot.boardSequence + 1}`,
          outboxEventId: `outbox:${key}:save:${snapshot.boardSequence + 1}`,
          correlationId: revision.revisionId,
          source: "human",
        },
      },
    }),
  });
  if (result?.status === "conflict") {
    return {
      status: "rejected",
      response: rejection(409, "draft_save_conflict", "Edited Draft could not be pinned on the Canvas.", result.rejection),
    };
  }
  return { status: "saved", artifact: nextArtifact, revision: nextRevision };
}

export function createWorkspaceReadHandler(
  port: WorkspaceReadPort | WorkspaceProductPort,
  config: WorkspaceReadConfig,
  identity: WorkspaceIdentitySource = DEFAULT_IDENTITY,
  generationProvider: PrototypeGenerationProvider = deterministicPrototypeGenerationProvider,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    const request = requestEnvelope(raw);
    if (request === undefined) {
      return rejection(400, "invalid_workspace_request", "Workspace request is malformed.");
    }

    const path = request.path.split("?", 1)[0] ?? "";
    const route = /^\/api\/projects\/([^/]+)(\/.*)$/.exec(path);
    const projectId = decodePathSegment(route?.[1]);
    if (route === null || projectId === undefined) {
      return rejection(400, "invalid_project_id", "Project id is missing or invalid.");
    }
    if (projectId !== config.projectId) {
      return rejection(404, "project_not_found", "Project was not found.");
    }
    const suffix = route[2];
    if (suffix === undefined) {
      return rejection(400, "invalid_workspace_request", "Workspace request path is malformed.");
    }

    if (request.method === "GET" && suffix === "/workspace") {
      const snapshot = await port.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) {
        return rejection(404, "workspace_not_found", "Project workspace was not found.");
      }
      const prototypes = (await Promise.all(
        Object.values(snapshot.document.elements).map((element) => placementWithRevision(port, element)),
      )).filter((placement) => placement !== undefined);
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          projectId,
          boardId: config.boardId,
          board: snapshot.document,
          prototypes,
          generations: [],
          conversation: [],
        },
      };
    }

    const products = productPort(port);
    if (products === undefined) {
      return rejection(501, "workspace_route_not_available", "This product workspace route is not available yet.");
    }

    if (request.method === "POST" && suffix === "/generations") {
      const input = generationInput(request.body);
      if (input === undefined) {
        return rejection(400, "invalid_generation", "Generation input must include intent, kind, anchor, and idempotencyKey.");
      }
      if (input.modelId !== undefined && !config.enabledModelIds?.includes(input.modelId)) {
        return rejection(422, "generation_model_not_allowed", "The selected model is not enabled for this Project.");
      }
      let snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) {
        return rejection(404, "workspace_not_found", "Project workspace was not found.");
      }
      const ids = generatedIds(projectId, input.idempotencyKey);
      let revision = await products.getRevision(ids.revisionId);
      let artifact = await products.getArtifact(ids.artifactId);
      let revisionWrite: {
        artifact: PrototypeArtifactRecord;
        revision: PrototypeArtifactRevisionRecord;
      } | undefined;
      let providerId = generationProvider.id;
      if (
        revision !== undefined
        && (
          (input.variantBaseRevisionId === undefined && revision.variant !== undefined)
          || (input.variantBaseRevisionId !== undefined && (
            revision.variant === undefined
            || revision.variant.baseArtifactRevisionId !== input.variantBaseRevisionId
            || revision.variant.modelRoute.modelId !== input.modelId
          ))
        )
      ) {
        return rejection(409, "generation_variant_identity_conflict", "Generation key was reused with different variant lineage.");
      }
      if (revision === undefined || artifact === undefined) {
        const contextRevisionId = input.contextRevisionId ?? snapshot.document.contextRevisionId;
        if (contextRevisionId !== snapshot.document.contextRevisionId) {
          return rejection(409, "generation_context_changed", "Project memory changed before Generation started.");
        }
        const projectContext = await products.getProjectContextRevision(projectId, contextRevisionId);
        if (projectContext === undefined) {
          return rejection(409, "generation_context_missing", "The pinned Project memory revision could not be resolved.");
        }
        const referenceSources: ArtifactReferenceSource[] = [];
        for (const pin of input.artifactReferences) {
          const element = snapshot.document.elements[pin.boardElementId];
          if (
            element === undefined
            || (element.type !== "ui" && element.type !== "diagram")
            || element.artifactRevisionId !== pin.artifactRevisionId
          ) {
            return rejection(409, "generation_reference_changed", `Artifact reference ${pin.label} no longer matches the Canvas.`);
          }
          const pinnedRevision = await products.getRevision(pin.artifactRevisionId);
          if (
            pinnedRevision === undefined
            || pinnedRevision.projectId !== projectId
            || pinnedRevision.artifactId !== element.artifactId
          ) {
            return rejection(409, "generation_reference_missing", `Artifact reference ${pin.label} could not be resolved.`);
          }
          referenceSources.push({ ...pin, document: pinnedRevision.document });
        }
        const promptContext = buildPromptContextProjection(projectContext, referenceSources);
        const variantBase = input.variantBaseRevisionId === undefined
          ? undefined
          : await products.getRevision(input.variantBaseRevisionId);
        if (
          input.variantBaseRevisionId !== undefined
          && (variantBase === undefined || variantBase.projectId !== projectId)
        ) {
          return rejection(409, "generation_variant_base_missing", "The immutable variant base revision could not be resolved.");
        }
        const createdAt = identity.now();
        let document: PrototypeArtifactDocument;
        try {
          const generated = await generationProvider.generate({
            kind: input.kind,
            prototypeId: ids.prototypeId,
            intent: input.intent,
            promptContext,
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
            now: createdAt,
          });
          document = generated.document;
          providerId = generated.providerId;
          validatePrototypeArtifactDocument(document);
        } catch {
          return rejection(502, "generation_provider_failed", "The configured generation provider could not produce a valid draft.");
        }
        if (document.prototypeId !== ids.prototypeId || document.kind === "blank") {
          return rejection(502, "generation_provider_failed", "The configured generation provider returned invalid artifact identity.");
        }
        if (variantBase !== undefined && variantBase.document.kind !== document.kind) {
          return rejection(409, "generation_variant_kind_conflict", "Variant output kind does not match its immutable base revision.");
        }
        revision = {
          revisionId: ids.revisionId,
          artifactId: ids.artifactId,
          projectId,
          revisionNumber: 1,
          ...(variantBase === undefined ? {} : {
            variant: {
              branchId: `prototype-variant:${ids.key}`,
              baseArtifactRevisionId: variantBase.revisionId,
              baseContentHash: variantBase.contentHash,
              modelRoute: {
                providerId,
                modelId: input.modelId!,
                displayName: input.modelId!,
              },
            },
          }),
          status: "draft",
          document,
          contentHash: contentHash(document),
          createdBy: config.actorId ?? "human-demo",
          createdAt,
        };
        artifact = {
          artifactId: ids.artifactId,
          projectId,
          kind: document.kind,
          currentRevisionId: ids.revisionId,
          createdBy: config.actorId ?? "human-demo",
          createdAt,
        };
        revisionWrite = { artifact, revision };
      }
      if (revision.projectId !== projectId || artifact.projectId !== projectId) {
        return rejection(409, "generation_identity_conflict", "Generation idempotency resolved outside this Project.");
      }
      if (artifact.deletedAt !== undefined) {
        return rejection(409, "generation_was_discarded", "This Generation was already discarded.");
      }
      const existing = snapshot.document.elements[ids.elementId];
      let boardWrite: { command: BoardCommand; context: ApplyCommandContext } | undefined;
      if (existing === undefined) {
        const operation: CreateElementOperation = {
          operationId: `operation:${ids.key}:place`,
          schemaVersion: 1,
          type: "createElement",
          element: artifactElement(revision.document, ids, input.anchor),
        };
        const acceptedAt = identity.now();
        boardWrite = {
          command: {
            commandId: `command:${ids.key}:place`,
            boardId: config.boardId,
            requestedIntent: input.intent,
            idempotencyKey: `generation:${ids.key}:place:${snapshot.boardSequence}`,
            baseBoardRevision: snapshot.boardSequence,
            preconditions: [{ entityType: "board", entityId: config.boardId, expectedRevision: snapshot.boardSequence }],
            operations: [operation],
            clientTimestamp: revision.createdAt,
          },
          context: {
            tenantId: config.tenantId ?? "tenant-demo",
            actor: { actorId: config.actorId ?? "human-demo", actorType: "human" },
            transactionId: `transaction:${ids.key}:place:${snapshot.boardSequence}`,
            acceptedAt,
            snapshotId: `snapshot:${ids.key}:place:${snapshot.boardSequence + 1}`,
            outboxEventId: `outbox:${ids.key}:place:${snapshot.boardSequence + 1}`,
            correlationId: ids.generationId,
            source: "system",
          },
        };
      } else if (
        (existing.type !== "ui" && existing.type !== "diagram")
        || existing.artifactId !== artifact.artifactId
        || existing.artifactRevisionId !== revision.revisionId
      ) {
        return rejection(409, "generation_placement_conflict", "Generation placement id is already in use.");
      }

      if (revisionWrite !== undefined || boardWrite !== undefined) {
        const result = await products.commitDraftSave({
          ...(revisionWrite === undefined ? {} : { revision: revisionWrite }),
          ...(boardWrite === undefined ? {} : { board: boardWrite }),
        });
        if (result?.status === "conflict") {
          return rejection(409, "generation_placement_conflict", "Draft was generated but could not be placed.", result.rejection);
        }
        if (boardWrite !== undefined) {
          snapshot = await products.getLatestBoardSnapshot(config.boardId);
        }
      }

      const placed = snapshot?.document.elements[ids.elementId];
      const placement = placed === undefined ? undefined : prototypePlacement(placed);
      return {
        statusCode: 201,
        body: {
          schemaVersion: 1,
          boardId: config.boardId,
          boardRevision: snapshot?.boardSequence,
          contextRevisionId: snapshot?.document.contextRevisionId,
          generation: {
            generationId: ids.generationId,
            status: "completed",
            provider: providerId,
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
            intent: input.intent,
            kind: input.kind,
            scope: input.scope,
            createdAt: revision.createdAt,
          },
          drafts: [draftBody(ids.generationId, artifact, revision, placement)],
        },
      };
    }

    const generationMatch = /^\/generations\/([^/]+)(\/drafts)?$/.exec(suffix);
    if (request.method === "GET" && generationMatch !== null) {
      const generationId = decodePathSegment(generationMatch[1]);
      const revisionId = generationId === undefined ? undefined : revisionIdForGeneration(generationId);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      const artifact = revision === undefined ? undefined : await products.getArtifact(revision.artifactId);
      if (generationId === undefined || revision === undefined || artifact === undefined || revision.projectId !== projectId) {
        return rejection(404, "generation_not_found", "Generation was not found.");
      }
      const draft = draftBody(generationId, artifact, revision);
      return generationMatch[2] === "/drafts"
        ? { statusCode: 200, body: { schemaVersion: 1, drafts: [draft] } }
        : {
            statusCode: 200,
            body: {
              schemaVersion: 1,
              generation: {
                generationId,
                status: "completed",
                provider: generationProvider.id,
                createdAt: revision.createdAt,
              },
            },
          };
    }

    const saveMatch = /^\/drafts\/([^/]+)\/save$/.exec(suffix);
    if (request.method === "POST" && saveMatch !== null) {
      const revisionId = decodePathSegment(saveMatch[1]);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      const artifact = revision === undefined ? undefined : await products.getArtifact(revision.artifactId);
      if (
        revision === undefined
        || artifact === undefined
        || revision.projectId !== projectId
        || artifact.projectId !== projectId
        || artifact.deletedAt !== undefined
      ) {
        return rejection(404, "draft_not_found", "Draft was not found.");
      }
      const requested = keepDocument(request.body);
      if (!requested.valid || (requested.document === undefined && requested.placement === undefined)) {
        return rejection(400, "invalid_save_document", "Save document or placement is required, malformed, or contains unsupported fields.");
      }
      if (requested.document !== undefined && (requested.document.prototypeId !== artifact.artifactId || requested.document.kind !== artifact.kind)) {
        return rejection(409, "save_document_identity_conflict", "Save document does not belong to this Prototype.");
      }
      let revisionToWrite = revision;
      if (artifact.currentRevisionId !== revision.revisionId) {
        const currentRevision = await products.getRevision(artifact.currentRevisionId);
        if (
          currentRevision === undefined
          || currentRevision.artifactId !== artifact.artifactId
          || (requested.document !== undefined && !documentMatchesRevision(requested.document, currentRevision))
        ) {
          return rejection(409, "draft_save_conflict", "Draft has a newer revision and must be reloaded before saving.");
        }
        revisionToWrite = currentRevision;
      }
      const written = await writeEditedDraft(products, config, identity, projectId, artifact, revisionToWrite, requested.document, requested.placement);
      if (written.status === "rejected") return written.response;
      const snapshot = await port.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined) {
        return rejection(500, "workspace_state_unavailable", "Saved Draft metadata could not be recovered.");
      }
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          boardId: config.boardId,
          boardRevision: snapshot.boardSequence,
          contextRevisionId: snapshot.document.contextRevisionId,
          artifact: written.artifact,
          draft: written.revision,
        },
      };
    }

    const keepMatch = /^\/drafts\/([^/]+)\/keep$/.exec(suffix);
    if (request.method === "POST" && keepMatch !== null) {
      const revisionId = decodePathSegment(keepMatch[1]);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      const artifact = revision === undefined ? undefined : await products.getArtifact(revision.artifactId);
      if (
        revision === undefined
        || artifact === undefined
        || revision.projectId !== projectId
        || artifact.projectId !== projectId
        || artifact.deletedAt !== undefined
      ) {
        return rejection(404, "draft_not_found", "Draft was not found.");
      }
      const requested = keepDocument(request.body);
      if (!requested.valid) {
        return rejection(400, "invalid_keep_document", "Keep document is malformed or contains unsupported fields.");
      }
      if (requested.document !== undefined && (requested.document.prototypeId !== artifact.artifactId || requested.document.kind !== artifact.kind)) {
        return rejection(409, "keep_document_identity_conflict", "Keep document does not belong to this Prototype.");
      }
      let revisionToWrite = revision;
      if (artifact.currentRevisionId !== revision.revisionId) {
        const currentRevision = await products.getRevision(artifact.currentRevisionId);
        if (
          currentRevision === undefined
          || currentRevision.artifactId !== artifact.artifactId
          || (requested.document !== undefined && !documentMatchesRevision(requested.document, currentRevision))
        ) {
          return rejection(409, "draft_keep_conflict", "Draft has a newer revision and must be reloaded before keeping.");
        }
        revisionToWrite = currentRevision;
      }
      const written = await writeEditedDraft(products, config, identity, projectId, artifact, revisionToWrite, requested.document, requested.placement);
      if (written.status === "rejected") return written.response;
      const kept = await products.markRevisionKept(written.revision.artifactId, written.revision.revisionId);
      return { statusCode: 200, body: { schemaVersion: 1, artifact: written.artifact, draft: kept } };
    }

    const discardMatch = /^\/drafts\/([^/]+)\/discard$/.exec(suffix);
    if (request.method === "POST" && discardMatch !== null) {
      const revisionId = decodePathSegment(discardMatch[1]);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      const artifact = revision === undefined ? undefined : await products.getArtifact(revision.artifactId);
      if (
        revision === undefined
        || artifact === undefined
        || revision.projectId !== projectId
        || artifact.projectId !== projectId
      ) return rejection(404, "draft_not_found", "Draft was not found.");
      if (revision.status !== "draft") {
        return rejection(409, "draft_already_kept", "A kept Draft cannot be discarded.");
      }

      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined) return rejection(404, "workspace_not_found", "Project workspace was not found.");
      const elementIds = Object.values(snapshot.document.elements)
        .filter((element) => (element.type === "ui" || element.type === "diagram") && element.artifactId === artifact.artifactId)
        .map((element) => element.id);
      if (elementIds.length > 0) {
        const key = digest(`${projectId}\0${revision.revisionId}\0discard`);
        const acceptedAt = identity.now();
        const result = await products.applyCommand({
          commandId: `command:${key}`,
          boardId: config.boardId,
          idempotencyKey: `draft:${key}:discard:${snapshot.boardSequence}`,
          baseBoardRevision: snapshot.boardSequence,
          preconditions: [{ entityType: "board", entityId: config.boardId, expectedRevision: snapshot.boardSequence }],
          operations: [{
            operationId: `operation:${key}`,
            schemaVersion: 1,
            type: "deleteElements",
            elementIds,
          }],
          clientTimestamp: acceptedAt,
        }, {
          tenantId: config.tenantId ?? "tenant-demo",
          actor: { actorId: config.actorId ?? "human-demo", actorType: "human" },
          transactionId: `transaction:${key}:${snapshot.boardSequence}`,
          acceptedAt,
          snapshotId: `snapshot:${key}:${snapshot.boardSequence + 1}`,
          outboxEventId: `outbox:${key}:${snapshot.boardSequence + 1}`,
          correlationId: revision.revisionId,
          source: "system",
        });
        if (result.status === "conflict") {
          return rejection(409, "draft_discard_conflict", "Draft could not be removed from the Canvas.", result.rejection);
        }
      }
      const discarded = await products.discardDraft(artifact.artifactId, revision.revisionId, identity.now());
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          draft: { revisionId: revision.revisionId, status: "discarded" },
          artifact: discarded,
        },
      };
    }

    const artifactMatch = /^\/artifacts\/([^/]+)\/revisions\/([^/]+)$/.exec(suffix);
    if (request.method === "GET" && artifactMatch !== null) {
      const artifactId = decodePathSegment(artifactMatch[1]);
      const revisionId = decodePathSegment(artifactMatch[2]);
      const artifact = artifactId === undefined ? undefined : await products.getArtifact(artifactId);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      if (
        artifact === undefined
        || revision === undefined
        || artifact.projectId !== projectId
        || revision.projectId !== projectId
        || revision.artifactId !== artifact.artifactId
      ) return rejection(404, "artifact_revision_not_found", "Artifact revision was not found.");
      return { statusCode: 200, body: { schemaVersion: 1, artifact, revision } };
    }

    const historyMatch = /^\/artifacts\/([^/]+)\/revisions$/.exec(suffix);
    if (request.method === "GET" && historyMatch !== null) {
      const artifactId = decodePathSegment(historyMatch[1]);
      const artifact = artifactId === undefined ? undefined : await products.getArtifact(artifactId);
      if (artifact === undefined || artifact.projectId !== projectId) {
        return rejection(404, "artifact_not_found", "Prototype was not found.");
      }
      return {
        statusCode: 200,
        body: {
          schemaVersion: 1,
          artifact,
          revisions: await products.listArtifactRevisions(artifact.artifactId),
        },
      };
    }

    const exportMatch = /^\/artifacts\/([^/]+)\/revisions\/([^/]+)\/export\.(svg|png)$/.exec(suffix);
    if (request.method === "GET" && exportMatch !== null) {
      const artifactId = decodePathSegment(exportMatch[1]);
      const revisionId = decodePathSegment(exportMatch[2]);
      const format = exportMatch[3];
      const artifact = artifactId === undefined ? undefined : await products.getArtifact(artifactId);
      const revision = revisionId === undefined ? undefined : await products.getRevision(revisionId);
      if (
        artifact === undefined
        || revision === undefined
        || artifact.projectId !== projectId
        || revision.projectId !== projectId
        || revision.artifactId !== artifact.artifactId
      ) return rejection(404, "artifact_revision_not_found", "Artifact revision was not found.");
      if (revision.document.kind !== "diagram") {
        return rejection(422, "artifact_not_exportable", "Only Diagram revisions support SVG and PNG export.");
      }
      const filename = `${revision.document.name.replaceAll(/[^a-z0-9_-]+/gi, "-").replaceAll(/^-|-$/g, "") || "diagram"}.${format}`;
      if (format === "svg") {
        return {
          statusCode: 200,
          body: { schemaVersion: 1, format, filename, content: diagramToSvg(revision.document) },
        };
      }
      const png = diagramToPng(revision.document);
      return {
        statusCode: 200,
        body: { schemaVersion: 1, format, filename, dataUrl: `data:image/png;base64,${png.toString("base64")}` },
      };
    }

    return rejection(501, "workspace_route_not_available", "This product workspace route is not available yet.");
  };
}
