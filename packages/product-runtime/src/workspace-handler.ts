import { createHash } from "node:crypto";

import type {
  BoardCommand,
  BoardDocument,
  BoardElement,
  BoardOperation,
  CreateElementOperation,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import type { ApplyCommandContext, ApplyCommandResult } from "@societas/board-service";
import type { BoardSnapshotRecord } from "@societas/persistence-ports";
import type { ArtifactLibraryRevisionRecord } from "@societas/editable-artifact-contracts";
import { ArtifactLibraryReadError, nativeExportHash, type AuthorizedArtifactResource } from "@societas/persistence-postgres";
import {
  DIAGRAM_TYPES,
  HTML_APP_CSP,
  createUiReferencePrototype,
  parseHtmlAppPurpose,
  validatePrototypeArtifactDocument,
  type DemoGenerationKind,
  type PrototypeArtifactDocument,
  type PrototypeArtifactRecord,
  type PrototypeArtifactRevisionRecord,
  type PrototypeVariantLineage,
} from "@societas/prototype-artifacts";
import {
  buildPromptContextProjection,
  validateArtifactReferencePins,
  type ArtifactReferencePin,
  type ArtifactReferenceSource,
  type ProjectContextRevision,
  type ResolvedDesignSystemProjection,
} from "@societas/project-context";

import { diagramToPng, diagramToSvg } from "./diagram-export.js";
import { buildUiDeliverable, buildUiRenderDocument } from "./ui-deliverable.js";
import type { UiDeliverableRenderer } from "./ui-deliverable-renderer.js";
import { buildUiDocument } from "./ui-document.js";
import { buildUiPresentation } from "./ui-presentation.js";
import { buildUiWorkbook } from "./ui-workbook.js";
import { GenerationFailure, generationFailureDetails } from "./generation-failure.js";
import { addGenerationWarning } from "./generation-warning.js";
import { ArtifactCompatibilityError, assertWorkspaceArtifactCompatibility, assertLegacyPlacementCompatibility } from "./artifact-compatibility.js";
import {
  deterministicPrototypeGenerationProvider,
  type GenerationInteractionHandler, type PrototypeGenerationProgress,
  type PrototypeGenerationProvider,
  type PrototypeGenerationResult,
} from "./prototype-generation-provider.js";

import { parseGenerationImageReferences, resolveGenerationImages, type GenerationImageReader, type GenerationImageReference } from "./generation-image-references.js";
import { executeDurableGeneration, generationRunView, type GenerationRunRecord, type GenerationRunStore, type SavedGenerationProviderInput } from "./generation-run-store.js";
import { isNativeGenerationKind, nativeKindForIntent, nativeGenerationSize, type NativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import { readArtifactDocument, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceBinding } from "@societas/editable-artifact-contracts";
import type { GenerationCommitFence } from "./generation-run-store.js";
import { emptyNativeGenerationDocument, generateNativeArtifact, validateNativeGeneration, nativeGenerationResources, nativeGenerationVariant, type NativeGenerationInput } from "./native-artifact-generation.js";
import type { NativeGenerationReviewer } from "./native-generation-review.js";

export interface WorkspacePlacementReadRequest {
  artifactId: string;
  revisionId?: string;
}

export interface WorkspacePlacementReadResult {
  artifactHeadRevisionId: string;
  revision: ArtifactLibraryRevisionRecord;
}

export interface WorkspaceReadPort {
  getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined>;
  readArtifactPlacement?(projectId: string, artifactId: string, revisionId: string): Promise<WorkspacePlacementReadResult | undefined>;
  readArtifactPlacementsBatch?(projectId: string, requests: ReadonlyArray<WorkspacePlacementReadRequest>): Promise<Array<WorkspacePlacementReadResult | undefined>>;
}

export interface WorkspaceProductPort extends WorkspaceReadPort {
  readNativeGeneration?(generationId: string, actorId: string): Promise<ArtifactPlacementMutationResult | undefined>;
  commitNativeGeneration?(mutation: Extract<ArtifactPlacementMutation, { operation: "create" }>, capabilities: unknown, fence?: GenerationCommitFence, variant?: PrototypeVariantLineage): Promise<ArtifactPlacementMutationResult>;
  readNativeGenerationResource?(binding: ArtifactResourceBinding): Promise<AuthorizedArtifactResource>;
  stageNativeGenerationResource?: NativeGenerationInput["stageResource"];
  generationRuns?: GenerationRunStore;
  readGenerationImage?: GenerationImageReader["readGenerationImage"];
  getProjectContextRevision(projectId: ID, revisionId: ID): Promise<ProjectContextRevision | undefined>;
  getDesignSystemProjection?(projectId: ID, revisionId: ID): Promise<ResolvedDesignSystemProjection | undefined>;
  getArtifact(artifactId: ID): Promise<PrototypeArtifactRecord | undefined>;
  getRevision(revisionId: ID): Promise<PrototypeArtifactRevisionRecord | undefined>;
  listArtifactRevisions(artifactId: ID): Promise<PrototypeArtifactRevisionRecord[]>;
  commitDraftSave(input: {
    newArtifactCapabilities?: unknown;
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
  /** Omitted for the original board to preserve existing generation identities. */
  idempotencyScope?: ID;
}

export interface WorkspaceIdentitySource {
  now(): ISODateTime;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
  artifactCapabilities?: unknown;
}

interface GenerationInput {
  purpose?: "design" | "prototype";
  idempotencyKey: string;
  intent: string;
  kind: Exclude<DemoGenerationKind, "blank"> | NativeGenerationKind;
  scope: "project" | "prototype" | "page" | "selection";
  anchor: { x: number; y: number };
  contextRevisionId?: string;
  artifactReferences: ArtifactReferencePin[];
  imageReferences: GenerationImageReference[];
  modelId?: string;
  variantBaseRevisionId?: string;
  referenceScenario?: "booking" | "work-items";
}

interface DraftPlacementInput {
  x: number;
  y: number;
  width?: number;
  height?: number;
  locked: boolean;
}

interface ArtifactRestoreInput {
  expectedCurrentRevisionId: ID;
}

interface CanvasOrganizationBase {
  idempotencyKey: string;
  expectedBoardRevision: number;
  clientTimestamp: ISODateTime;
}

type CanvasOrganizationInput = CanvasOrganizationBase & (
  | {
      action: "create_frame";
      name: string;
      frame: { x: number; y: number; width: number; height: number };
      children: Array<{ elementId: string; x: number; y: number }>;
    }
  | { action: "update_frame"; frameId: string; fields: { name?: string; collapsed?: boolean; bookmarked?: boolean } }
  | { action: "set_bookmark"; elementId: string; bookmarked: boolean }
  | { action: "move_element"; elementId: string; frameId?: string; x: number; y: number; frameWidth?: number; frameHeight?: number }
  | { action: "move_frame"; frameId: string; x: number; y: number }
  | { action: "delete_frame"; frameId: string; children: Array<{ elementId: string; x: number; y: number }> }
);

type KeepDocumentResult =
  | { valid: true; document?: PrototypeArtifactDocument; placement?: DraftPlacementInput; uiExperienceVersion?: 1 }
  | { valid: false };

const DEFAULT_IDENTITY: WorkspaceIdentitySource = {
  now: () => new Date().toISOString() as ISODateTime,
};

const GENERATION_KINDS = new Set<GenerationInput["kind"]>([
  "mobile",
  "web",
  "diagram",
  "scene", "poster",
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
    ...(Object.hasOwn(record, "artifactCapabilities") ? { artifactCapabilities: record["artifactCapabilities"] } : {}),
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

async function artifactWriteCompatibility(
  products: WorkspaceProductPort,
  config: WorkspaceReadConfig,
  capabilities: unknown,
  incomingDocuments: readonly unknown[] = [],
  snapshot?: BoardSnapshotRecord,
  requireLegacyPlacementModel = true,
): Promise<HandlerResponse | undefined> {
  const current = snapshot ?? await products.getLatestBoardSnapshot(config.boardId);
  if (current === undefined || current.document.projectId !== config.projectId) {
    return rejection(404, "workspace_not_found", "Project workspace was not found.");
  }
  try {
    const reader = !requireLegacyPlacementModel && products.readArtifactPlacement !== undefined ? {
      getRevision: async (revisionId: string) => {
        const element = Object.values(current.document.elements).find(item => isEditablePlacement(item) && item.artifactRevisionId === revisionId);
        return element !== undefined && isEditablePlacement(element) ? (await products.readArtifactPlacement!(config.projectId, element.artifactId, revisionId))?.revision : undefined;
      },
    } : products;
    await assertWorkspaceArtifactCompatibility(reader, current.document, config.projectId, capabilities, incomingDocuments);
    if (requireLegacyPlacementModel) await assertLegacyPlacementCompatibility(products, current.document);
  }
  catch (error) {
    if (error instanceof ArtifactLibraryReadError) return rejection(error.statusCode, error.code, error.message);
    if (!(error instanceof ArtifactCompatibilityError)) throw error;
    return rejection(error.statusCode, error.code, error.message);
  }
  return undefined;
}

function isEditablePlacement(element: BoardElement): element is Extract<BoardElement, { type: "ui" | "diagram" | "poster" | "model3d" }> {
  return element.type === "ui" || element.type === "diagram" || element.type === "poster" || element.type === "model3d";
}
function prototypePlacement(element: BoardElement): Record<string, unknown> | undefined {
  if (!isEditablePlacement(element)) return undefined;
  return {
    elementId: element.id,
    elementRevision: element.elementRevision,
    kind: element.type,
    artifactId: element.artifactId,
    artifactRevisionId: element.artifactRevisionId,
    ...(element.parentId === undefined ? {} : { parentId: element.parentId }),
    width: element.width,
    height: element.height,
    transform: element.transform,
    opacity: element.opacity,
    visible: element.visible,
    locked: element.locked,
    bookmarked: element.bookmarked === true,
  };
}

function framePlacement(document: BoardDocument, element: Extract<BoardElement, { type: "frame" }>): Record<string, unknown> {
  return {
    elementId: element.id,
    name: element.name ?? "Untitled frame",
    transform: element.transform,
    width: element.width,
    height: element.height,
    locked: element.locked,
    collapsed: element.collapsed === true,
    bookmarked: element.bookmarked === true,
    childElementIds: (document.orderByParent[element.id] ?? []).slice(),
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

function safeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
}

function canonicalTimestamp(value: unknown): ISODateTime | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? value as ISODateTime : undefined;
}

function elementPlacements(value: unknown, maximum = 64, allowEmpty = false): Array<{ elementId: string; x: number; y: number }> | undefined {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > maximum) return undefined;
  const placements: Array<{ elementId: string; x: number; y: number }> = [];
  const ids = new Set<string>();
  for (const candidate of value) {
    const item = closedObject(candidate, ["elementId", "x", "y"]);
    const elementId = nonEmptyString(item?.["elementId"]);
    const x = finiteNumber(item?.["x"]);
    const y = finiteNumber(item?.["y"]);
    if (item === undefined || elementId === undefined || x === undefined || y === undefined || ids.has(elementId)) return undefined;
    ids.add(elementId);
    placements.push({ elementId, x, y });
  }
  return placements;
}

function canvasOrganizationInput(value: unknown): CanvasOrganizationInput | undefined {
  const common = closedObject(value, [
    "action", "idempotencyKey", "expectedBoardRevision", "clientTimestamp", "name", "frame", "children",
    "frameId", "fields", "elementId", "bookmarked", "x", "y", "frameWidth", "frameHeight",
  ]);
  const action = common?.["action"];
  const idempotencyKey = nonEmptyString(common?.["idempotencyKey"]);
  const expectedBoardRevision = safeInteger(common?.["expectedBoardRevision"]);
  const clientTimestamp = canonicalTimestamp(common?.["clientTimestamp"]);
  if (common === undefined || idempotencyKey === undefined || expectedBoardRevision === undefined || clientTimestamp === undefined) return undefined;
  const base = { idempotencyKey, expectedBoardRevision, clientTimestamp };
  if (action === "create_frame") {
    const name = nonEmptyString(common["name"]);
    const frame = closedObject(common["frame"], ["x", "y", "width", "height"]);
    const x = finiteNumber(frame?.["x"]);
    const y = finiteNumber(frame?.["y"]);
    const width = finiteNumber(frame?.["width"]);
    const height = finiteNumber(frame?.["height"]);
    const children = elementPlacements(common["children"], 32);
    if (name === undefined || name.length > 120 || x === undefined || y === undefined || width === undefined || height === undefined || width < 240 || height < 120 || children === undefined) return undefined;
    return { ...base, action, name, frame: { x, y, width, height }, children };
  }
  if (action === "update_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const fields = closedObject(common["fields"], ["name", "collapsed", "bookmarked"]);
    const name = fields?.["name"] === undefined ? undefined : nonEmptyString(fields["name"]);
    const collapsed = fields?.["collapsed"];
    const bookmarked = fields?.["bookmarked"];
    if (
      frameId === undefined
      || fields === undefined
      || Object.keys(fields).length === 0
      || (fields["name"] !== undefined && (name === undefined || name.length > 120))
      || (collapsed !== undefined && typeof collapsed !== "boolean")
      || (bookmarked !== undefined && typeof bookmarked !== "boolean")
    ) return undefined;
    return { ...base, action, frameId, fields: { ...(name === undefined ? {} : { name }), ...(collapsed === undefined ? {} : { collapsed }), ...(bookmarked === undefined ? {} : { bookmarked }) } };
  }
  if (action === "set_bookmark") {
    const elementId = nonEmptyString(common["elementId"]);
    if (elementId === undefined || typeof common["bookmarked"] !== "boolean") return undefined;
    return { ...base, action, elementId, bookmarked: common["bookmarked"] };
  }
  if (action === "move_element") {
    const elementId = nonEmptyString(common["elementId"]);
    const frameId = common["frameId"] === undefined ? undefined : nonEmptyString(common["frameId"]);
    const x = finiteNumber(common["x"]);
    const y = finiteNumber(common["y"]);
    const frameWidth = common["frameWidth"] === undefined ? undefined : finiteNumber(common["frameWidth"]);
    const frameHeight = common["frameHeight"] === undefined ? undefined : finiteNumber(common["frameHeight"]);
    if (elementId === undefined || (common["frameId"] !== undefined && frameId === undefined) || x === undefined || y === undefined || (frameWidth !== undefined && frameWidth < 240) || (frameHeight !== undefined && frameHeight < 120)) return undefined;
    return { ...base, action, elementId, ...(frameId === undefined ? {} : { frameId }), x, y, ...(frameWidth === undefined ? {} : { frameWidth }), ...(frameHeight === undefined ? {} : { frameHeight }) };
  }
  if (action === "move_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const x = finiteNumber(common["x"]);
    const y = finiteNumber(common["y"]);
    return frameId === undefined || x === undefined || y === undefined ? undefined : { ...base, action, frameId, x, y };
  }
  if (action === "delete_frame") {
    const frameId = nonEmptyString(common["frameId"]);
    const children = elementPlacements(common["children"], 64, true);
    return frameId === undefined || children === undefined ? undefined : { ...base, action, frameId, children };
  }
  return undefined;
}

function generationInput(body: unknown): GenerationInput | undefined {
  const record = closedObject(body, ["idempotencyKey", "intent", "kind", "purpose", "scope", "anchor", "contextRevisionId", "artifactReferences", "imageReferences", "modelId", "variantBaseRevisionId", "referenceScenario"]);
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
  const referenceScenario = record["referenceScenario"];
  const variantBaseRevisionId = record["variantBaseRevisionId"] === undefined
    ? undefined
    : nonEmptyString(record["variantBaseRevisionId"]);
  let artifactReferences: ArtifactReferencePin[];
  let imageReferences: GenerationImageReference[];
  let purpose: GenerationInput["purpose"];
  try {
    purpose = parseHtmlAppPurpose(record["purpose"]);
    artifactReferences = validateArtifactReferencePins(record["artifactReferences"]);
    imageReferences = parseGenerationImageReferences(record["imageReferences"]);
  } catch {
    return undefined;
  }
  if (
    idempotencyKey === undefined
    || intent === undefined
    || !GENERATION_KINDS.has(kind as GenerationInput["kind"])
    || !GENERATION_SCOPES.has(scope as GenerationInput["scope"])
    || x === undefined
    || y === undefined
    || (record["contextRevisionId"] !== undefined && contextRevisionId === undefined)
    || (record["modelId"] !== undefined && modelId === undefined)
    || (record["variantBaseRevisionId"] !== undefined && variantBaseRevisionId === undefined)
    || (variantBaseRevisionId !== undefined && modelId === undefined)
    || (referenceScenario !== undefined && (referenceScenario !== "booking" && referenceScenario !== "work-items"))
    || (referenceScenario !== undefined && (kind !== "web" && kind !== "mobile"))
    || (referenceScenario !== undefined && (modelId !== undefined || variantBaseRevisionId !== undefined))
  ) return undefined;
  return {
    idempotencyKey,
    intent,
    kind: kind as GenerationInput["kind"],
    ...(purpose === undefined ? {} : { purpose }),
    scope: scope as GenerationInput["scope"],
    anchor: { x, y },
    ...(contextRevisionId === undefined ? {} : { contextRevisionId }),
    ...(modelId === undefined ? {} : { modelId }),
    ...(variantBaseRevisionId === undefined ? {} : { variantBaseRevisionId }),
    artifactReferences,
    imageReferences,
    ...(referenceScenario === undefined ? {} : { referenceScenario: referenceScenario as "booking" | "work-items" }),
  };
}

function referenceScenarioOf(document: PrototypeArtifactDocument): "booking" | "work-items" | undefined {
  if (document.kind !== "ui") return undefined;
  return (["booking", "work-items"] as const).find((scenario) => document.experience?.brief.assumptions.includes(`Canvas reference scenario: ${scenario}.`));
}

function keepDocument(body: unknown): KeepDocumentResult {
  if (body === undefined) return { valid: true };
  const record = closedObject(body, ["document", "placement", "uiExperienceVersion"]);
  if (record === undefined) return { valid: false };
  if (record["uiExperienceVersion"] !== undefined && record["uiExperienceVersion"] !== 1) return { valid: false };
  const capability = record["uiExperienceVersion"] === 1 ? { uiExperienceVersion: 1 as const } : {};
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
  if (rawPlacement === undefined) return { valid: true, ...capability, ...(document === undefined ? {} : { document }) };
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
    ...capability,
    ...(document === undefined ? {} : { document }),
    placement: { x, y, locked, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) },
  };
}

function artifactRestoreInput(body: unknown): ArtifactRestoreInput | undefined {
  const record = closedObject(body, ["expectedCurrentRevisionId"]);
  const expectedCurrentRevisionId = nonEmptyString(record?.["expectedCurrentRevisionId"]);
  return record === undefined || expectedCurrentRevisionId === undefined || expectedCurrentRevisionId.length > 512
    ? undefined
    : { expectedCurrentRevisionId };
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
  if (document.kind === "ui" || document.kind === "html") return document.defaultViewport;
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
    type: document.kind === "html" ? "ui" : document.kind,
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

export async function buildWorkspaceProjection(
  port: WorkspaceReadPort,
  snapshot: BoardSnapshotRecord,
  projectId: ID,
  boardId: ID,
  actorId?: ID,
  tenantId = "tenant-demo",
): Promise<Record<string, unknown>> {
  const elements = Object.values(snapshot.document.elements);
  const editableElements: Array<Extract<BoardElement, { type: "ui" | "diagram" | "poster" | "model3d" }>> = [];
  const frames: Record<string, unknown>[] = [];
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i]!;
    if (isEditablePlacement(element)) editableElements.push(element);
    else if (element.type === "frame") frames.push(framePlacement(snapshot.document, element));
  }

  let prototypes: Record<string, unknown>[];
  if (editableElements.length === 0) {
    prototypes = [];
  } else if (port.readArtifactPlacementsBatch !== undefined) {
    // Fast path: 1 batched SQL query for all placements on the board (collapses N round-trips to 1).
    const requests = editableElements.map((element) => ({
      artifactId: element.artifactId,
      revisionId: element.artifactRevisionId,
    }));
    const resolved = await port.readArtifactPlacementsBatch(projectId, requests);
    prototypes = editableElements.map((element, index) => {
      const placement = prototypePlacement(element)!;
      const item = resolved[index];
      return item === undefined ? placement : { ...placement, ...item };
    });
  } else if (port.readArtifactPlacement !== undefined) {
    // Legacy single-placement port (may share a single PG transaction client; keep sequential).
    prototypes = [];
    for (let i = 0; i < editableElements.length; i++) {
      const element = editableElements[i]!;
      const placement = prototypePlacement(element)!;
      const item = await port.readArtifactPlacement(projectId, element.artifactId, element.artifactRevisionId);
      prototypes.push(item === undefined ? placement : { ...placement, ...item });
    }
  } else {
    const products = productPort(port);
    if (products === undefined) {
      prototypes = editableElements.map((element) => prototypePlacement(element)!);
    } else {
      // Deduplicate & fetch artifacts/revisions in parallel for mock/in-memory ports.
      const revisionIds = new Set<string>();
      const artifactIds = new Set<string>();
      for (let i = 0; i < editableElements.length; i++) {
        const element = editableElements[i]!;
        if (element.type === "poster" || element.type === "model3d") continue;
        revisionIds.add(element.artifactRevisionId);
        artifactIds.add(element.artifactId);
      }
      const [revisionEntries, artifactEntries] = await Promise.all([
        Promise.all([...revisionIds].map(async (id) => [id, await products.getRevision(id)] as const)),
        Promise.all([...artifactIds].map(async (id) => [id, await products.getArtifact(id)] as const)),
      ]);
      const revisionsById = new Map(revisionEntries);
      const artifactsById = new Map(artifactEntries);
      prototypes = editableElements.map((element) => {
        const placement = prototypePlacement(element)!;
        if (element.type === "poster" || element.type === "model3d") return placement;
        const revision = revisionsById.get(element.artifactRevisionId);
        const artifact = artifactsById.get(element.artifactId);
        return {
          ...placement,
          ...(artifact === undefined ? {} : { artifactHeadRevisionId: artifact.currentRevisionId }),
          ...(revision === undefined ? {} : { revision }),
        };
      });
    }
  }

  return {
    schemaVersion: 1,
    projectId,
    boardId,
    board: snapshot.document,
    prototypes,
    frames,
    generations: (await productPort(port)?.generationRuns?.list({ tenantId, projectId, boardId }) ?? []).map(run => generationRunView(run, actorId)),
    conversation: [],
  };
}

function canvasOrganizationOperations(
  projectId: ID,
  input: CanvasOrganizationInput,
): { operations: BoardOperation[]; frameId?: string } {
  const key = digest(`${projectId}\0canvas-organization\0${input.idempotencyKey}`);
  const operationId = (suffix: string) => `operation:${key}:${suffix}`;
  const transform = (x: number, y: number) => ({ x, y, scaleX: 1, scaleY: 1, rotation: 0 });
  if (input.action === "create_frame") {
    const frameId = `canvas-frame:${key}`;
    return {
      frameId,
      operations: [{
        operationId: operationId("create-frame"),
        schemaVersion: 1,
        type: "createElement",
        element: {
          id: frameId,
          type: "frame",
          schemaVersion: 1,
          transform: transform(input.frame.x, input.frame.y),
          opacity: 1,
          visible: true,
          locked: false,
          name: input.name,
          width: input.frame.width,
          height: input.frame.height,
          clipContent: false,
          collapsed: false,
        },
      }, {
        operationId: operationId("place-children"),
        schemaVersion: 1,
        type: "transformElements",
        transforms: input.children.map((child) => ({ elementId: child.elementId, transform: transform(child.x, child.y) })),
      }, {
        operationId: operationId("parent-children"),
        schemaVersion: 1,
        type: "reparentElements",
        moves: input.children.map((child, index) => ({ elementId: child.elementId, newParentId: frameId, index })),
      }],
    };
  }
  if (input.action === "update_frame") {
    return { operations: [{
      operationId: operationId("update-frame"),
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: input.frameId,
      fields: structuredClone(input.fields),
    }], frameId: input.frameId };
  }
  if (input.action === "set_bookmark") {
    return { operations: [{
      operationId: operationId("set-bookmark"),
      schemaVersion: 1,
      type: "updateElementFields",
      elementId: input.elementId,
      fields: { bookmarked: input.bookmarked },
    }] };
  }
  if (input.action === "move_element") {
    const operations: BoardOperation[] = [{
      operationId: operationId("move-element"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: [{ elementId: input.elementId, transform: transform(input.x, input.y) }],
    }, {
      operationId: operationId("reparent-element"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: [{ elementId: input.elementId, ...(input.frameId === undefined ? {} : { newParentId: input.frameId }) }],
    }];
    if (input.frameId !== undefined && (input.frameWidth !== undefined || input.frameHeight !== undefined)) {
      operations.push({
        operationId: operationId("resize-frame"),
        schemaVersion: 1,
        type: "updateElementFields",
        elementId: input.frameId,
        fields: { ...(input.frameWidth === undefined ? {} : { width: input.frameWidth }), ...(input.frameHeight === undefined ? {} : { height: input.frameHeight }) },
      });
    }
    return { operations, ...(input.frameId === undefined ? {} : { frameId: input.frameId }) };
  }
  if (input.action === "move_frame") {
    return { operations: [{
      operationId: operationId("move-frame"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: [{ elementId: input.frameId, transform: transform(input.x, input.y) }],
    }], frameId: input.frameId };
  }
  const operations: BoardOperation[] = [];
  if (input.children.length > 0) {
    operations.push({
      operationId: operationId("unplace-children"),
      schemaVersion: 1,
      type: "transformElements",
      transforms: input.children.map((child) => ({ elementId: child.elementId, transform: transform(child.x, child.y) })),
    }, {
      operationId: operationId("unparent-children"),
      schemaVersion: 1,
      type: "reparentElements",
      moves: input.children.map((child, index) => ({ elementId: child.elementId, index })),
    });
  }
  operations.push({
    operationId: operationId("delete-frame"),
    schemaVersion: 1,
    type: "deleteElements",
    elementIds: [input.frameId],
  });
  return { operations, frameId: input.frameId };
}

function canvasOrganizationStateRejection(
  document: BoardDocument,
  input: CanvasOrganizationInput,
  derivedFrameId: string | undefined,
): HandlerResponse | undefined {
  if (document.boardRevision !== input.expectedBoardRevision) return undefined;
  const element = (elementId: string) => document.elements[elementId];
  const frame = (frameId: string) => {
    const candidate = element(frameId);
    return candidate?.type === "frame" ? candidate : undefined;
  };
  if (input.action === "create_frame") {
    if (derivedFrameId !== undefined && element(derivedFrameId) !== undefined) {
      return rejection(409, "canvas_frame_exists", "The derived Frame already exists.");
    }
    if (input.children.some((child) => {
      const candidate = element(child.elementId);
      return candidate === undefined || !isEditablePlacement(candidate) || candidate.parentId !== undefined;
    })) return rejection(409, "canvas_frame_members_invalid", "Only root Canvas artifacts can be placed into a new Frame.");
    return undefined;
  }
  if (input.action === "update_frame" || input.action === "move_frame") {
    return frame(input.frameId) === undefined ? rejection(404, "canvas_frame_not_found", "Frame was not found.") : undefined;
  }
  if (input.action === "set_bookmark") {
    const candidate = element(input.elementId);
    return candidate === undefined || (!isEditablePlacement(candidate) && candidate.type !== "frame")
      ? rejection(404, "canvas_bookmark_target_not_found", "Bookmark target was not found.")
      : undefined;
  }
  if (input.action === "move_element") {
    const candidate = element(input.elementId);
    if (candidate === undefined || !isEditablePlacement(candidate)) {
      return rejection(404, "canvas_element_not_found", "Canvas artifact was not found.");
    }
    if (input.frameId !== undefined && frame(input.frameId) === undefined) {
      return rejection(404, "canvas_frame_not_found", "Destination Frame was not found.");
    }
    return undefined;
  }
  const existingFrame = frame(input.frameId);
  if (existingFrame === undefined) return rejection(404, "canvas_frame_not_found", "Frame was not found.");
  const expectedChildren = document.orderByParent[input.frameId] ?? [];
  if (
    expectedChildren.length !== input.children.length
    || expectedChildren.some((elementId, index) => input.children[index]?.elementId !== elementId)
  ) return rejection(409, "canvas_frame_members_changed", "Frame members changed before deletion.");
  return undefined;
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

function hasUiExperienceSemantics(document: PrototypeArtifactDocument): boolean {
  return document.kind === "ui" && (document.experience !== undefined || Object.values(document.pages).some((page) => page.state !== undefined || Object.values(page.nodes).some((node) =>
    node.presentation !== undefined || node.visibleWhen !== undefined || (node.type === "button" && node.action !== undefined)
    || (node.type === "input" && [node.label, node.inputType, node.fieldName, node.formId, node.required, node.helpText, node.options].some((value) => value !== undefined)),
  )));
}

function experienceWriteRejection(base: PrototypeArtifactDocument, document: PrototypeArtifactDocument | undefined, uiExperienceVersion: 1 | undefined): HandlerResponse | undefined {
  return document !== undefined && uiExperienceVersion !== 1 && hasUiExperienceSemantics(base)
    ? rejection(409, "prototype_experience_requires_current_client", "This prototype includes UI experience fields. Reload it with a current Canvas client and declare uiExperienceVersion: 1 before saving or keeping an edited document.")
    : undefined;
}

async function writeEditedDraft(
  products: WorkspaceProductPort,
  config: WorkspaceReadConfig,
  identity: WorkspaceIdentitySource,
  projectId: ID,
  artifact: PrototypeArtifactRecord,
  revision: PrototypeArtifactRevisionRecord,
  document: PrototypeArtifactDocument | undefined,
  placement: DraftPlacementInput | undefined,
  uiExperienceVersion: 1 | undefined,
): Promise<DraftWriteResult> {
  const unsupported = experienceWriteRejection(revision.document, document, uiExperienceVersion);
  if (unsupported !== undefined) return { status: "rejected", response: unsupported };
  const documentChanged = document !== undefined && !documentMatchesRevision(document, revision);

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
  if (placedElements.length === 0) {
    return { status: "rejected", response: rejection(409, "draft_placement_not_found", "Draft is not placed on this Canvas.") };
  }
  if (!documentChanged && placement === undefined) {
    return { status: "saved", artifact, revision };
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
  uiRenderer?: UiDeliverableRenderer,
  nativeGenerationReviewer?: NativeGenerationReviewer,
) {
  return async (raw: unknown, _requestIdentity?: unknown, signal?: AbortSignal, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: GenerationInteractionHandler): Promise<HandlerResponse> => {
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
    let suffix = route[2];
    if (suffix === undefined) {
      return rejection(400, "invalid_workspace_request", "Workspace request path is malformed.");
    }

    if (request.method === "GET" && suffix === "/workspace") {
      const snapshot = await port.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) {
        return rejection(404, "workspace_not_found", "Project workspace was not found.");
      }
      try {
        return { statusCode: 200, body: await buildWorkspaceProjection(port, snapshot, projectId, config.boardId, config.actorId, config.tenantId) };
      } catch (error) {
        if (error instanceof ArtifactLibraryReadError) return rejection(error.statusCode, error.code, error.message);
        throw error;
      }
    }

    const products = productPort(port);
    if (products === undefined) {
      return rejection(501, "workspace_route_not_available", "This product workspace route is not available yet.");
    }
    const generationScope = { tenantId: config.tenantId ?? "tenant-demo", projectId, boardId: config.boardId };
    const nativeReceipt = async (run: GenerationRunRecord): Promise<HandlerResponse> => {
      const saved = await products.readNativeGeneration?.(run.generationId, run.actorId);
      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (saved?.artifact === undefined || saved.revision === undefined || saved.placement == null
        || snapshot?.document.projectId !== projectId) return rejection(409, "generation_draft_unavailable", "The saved draft could not be resolved. Reload the canvas.");
      return { statusCode: 201, body: { schemaVersion: 1, boardId: config.boardId, boardRevision: snapshot.boardSequence, contextRevisionId: snapshot.document.contextRevisionId,
        generation: { generationId: run.generationId, status: "completed", provider: run.checkpoint?.providerId, progress: run.progress,
          ...(run.progress?.warnings?.some(warning => warning.code === "generation_native_manual_takeover") ? { completion: "manual" } : {}),
          intent: run.request["intent"], kind: run.request["kind"], scope: run.request["scope"], createdAt: saved.revision.createdAt },
        drafts: [{ generationId: run.generationId, artifact: saved.artifact, revision: saved.revision, placement: prototypePlacement(saved.placement) }] } };
    };
    const takeoverMatch = /^\/generations\/([^/]+)\/takeover$/.exec(suffix);
    if (request.method === "POST" && takeoverMatch !== null) {
      const generationId = decodePathSegment(takeoverMatch[1]);
      const run = generationId === undefined ? undefined : await products.generationRuns?.get(generationScope, generationId);
      if (run === undefined || run.actorId !== (config.actorId ?? "human-demo") || !isNativeGenerationKind(run.request["kind"])) return rejection(404, "generation_not_found", "Generation was not found.");
      if (typeof request.body !== "object" || request.body === null || Array.isArray(request.body) || Object.keys(request.body).length) return rejection(400, "invalid_generation_takeover", "Open the saved draft without replacing its content.");
      if (run.status === "completed") return nativeReceipt(run);
      if (run.status === "running") return rejection(409, "generation_already_running", "This task is still running. Wait until it stops before opening its saved draft.");
      if (products.commitNativeGeneration === undefined || products.generationRuns === undefined) return rejection(501, "native_generation_unavailable", "Native generation storage is unavailable in this runtime.");
      const input = generationInput(run.request);
      if (input === undefined || !isNativeGenerationKind(input.kind)) return rejection(409, "generation_draft_unavailable", "The saved native request could not be resolved.");
      const ids = generatedIds(config.idempotencyScope === undefined ? projectId : `${projectId}\0${config.idempotencyScope}`, input.idempotencyKey);
      if (ids.generationId !== run.generationId || ids.prototypeId !== run.prototypeId) return rejection(409, "generation_identity_conflict", "The saved draft does not match this generation.");
      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot?.document.projectId !== projectId) return rejection(404, "workspace_not_found", "Project workspace was not found.");
      if (input.variantBaseRevisionId !== undefined && (run.checkpoint?.nativeInput?.variantBase?.revisionId !== input.variantBaseRevisionId
        || run.checkpoint.nativeInput.modelId !== input.modelId)) return rejection(409, "generation_draft_unavailable", "The saved native source or model does not match this variant.");
      let candidate;
      try { candidate = validateNativeGeneration(run.checkpoint?.nativeDocument, { ...run.checkpoint?.nativeInput, kind: input.kind, prototypeId: ids.prototypeId }); }
      catch { return rejection(409, "generation_draft_unavailable", "No valid native draft is available. Resume generation to create one."); }
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [candidate], snapshot, false);
      if (incompatible !== undefined) return incompatible;
      return executeDurableGeneration(products.generationRuns, { ...generationScope, generationId: run.generationId, prototypeId: run.prototypeId,
        actorId: run.actorId, request: run.request }, signal, undefined, products.commitDraftSave.bind(products), async execution => {
        // A concurrent resume or takeover may have committed between the read and claim.
        if (execution.run?.status === "completed") return nativeReceipt(execution.run);
        const checkpoint = execution.run?.checkpoint;
        if (checkpoint === undefined) return rejection(409, "generation_draft_unavailable", "The saved native draft is unavailable.");
        if (input.variantBaseRevisionId !== undefined && (checkpoint.nativeInput?.variantBase?.revisionId !== input.variantBaseRevisionId
          || checkpoint.nativeInput.modelId !== input.modelId)) return rejection(409, "generation_draft_unavailable", "The saved native source or model does not match this variant.");
        const document = validateNativeGeneration(checkpoint.nativeDocument, { ...checkpoint.nativeInput, kind: input.kind as NativeGenerationKind, prototypeId: ids.prototypeId });
        const progress = structuredClone(checkpoint.progress);
        delete progress.activity;
        addGenerationWarning(progress, "generation_native_manual_takeover");
        // Retain failed/pending checks. Saving an editable draft is not quality approval.
        await execution.onCheckpoint?.({ ...checkpoint, progress });
        await execution.beforeCommit?.();
        execution.signal?.throwIfAborted();
        await products.commitNativeGeneration!({ operation: "create", mutationId: ids.generationId, clientTimestamp: checkpoint.nativeInput?.now ?? document.createdAt,
          document, resources: nativeGenerationResources(document, checkpoint.nativeInput?.variantBase, checkpoint.nativeInput?.generatedResources), placement: { placementId: ids.elementId, ...input.anchor, ...nativeGenerationSize(document.kind) } }, request.artifactCapabilities, execution.fence,
          checkpoint.nativeInput === undefined ? undefined : nativeGenerationVariant(checkpoint.nativeInput, checkpoint.providerId));
        return nativeReceipt({ ...execution.run!, progress });
      });
    }
    const resumeMatch = /^\/generations\/([^/]+)\/resume$/.exec(suffix);
    if (request.method === "POST" && resumeMatch !== null) {
      const generationId = decodePathSegment(resumeMatch[1]);
      const run = generationId === undefined ? undefined : await products.generationRuns?.get(generationScope, generationId);
      if (run === undefined || run.actorId !== (config.actorId ?? "human-demo")) return rejection(404, "generation_not_found", "Generation was not found.");
      if (run.status === "completed" && isNativeGenerationKind(run.request["kind"])) return nativeReceipt(run);
      request.body = run.request;
      suffix = "/generations";
    }

    if (request.method === "POST" && suffix === "/canvas-organization") {
      const input = canvasOrganizationInput(request.body);
      if (input === undefined) {
        return rejection(400, "invalid_canvas_organization", "Canvas organization input is malformed.");
      }
      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) {
        return rejection(404, "workspace_not_found", "Project workspace was not found.");
      }
      // Organization operates on placement ids and Board CAS without changing content heads.
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [], snapshot, false);
      if (incompatible !== undefined) return incompatible;
      const operationScope = config.idempotencyScope === undefined ? projectId : `${projectId}\0${config.idempotencyScope}`;
      const planned = canvasOrganizationOperations(operationScope, input);
      const invalidState = canvasOrganizationStateRejection(snapshot.document, input, planned.frameId);
      if (invalidState !== undefined) return invalidState;
      const key = digest(`${operationScope}\0canvas-organization\0${input.idempotencyKey}`);
      const acceptedAt = identity.now();
      const result = await products.applyCommand({
        commandId: `command:${key}`,
        boardId: config.boardId,
        requestedIntent: `Canvas organization: ${input.action}`,
        idempotencyKey: `canvas-organization:${input.idempotencyKey}`,
        baseBoardRevision: input.expectedBoardRevision,
        preconditions: [{ entityType: "board", entityId: config.boardId, expectedRevision: input.expectedBoardRevision }],
        operations: planned.operations,
        clientTimestamp: input.clientTimestamp,
      }, {
        tenantId: config.tenantId ?? "tenant-demo",
        actor: { actorId: config.actorId ?? "human-demo", actorType: "human" },
        transactionId: `transaction:${key}`,
        acceptedAt,
        snapshotId: `snapshot:${key}`,
        outboxEventId: `outbox:${key}`,
        correlationId: `canvas-organization:${key}`,
        source: "human",
      });
      if (result.status === "conflict") {
        return rejection(409, "canvas_organization_conflict", "Canvas organization changed concurrently.", result.rejection);
      }
      const latest = await products.getLatestBoardSnapshot(config.boardId);
      if (latest === undefined || latest.document.projectId !== projectId) {
        return rejection(503, "workspace_reload_failed", "Canvas organization was saved but could not be reloaded.");
      }
      return {
        statusCode: 200,
        body: {
          ...await buildWorkspaceProjection(products, latest, projectId, config.boardId, config.actorId, config.tenantId),
          organization: {
            action: input.action,
            ...(planned.frameId === undefined ? {} : { frameId: planned.frameId }),
            boardRevision: result.transaction.afterBoardRevision,
          },
        },
      };
    }

    if (request.method === "POST" && suffix === "/generations") {
      const intent = typeof request.body === "object" && request.body !== null && "intent" in request.body ? request.body.intent : undefined;
      if (typeof intent === "string" && intent.length > 20_000) {
        return rejection(400, "invalid_generation", "Generation intent must be 20,000 characters or fewer.");
      }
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
      if (isNativeGenerationKind(input.kind)) {
        const kind = input.kind;
        if ((input.variantBaseRevisionId === undefined ? input.scope !== "project" : input.scope !== "prototype" && input.scope !== "project") || input.referenceScenario !== undefined) return rejection(400, "invalid_generation", "Create native documents at Canvas scope or create an alternative from a saved native source; use the native editor for scoped edits.");
        if (products.commitNativeGeneration === undefined) return rejection(501, "native_generation_unavailable", "Native generation storage is unavailable in this runtime.");
        const seed = emptyNativeGenerationDocument({ kind, prototypeId: "native-preflight", intent: input.intent, now: identity.now() });
        const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [seed], snapshot, false);
        if (incompatible !== undefined) return incompatible;
        const ids = generatedIds(config.idempotencyScope === undefined ? projectId : `${projectId}\0${config.idempotencyScope}`, input.idempotencyKey);
        return executeDurableGeneration(products.generationRuns, { ...generationScope, generationId: ids.generationId, prototypeId: ids.prototypeId,
          actorId: config.actorId ?? "human-demo", request: { ...input } }, signal, onProgress, products.commitDraftSave.bind(products), async execution => {
          if (execution.run?.status === "completed") return nativeReceipt(execution.run);
          const checkpoint = execution.run?.checkpoint;
          let nativeInput = checkpoint?.nativeInput;
          if (nativeInput === undefined) {
            let variantBase: NativeGenerationInput["variantBase"];
            if (input.variantBaseRevisionId !== undefined) {
              const element = Object.values(snapshot!.document.elements).find(item => isEditablePlacement(item) && item.artifactRevisionId === input.variantBaseRevisionId);
              const saved = element !== undefined && isEditablePlacement(element) ? await products.readArtifactPlacement?.(projectId, element.artifactId, input.variantBaseRevisionId) : undefined;
              if (saved === undefined) return rejection(409, "generation_variant_base_missing", "The saved variant source is no longer available on this Canvas.");
              const source = readArtifactDocument(saved.revision.document);
              if (source.status !== "supported" || source.document.kind !== kind || source.document.prototypeId !== saved.revision.artifactId
                || saved.revision.projectId !== projectId || nativeExportHash(source.document) !== `sha256:${saved.revision.contentHash}`) return rejection(409, "generation_variant_kind_conflict", "The saved variant source kind or content does not match the request.");
              variantBase = { revisionId: saved.revision.revisionId, contentHash: saved.revision.contentHash, document: source.document };
            }
            const contextId = input.contextRevisionId ?? snapshot!.document.contextRevisionId;
            if (contextId !== snapshot!.document.contextRevisionId) return rejection(409, "generation_context_changed", "Project memory changed before Generation started.");
            const context = await products.getProjectContextRevision(projectId, contextId);
            if (context === undefined) return rejection(409, "generation_context_missing", "The pinned Project memory could not be resolved.");
            const promptContext = buildPromptContextProjection(context, []);
            for (const pin of input.artifactReferences) {
              const element = snapshot!.document.elements[pin.boardElementId];
              if (element === undefined || !isEditablePlacement(element) || element.artifactRevisionId !== pin.artifactRevisionId) return rejection(409, "generation_reference_changed", "An artifact reference no longer matches the Canvas.");
              const source = await products.readArtifactPlacement?.(projectId, element.artifactId, pin.artifactRevisionId);
              if (source === undefined) return rejection(409, "generation_reference_missing", "An artifact reference could not be resolved.");
              promptContext.text += `\nReference data (${pin.label}): ${JSON.stringify(source.revision.document)}`;
            }
            if (input.imageReferences.length) return rejection(422, "native_generation_images_unsupported", "Create Scene/Poster from a text brief, then add media in its native editor. Attached-image generation is not yet supported.");
            nativeInput = { kind, prototypeId: ids.prototypeId, intent: input.intent, now: identity.now(), promptContext, ...(input.modelId === undefined ? {} : { modelId: input.modelId }), ...(variantBase === undefined ? {} : { variantBase }) };
            await execution.onCheckpoint?.({ version: 1, providerId: generationProvider.id, prototypeId: ids.prototypeId, tasks: [], progress: { steps: [], sources: [] }, nativeInput });
          }
          let document, providerId = checkpoint?.providerId ?? generationProvider.id, progress = checkpoint?.progress;
          try {
            if (nativeInput.kind !== kind || nativeInput.prototypeId !== ids.prototypeId) throw new Error("Native checkpoint identity does not match the request.");
            if (nativeInput.variantBase?.revisionId !== input.variantBaseRevisionId || nativeInput.modelId !== input.modelId) throw new Error("Native checkpoint source or model does not match the request.");
            const base = nativeInput.variantBase;
            const bindings = base === undefined ? [] : nativeGenerationResources(base.document, base);
            const generated = await generateNativeArtifact(generationProvider, { ...nativeInput,
              ...(products.stageNativeGenerationResource === undefined ? {} : { stageResource: products.stageNativeGenerationResource }),
              ...(products.readNativeGenerationResource === undefined ? {} : { readResourceBinding: products.readNativeGenerationResource }),
              readResource: async resource => {
                const binding = bindings.find(item => item.hash === resource.hash);
                if (binding === undefined || products.readNativeGenerationResource === undefined) throw new Error("The pinned native resource is unavailable.");
                return products.readNativeGenerationResource(binding);
              },
              ...(checkpoint === undefined ? {} : { resumeCheckpoint: checkpoint }),
              ...(execution.onCheckpoint === undefined ? {} : { onCheckpoint: execution.onCheckpoint }),
              ...(nativeGenerationReviewer === undefined ? {} : { reviewer: nativeGenerationReviewer }),
              ...(execution.signal === undefined ? {} : { signal: execution.signal }), ...(execution.onProgress === undefined ? {} : { onProgress: execution.onProgress }), ...(onInteraction === undefined ? {} : { onInteraction }) });
            document = generated.document; providerId = generated.providerId; progress = generated.progress;
            nativeInput = { ...nativeInput, generatedResources: generated.generatedResources };
          } catch (error) {
            if (execution.signal?.aborted) return rejection(499, "generation_cancelled", "Generation was cancelled before its draft was saved.");
            const failure = generationFailureDetails(error instanceof GenerationFailure ? error : new GenerationFailure("generation_artifact_invalid"));
            return rejection(502, failure.code, failure.message, failure.diagnostic);
          }
          await execution.beforeCommit?.();
          execution.signal?.throwIfAborted();
          const saved = await products.commitNativeGeneration!({ operation: "create", mutationId: ids.generationId, clientTimestamp: nativeInput.now, document, resources: nativeGenerationResources(document, nativeInput.variantBase, nativeInput.generatedResources),
            placement: { placementId: ids.elementId, ...input.anchor, ...nativeGenerationSize(kind) } }, request.artifactCapabilities, execution.fence, nativeGenerationVariant(nativeInput, providerId));
          if (saved.placement === null || saved.revision === undefined || saved.artifact === undefined) throw new Error("Native generation was not placed.");
          return { statusCode: 201, body: { schemaVersion: 1, boardId: config.boardId, boardRevision: saved.boardRevision, contextRevisionId: snapshot!.document.contextRevisionId,
            generation: { generationId: ids.generationId, status: "completed", provider: providerId, progress, intent: input.intent, kind, scope: input.scope, createdAt: nativeInput.now },
            drafts: [{ generationId: ids.generationId, artifact: saved.artifact, revision: saved.revision, placement: prototypePlacement(saved.placement) }] } };
        });
      }
      if (nativeKindForIntent(input.intent) !== undefined && input.kind !== "web" && input.kind !== "mobile") return rejection(422, "generation_kind_mismatch", "This request needs a native Scene or Poster. Reload Canvas and submit it again.");
      const legacyKind = input.kind;
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [], snapshot, false);
      if (incompatible !== undefined) return incompatible;
      const ids = generatedIds(config.idempotencyScope === undefined ? projectId : `${projectId}\0${config.idempotencyScope}`, input.idempotencyKey);
      return executeDurableGeneration(products.generationRuns, {
        ...generationScope, generationId: ids.generationId, prototypeId: ids.prototypeId,
        actorId: config.actorId ?? "human-demo", request: { ...input },
      }, signal, onProgress, products.commitDraftSave.bind(products), async execution => {
      const signal = execution.signal;
      const onProgress = execution.onProgress;
      if (snapshot === undefined) return rejection(404, "workspace_not_found", "Project workspace was not found.");
      let revision = await products.getRevision(ids.revisionId);
      let artifact = await products.getArtifact(ids.artifactId);
      let revisionWrite: {
        artifact: PrototypeArtifactRecord;
        revision: PrototypeArtifactRevisionRecord;
      } | undefined;
      let providerId = input.referenceScenario === undefined ? generationProvider.id : "reference-example";
      let progress: PrototypeGenerationProgress | undefined;
      if (revision?.document.kind === "html" && input.purpose !== undefined && (revision.document.purpose ?? "prototype") !== input.purpose) {
        return rejection(409, "generation_purpose_identity_conflict", "Generation key was reused with a different App purpose.");
      }
      if (revision !== undefined && (referenceScenarioOf(revision.document) !== input.referenceScenario || (input.referenceScenario !== undefined && (revision.document.kind !== "ui" || revision.document.preset !== input.kind)))) {
        return rejection(409, "generation_reference_identity_conflict", "Generation key was reused with a different reference scenario or preset.");
      }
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
        let providerInput: SavedGenerationProviderInput | undefined = execution.run?.providerInput;
        const variantBase = input.variantBaseRevisionId === undefined ? undefined : await products.getRevision(input.variantBaseRevisionId);
        if (input.variantBaseRevisionId !== undefined && (variantBase === undefined || variantBase.projectId !== projectId)) {
          return rejection(409, "generation_variant_base_missing", "The immutable variant base revision could not be resolved.");
        }
        if (providerInput === undefined) {
        // A variant is a new artifact, so the provider's ordinary edit defaults
        // do not apply. Inherit from the pinned base before saving its input.
        const purpose = input.purpose ?? (variantBase?.document.kind === "html" ? variantBase.document.purpose ?? "prototype" : undefined);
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
        const designSystem = projectContext.designSystemRevisionId === undefined ? undefined
          : await products.getDesignSystemProjection?.(projectId, projectContext.designSystemRevisionId);
        const promptContext = buildPromptContextProjection(projectContext, referenceSources, designSystem);
        const createdAt = identity.now();
        let referenceImages;
        try { referenceImages = await resolveGenerationImages(products.readGenerationImage === undefined ? undefined : { readGenerationImage: products.readGenerationImage.bind(products) }, projectId, config.actorId, input.imageReferences); }
        catch (error) { const failure = generationFailureDetails(error); return rejection(502, failure.code, failure.message, failure.diagnostic); }
        providerInput = {
          kind: legacyKind, prototypeId: ids.prototypeId, intent: input.intent, promptContext, now: createdAt,
          ...(purpose === undefined ? {} : { purpose }),
          ...(referenceImages.length === 0 ? {} : { referenceImages }),
          referenceDocuments: [
            ...referenceSources.map(({ label: name, document }) => ({ name, document })),
            ...(variantBase === undefined ? [] : [{ name: "Variant base", document: variantBase.document }]),
          ],
          ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
        };
        await execution.saveProviderInput(providerInput);
        }
        const createdAt = providerInput.now;
        let document: PrototypeArtifactDocument;
        let providerReturned = false;
        try {
          signal?.throwIfAborted();
          const completedCheckpoint = execution.run?.checkpoint;
          const generated: PrototypeGenerationResult = completedCheckpoint?.completedDocument !== undefined
            ? { document: completedCheckpoint.completedDocument, providerId: completedCheckpoint.providerId, progress: completedCheckpoint.progress }
            : input.referenceScenario !== undefined && (input.kind === "web" || input.kind === "mobile")
            ? { document: createUiReferencePrototype({ scenario: input.referenceScenario, preset: input.kind, prototypeId: ids.prototypeId, now: createdAt }), providerId: "reference-example" }
            : await generationProvider.generate({
            ...providerInput,
            ...(signal === undefined ? {} : { signal }),
            ...(onProgress === undefined ? {} : { onProgress }),
            ...(onInteraction === undefined ? {} : { onInteraction }),
            ...(execution.onCheckpoint === undefined ? {} : { onCheckpoint: execution.onCheckpoint }),
            ...(execution.run?.checkpoint === undefined ? {} : { resumeCheckpoint: execution.run.checkpoint }),
          });
          providerReturned = true;
          signal?.throwIfAborted();
          document = generated.document;
          if (input.referenceScenario !== undefined && document.kind === "ui" && document.experience !== undefined) document.experience.brief.originalPrompt = input.intent;
          providerId = generated.providerId;
          progress = generated.progress;
          validatePrototypeArtifactDocument(document);
        } catch (error) {
          if (signal?.aborted) return rejection(499, "generation_cancelled", "Generation was cancelled before its draft was saved.");
          const failure = generationFailureDetails(providerReturned && !(error instanceof GenerationFailure) ? new GenerationFailure("generation_artifact_invalid") : error);
          return rejection(502, failure.code, failure.message, failure.diagnostic);
        }
        if (document.prototypeId !== ids.prototypeId || document.kind === "blank") {
          const failure = generationFailureDetails(new GenerationFailure("generation_artifact_invalid"));
          return rejection(502, failure.code, failure.message);
        }
        if (variantBase !== undefined && variantBase.document.kind !== document.kind) {
          return rejection(409, "generation_variant_kind_conflict", "Variant output kind does not match its immutable base revision.");
        }
        await execution.onCheckpoint?.({
          ...(execution.run?.checkpoint ?? { version: 1 as const, tasks: [] }),
          providerId, prototypeId: ids.prototypeId, document, completedDocument: document,
          progress: progress ?? execution.run?.progress ?? { steps: [], sources: [] },
        });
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
      snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) return rejection(404, "workspace_not_found", "Project workspace was not found.");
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
        if (signal?.aborted) return rejection(499, "generation_cancelled", "Generation was cancelled before its draft was saved.");
        const result = await execution.commitDraft({
          ...(request.artifactCapabilities === undefined ? {} : { newArtifactCapabilities: request.artifactCapabilities }),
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
            ...(input.referenceScenario === undefined ? {} : { referenceScenario: input.referenceScenario }),
            ...(progress === undefined ? {} : { progress }),
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
            intent: input.intent,
            kind: input.kind,
            scope: input.scope,
            createdAt: revision.createdAt,
          },
          drafts: [draftBody(ids.generationId, artifact, revision, placement)],
        },
      };
      });
    }

    const generationMatch = /^\/generations\/([^/]+)(\/drafts)?$/.exec(suffix);
    if (request.method === "GET" && generationMatch !== null) {
      const generationId = decodePathSegment(generationMatch[1]);
      const savedRun = generationId === undefined ? undefined : await products.generationRuns?.get(generationScope, generationId);
      if (savedRun !== undefined && generationMatch[2] === undefined) {
        return { statusCode: 200, body: { schemaVersion: 1, generation: generationRunView(savedRun, config.actorId) } };
      }
      if (savedRun?.status === "completed" && generationMatch[2] === "/drafts" && isNativeGenerationKind(savedRun.request["kind"])) {
        // Recovery returns the immutable generation receipt, even after subsequent edits.
        const saved = await products.readNativeGeneration?.(savedRun.generationId, savedRun.actorId);
        if (saved?.revision !== undefined && saved.placement !== null && saved.placement !== undefined) return { statusCode: 200, body: { schemaVersion: 1,
          drafts: [{ generationId, artifact: saved.artifact, revision: saved.revision, placement: prototypePlacement(saved.placement) }] } };
      }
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
                provider: referenceScenarioOf(revision.document) === undefined ? generationProvider.id : "reference-example",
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
      const unsupportedBase = experienceWriteRejection(revision.document, requested.document, requested.uiExperienceVersion);
      if (unsupportedBase !== undefined) return unsupportedBase;
      let revisionToWrite = revision;
      if (artifact.currentRevisionId !== revision.revisionId) {
        const currentRevision = await products.getRevision(artifact.currentRevisionId);
        const unsupported = currentRevision?.artifactId === artifact.artifactId ? experienceWriteRejection(currentRevision.document, requested.document, requested.uiExperienceVersion) : undefined;
        if (unsupported !== undefined) return unsupported;
        if (
          currentRevision === undefined
          || currentRevision.artifactId !== artifact.artifactId
          || (requested.document !== undefined && !documentMatchesRevision(requested.document, currentRevision))
        ) {
          return rejection(409, "draft_save_conflict", "Draft has a newer revision and must be reloaded before saving.");
        }
        revisionToWrite = currentRevision;
      }
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [revision.document, revisionToWrite.document, ...(requested.document === undefined ? [] : [requested.document])]);
      if (incompatible !== undefined) return incompatible;
      const written = await writeEditedDraft(products, config, identity, projectId, artifact, revisionToWrite, requested.document, requested.placement, requested.uiExperienceVersion);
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
      const unsupportedBase = experienceWriteRejection(revision.document, requested.document, requested.uiExperienceVersion);
      if (unsupportedBase !== undefined) return unsupportedBase;
      let revisionToWrite = revision;
      if (artifact.currentRevisionId !== revision.revisionId) {
        const currentRevision = await products.getRevision(artifact.currentRevisionId);
        const unsupported = currentRevision?.artifactId === artifact.artifactId ? experienceWriteRejection(currentRevision.document, requested.document, requested.uiExperienceVersion) : undefined;
        if (unsupported !== undefined) return unsupported;
        if (
          currentRevision === undefined
          || currentRevision.artifactId !== artifact.artifactId
          || (requested.document !== undefined && !documentMatchesRevision(requested.document, currentRevision))
        ) {
          return rejection(409, "draft_keep_conflict", "Draft has a newer revision and must be reloaded before keeping.");
        }
        revisionToWrite = currentRevision;
      }
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [revision.document, revisionToWrite.document, ...(requested.document === undefined ? [] : [requested.document])]);
      if (incompatible !== undefined) return incompatible;
      const written = await writeEditedDraft(products, config, identity, projectId, artifact, revisionToWrite, requested.document, requested.placement, requested.uiExperienceVersion);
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
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [revision.document], snapshot);
      if (incompatible !== undefined) return incompatible;
      const elementIds = Object.values(snapshot.document.elements)
        .filter((element) => (element.type === "ui" || element.type === "diagram") && element.artifactId === artifact.artifactId)
        .map((element) => element.id);
      if (elementIds.length === 0 && artifact.deletedAt === undefined) return rejection(404, "draft_not_found", "Draft was not found on this Canvas.");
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

    const restoreMatch = /^\/artifacts\/([^/]+)\/revisions\/([^/]+)\/restore$/.exec(suffix);
    if (request.method === "POST" && restoreMatch !== null) {
      const artifactId = decodePathSegment(restoreMatch[1]);
      const sourceRevisionId = decodePathSegment(restoreMatch[2]);
      const input = artifactRestoreInput(request.body);
      if (artifactId === undefined || sourceRevisionId === undefined || input === undefined) {
        return rejection(400, "invalid_artifact_restore", "Restore requires one expected current revision.");
      }
      const artifact = await products.getArtifact(artifactId);
      const sourceRevision = await products.getRevision(sourceRevisionId);
      if (
        artifact === undefined
        || sourceRevision === undefined
        || artifact.projectId !== projectId
        || sourceRevision.projectId !== projectId
        || sourceRevision.artifactId !== artifact.artifactId
      ) return rejection(404, "artifact_revision_not_found", "Restore source revision was not found.");
      if (artifact.deletedAt !== undefined) {
        return rejection(409, "artifact_restore_deleted", "A discarded artifact cannot be restored on the Canvas.");
      }
      if (artifact.currentRevisionId === sourceRevision.revisionId) {
        return rejection(409, "artifact_restore_source_is_current", "The selected revision is already current.");
      }

      const expectedRevision = await products.getRevision(input.expectedCurrentRevisionId);
      if (
        expectedRevision === undefined
        || expectedRevision.projectId !== projectId
        || expectedRevision.artifactId !== artifact.artifactId
      ) return rejection(409, "artifact_restore_conflict", "The artifact head changed before Restore.");
      const restoreKey = digest(`${artifact.artifactId}\0${expectedRevision.revisionId}\0${sourceRevision.revisionId}\0restore`);
      const restoredRevisionId = `revision:${restoreKey}:${expectedRevision.revisionNumber + 1}`;
      let restoredArtifact = artifact;
      let restoredRevision: PrototypeArtifactRevisionRecord | undefined;
      let replayed = false;
      if (artifact.currentRevisionId !== expectedRevision.revisionId) {
        const currentRevision = await products.getRevision(artifact.currentRevisionId);
        if (
          currentRevision !== undefined
          && currentRevision.revisionId === restoredRevisionId
          && currentRevision.artifactId === artifact.artifactId
          && currentRevision.projectId === projectId
          && currentRevision.revisionNumber === expectedRevision.revisionNumber + 1
          && currentRevision.parentRevisionId === expectedRevision.revisionId
          && currentRevision.restoredFromRevisionId === sourceRevision.revisionId
          && currentRevision.status === "kept"
          && currentRevision.contentHash === sourceRevision.contentHash
          && contentHash(currentRevision.document) === contentHash(sourceRevision.document)
        ) {
          restoredRevision = currentRevision;
          replayed = true;
        } else {
          return rejection(409, "artifact_restore_conflict", "The artifact head changed before Restore.");
        }
      }

      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== projectId) {
        return rejection(404, "workspace_not_found", "Project workspace was not found.");
      }
      const incompatible = await artifactWriteCompatibility(products, config, request.artifactCapabilities, [sourceRevision.document, expectedRevision.document], snapshot);
      if (incompatible !== undefined) return incompatible;
      const placedElements = Object.values(snapshot.document.elements)
        .filter((element): element is Extract<BoardElement, { type: "ui" | "diagram" }> =>
          (element.type === "ui" || element.type === "diagram") && element.artifactId === artifact.artifactId);
      if (placedElements.length === 0) {
        return rejection(409, "artifact_restore_not_placed", "Restore requires an artifact placed on this Canvas.");
      }
      const expectedPinnedRevisionId = replayed ? restoredRevisionId : expectedRevision.revisionId;
      if (placedElements.some((element) => element.artifactRevisionId !== expectedPinnedRevisionId)) {
        return rejection(409, "artifact_restore_conflict", "Canvas placements changed before Restore.");
      }

      if (!replayed) {
        const createdAt = identity.now();
        restoredRevision = {
          revisionId: restoredRevisionId,
          artifactId: artifact.artifactId,
          projectId,
          revisionNumber: expectedRevision.revisionNumber + 1,
          parentRevisionId: expectedRevision.revisionId,
          restoredFromRevisionId: sourceRevision.revisionId,
          ...(expectedRevision.variant === undefined ? {} : { variant: structuredClone(expectedRevision.variant) }),
          status: "kept",
          document: structuredClone(sourceRevision.document),
          contentHash: sourceRevision.contentHash,
          createdBy: config.actorId ?? "human-demo",
          createdAt,
        };
        restoredArtifact = { ...artifact, currentRevisionId: restoredRevisionId };
        const operations: BoardOperation[] = placedElements.map((element, index) => ({
          operationId: `operation:${restoreKey}:${index + 1}:restore`,
          schemaVersion: 1,
          type: "replaceArtifactRevision",
          elementId: element.id,
          artifactId: artifact.artifactId,
          artifactRevisionId: restoredRevisionId,
        }));
        let result: ApplyCommandResult | undefined;
        try {
          result = await products.commitDraftSave({
            revision: {
              artifact: restoredArtifact,
              revision: restoredRevision,
              expectedBaseRevisionId: expectedRevision.revisionId,
            },
            board: {
              command: {
                commandId: `command:${restoreKey}:restore`,
                boardId: config.boardId,
                requestedIntent: `Restore artifact revision ${sourceRevision.revisionNumber}`,
                idempotencyKey: `artifact-restore:${restoreKey}`,
                baseBoardRevision: snapshot.boardSequence,
                preconditions: [{ entityType: "board", entityId: config.boardId, expectedRevision: snapshot.boardSequence }],
                operations,
                clientTimestamp: createdAt,
              },
              context: {
                tenantId: config.tenantId ?? "tenant-demo",
                actor: { actorId: config.actorId ?? "human-demo", actorType: "human" },
                transactionId: `transaction:${restoreKey}:restore`,
                acceptedAt: createdAt,
                snapshotId: `snapshot:${restoreKey}:restore`,
                outboxEventId: `outbox:${restoreKey}:restore`,
                correlationId: restoredRevisionId,
                source: "human",
              },
            },
          });
        } catch (error) {
          if (typeof error === "object" && error !== null && "code" in error && error.code === "conflicting_record") {
            return rejection(409, "artifact_restore_conflict", "The artifact head changed before Restore.");
          }
          throw error;
        }
        if (result?.status === "conflict") {
          return rejection(409, "artifact_restore_conflict", "Restore could not repin every Canvas placement.", result.rejection);
        }
      }

      const latest = await products.getLatestBoardSnapshot(config.boardId);
      if (latest === undefined || latest.document.projectId !== projectId || restoredRevision === undefined) {
        return rejection(500, "workspace_state_unavailable", "Restored workspace metadata could not be recovered.");
      }
      return {
        statusCode: 200,
        body: {
          ...await buildWorkspaceProjection(products, latest, projectId, config.boardId, config.actorId, config.tenantId),
          artifact: restoredArtifact,
          revision: restoredRevision,
          revisions: await products.listArtifactRevisions(artifact.artifactId),
          replayed,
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
      const snapshot = await products.getLatestBoardSnapshot(config.boardId);
      if (snapshot === undefined || !Object.values(snapshot.document.elements).some((element) =>
        (element.type === "ui" || element.type === "diagram") && element.artifactId === artifact.artifactId)) {
        return rejection(404, "artifact_not_found", "Prototype was not found on this Canvas.");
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

    const exportMatch = /^\/artifacts\/([^/]+)\/revisions\/([^/]+)\/export\.(svg|png|html|zip|pdf|pptx|docx|xlsx)$/.exec(suffix);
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
      if (format === "html" || format === "zip") {
        if (revision.document.kind !== "ui" && revision.document.kind !== "html") {
          return rejection(422, "artifact_not_exportable", "Only App revisions support HTML and source ZIP export.");
        }
        let deliverable;
        try {
          deliverable = buildUiDeliverable(revision);
        } catch {
          return rejection(422, "artifact_not_exportable", "The UI Prototype revision could not be built safely.");
        }
        const file = deliverable[format];
        const contentSecurityPolicy = format === "html"
          ? revision.document.kind === "html"
            ? `${HTML_APP_CSP}; frame-ancestors 'self'; sandbox allow-scripts allow-forms`
            : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts"
          : "default-src 'none'; sandbox";
        return {
          statusCode: 200,
          body: file.bytes,
          headers: {
            "cache-control": "private, no-store",
            "content-type": file.mediaType,
            "content-disposition": `${format === "html" ? "inline" : "attachment"}; filename="${file.filename}"`,
            "content-security-policy": contentSecurityPolicy,
            "cross-origin-resource-policy": "same-origin",
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
            "x-canvas-builder-version": deliverable.builderVersion,
            "x-canvas-content-hash": file.contentHash,
            "x-canvas-source-content-hash": deliverable.sourceContentHash,
            "x-canvas-size-bytes": String(file.bytes.length),
          },
        };
      }
      if (format === "pptx") {
        if (revision.document.kind !== "ui") {
          return rejection(422, "artifact_not_exportable", "Only UI Prototype revisions support editable PPTX export.");
        }
        try {
          const presentation = buildUiPresentation(revision);
          return {
            statusCode: 200,
            body: presentation.bytes,
            headers: {
              "cache-control": "private, no-store",
              "content-type": presentation.mediaType,
              "content-disposition": `attachment; filename="${presentation.filename}"`,
              "content-security-policy": "default-src 'none'; sandbox",
              "cross-origin-resource-policy": "same-origin",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
              "x-canvas-builder-version": presentation.builderVersion,
              "x-canvas-content-hash": presentation.contentHash,
              "x-canvas-source-content-hash": presentation.sourceContentHash,
              "x-canvas-size-bytes": String(presentation.bytes.length),
              "x-canvas-page-count": String(presentation.pageCount),
              "x-canvas-width-px": String(presentation.slideWidthPx),
              "x-canvas-height-px": String(presentation.slideHeightPx),
            },
          };
        } catch {
          return rejection(422, "artifact_not_exportable", "The UI Prototype revision could not be built as an editable presentation safely.");
        }
      }
      if (format === "docx") {
        if (revision.document.kind !== "ui") {
          return rejection(422, "artifact_not_exportable", "Only UI Prototype revisions support editable DOCX export.");
        }
        try {
          const document = buildUiDocument(revision);
          return {
            statusCode: 200,
            body: document.bytes,
            headers: {
              "cache-control": "private, no-store",
              "content-type": document.mediaType,
              "content-disposition": `attachment; filename="${document.filename}"`,
              "content-security-policy": "default-src 'none'; sandbox",
              "cross-origin-resource-policy": "same-origin",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
              "x-canvas-builder-version": document.builderVersion,
              "x-canvas-content-hash": document.contentHash,
              "x-canvas-source-content-hash": document.sourceContentHash,
              "x-canvas-size-bytes": String(document.bytes.length),
              "x-canvas-source-page-count": String(document.sourcePageCount),
              "x-canvas-width-px": String(document.canvasWidthPx),
              "x-canvas-height-px": String(document.canvasHeightPx),
            },
          };
        } catch {
          return rejection(422, "artifact_not_exportable", "The UI Prototype revision could not be built as an editable document safely.");
        }
      }
      if (format === "xlsx") {
        if (revision.document.kind !== "ui") {
          return rejection(422, "artifact_not_exportable", "Only UI Prototype revisions support editable XLSX export.");
        }
        try {
          const workbook = buildUiWorkbook(revision);
          return {
            statusCode: 200,
            body: workbook.bytes,
            headers: {
              "cache-control": "private, no-store",
              "content-type": workbook.mediaType,
              "content-disposition": `attachment; filename="${workbook.filename}"`,
              "content-security-policy": "default-src 'none'; sandbox",
              "cross-origin-resource-policy": "same-origin",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
              "x-canvas-builder-version": workbook.builderVersion,
              "x-canvas-content-hash": workbook.contentHash,
              "x-canvas-source-content-hash": workbook.sourceContentHash,
              "x-canvas-size-bytes": String(workbook.bytes.length),
              "x-canvas-source-page-count": String(workbook.sourcePageCount),
              "x-canvas-worksheet-count": String(workbook.worksheetCount),
              "x-canvas-width-px": String(workbook.canvasWidthPx),
              "x-canvas-height-px": String(workbook.canvasHeightPx),
            },
          };
        } catch {
          return rejection(422, "artifact_not_exportable", "The UI Prototype revision could not be built as an editable workbook safely.");
        }
      }
      if ((format === "png" || format === "pdf") && (revision.document.kind === "ui" || revision.document.kind === "html")) {
        if (uiRenderer === undefined) {
          return rejection(503, "ui_renderer_unavailable", "Rendered UI export requires the isolated Browser runner.");
        }
        try {
          const renderDocument = buildUiRenderDocument(revision);
          const rendered = await uiRenderer.render({
            renderId: `ui-render:${revision.revisionId}:${format}`,
            format,
            document: renderDocument,
          });
          return {
            statusCode: 200,
            body: rendered.bytes,
            headers: {
              "cache-control": "private, no-store",
              "content-type": rendered.mediaType,
              "content-disposition": `attachment; filename="${renderDocument.filenameBase}.${format}"`,
              "content-security-policy": "default-src 'none'; sandbox",
              "cross-origin-resource-policy": "same-origin",
              "referrer-policy": "no-referrer",
              "x-content-type-options": "nosniff",
              "x-canvas-builder-version": rendered.rendererVersion,
              "x-canvas-content-hash": rendered.contentHash,
              "x-canvas-source-content-hash": `sha256:${revision.contentHash.replace(/^sha256:/u, "")}`,
              "x-canvas-render-document-hash": renderDocument.htmlContentHash,
              "x-canvas-size-bytes": String(rendered.bytes.length),
              "x-canvas-page-count": String(rendered.pageCount),
              "x-canvas-width-px": String(rendered.widthPx),
              "x-canvas-height-px": String(rendered.heightPx),
            },
          };
        } catch {
          return rejection(422, "artifact_render_failed", "The UI Prototype revision could not be rendered safely.");
        }
      }
      if (format === "pdf") {
        return rejection(422, "artifact_not_exportable", "Only UI Prototype revisions support PDF export.");
      }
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
      if (uiRenderer === undefined) return rejection(503, "diagram_renderer_unavailable", "Diagram PNG export requires the isolated Browser runner.");
      try {
        const png = await diagramToPng(revision.document, uiRenderer, signal);
        return {
          statusCode: 200,
          body: { schemaVersion: 1, format, filename, dataUrl: `data:image/png;base64,${png.toString("base64")}` },
        };
      } catch {
        return rejection(422, "diagram_render_failed", "The Diagram revision could not be rendered safely.");
      }
    }

    return rejection(501, "workspace_route_not_available", "This product workspace route is not available yet.");
  };
}
