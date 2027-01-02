import { diagramSvgNodeShape, getDeviceFrame, isDiagramEdgeDashed } from "@societas/prototype-artifacts/light";
import {
  canvasLightDiagramNodeStyle,
  countSelectableObjects,
  createPlaceholder,
  generationPlaceholderForKind,
  generationStatusForPhase,
  generationProgressFields,
  mergeGenerationPages,
  normalizeWorkspaceSnapshot,
  isHtmlPrototype,
  isHistoricalPrototype,
  isLegacyPrototype,
  prototypeSize,
  type CanvasTool,
  type CanvasFrame,
  type ConversationEntry,
  type CustomOutput,
  type DiagramType,
  type EntryPreset,
  type GenerationProgressUpdate,
  type Point,
  type PromptScope,
  type Prototype,
  type PrototypeKind,
  type Size,
  type UiNode,
  type UiNodeEdit,
  type UiPage,
  type Viewport,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotInput,
} from "./model";
import { nextClientId } from "./client-id";
import { generationCompletion } from "./generation-completion";
import { desktopSessionSnapshot } from "./desktop-session-snapshot";
import { localSnapshotEquals, mergeLocalSnapshots } from "../../../desktop/src/shared/local-snapshot-merge";

export interface SelectionState {
  prototypeId?: string;
  pageId?: string;
  nodeIds: string[];
}

interface PrototypeHistorySnapshot {
  prototypes: Prototype[];
  prototypeIds: string[];
  label: string;
}

interface DraftSaveInFlight {
  prototypeId: string;
  editSequence: number;
  target: PrototypeMutationTarget;
}

export interface PrototypeMutationTarget {
  sessionId: string;
  projectId?: string;
  boardId?: string;
  prototypeId: string;
  artifactId: string;
  baseRevisionId?: string;
  editSequence: number;
}

export function prototypeMutationTarget(state: Pick<WorkspaceState, "sessionId" | "projectId" | "boardId" | "editSequenceByPrototype">, prototype: Prototype): PrototypeMutationTarget {
  return { sessionId: state.sessionId, projectId: state.projectId, boardId: state.boardId, prototypeId: prototype.id, artifactId: prototype.artifactId, baseRevisionId: prototype.artifactRevisionId, editSequence: state.editSequenceByPrototype[prototype.id] ?? 0 };
}

function sameMutationTarget(left: PrototypeMutationTarget | undefined, right: PrototypeMutationTarget): boolean {
  return left !== undefined && left.sessionId === right.sessionId && left.projectId === right.projectId && left.boardId === right.boardId
    && left.prototypeId === right.prototypeId && left.artifactId === right.artifactId && left.baseRevisionId === right.baseRevisionId && left.editSequence === right.editSequence;
}

function matchesMutationTarget(state: WorkspaceState, target: PrototypeMutationTarget): boolean {
  const prototype = state.prototypes.find((candidate) => candidate.id === target.prototypeId);
  return state.sessionId === target.sessionId && state.projectId === target.projectId && state.boardId === target.boardId
    && prototype?.artifactId === target.artifactId && prototype?.artifactRevisionId === target.baseRevisionId;
}

export interface WorkspaceState {
  sessionId: string;
  stage: "entry" | "workspace";
  intent: string;
  preset?: EntryPreset;
  customOutput?: CustomOutput;
  customWidth: number;
  customHeight: number;
  customDiagramType: DiagramType;
  projectId?: string;
  boardId?: string;
  boardRevision?: number;
  contextRevisionId?: string;
  projectName: string;
  prototypes: Prototype[];
  frames: CanvasFrame[];
  conversations: ConversationEntry[];
  selection: SelectionState;
  focusedPrototypeId?: string;
  focusRequestId: number;
  tool: CanvasTool;
  promptScope: PromptScope;
  viewport: Viewport;
  previewPrototypeId?: string;
  syncStatus: "saved" | "saving" | "local" | "offline" | "error";
  desktopSaveMessage?: string;
  pendingSavePrototypeIds: string[];
  editSequenceByPrototype: Record<string, number>;
  saveInFlight?: DraftSaveInFlight;
  saveErrorPrototypeIds: string[];
  hasLocalOnlyChanges: boolean;
  busyGenerationIds: string[];
  past: PrototypeHistorySnapshot[];
  future: PrototypeHistorySnapshot[];
  history: Array<{ id: string; label: string; createdAt: string }>;
}

export type UiNodeEditPayload = UiNodeEdit & { options?: UiNode["options"] };

export type WorkspaceAction =
  | { type: "setIntent"; value: string }
  | { type: "setPreset"; preset: EntryPreset }
  | { type: "setCustomOutput"; output: CustomOutput }
  | { type: "setCustomSize"; width?: number; height?: number }
  | { type: "setCustomDiagramType"; diagramType: WorkspaceState["customDiagramType"] }
  | { type: "sessionLoaded"; snapshot: WorkspaceSnapshotInput }
  | { type: "newSession" }
  | { type: "openSession" }
  | { type: "returnHome" }
  | { type: "enterWorkspace"; placeholderId: string; anchor: Point; kind?: PrototypeKind | DiagramType }
  | { type: "canvasCreated"; placeholderId: string; projectId: string; boardId: string }
  | { type: "workspaceLoaded"; placeholderId: string; snapshot: WorkspaceSnapshot }
  | { type: "homeSubmissionObserved"; placeholderId: string; snapshot: WorkspaceSnapshot }
  | { type: "workspaceReconciled"; snapshot: WorkspaceSnapshot; basePrototypes?: Prototype[]; expectedSessionId?: string; clearHistory?: boolean;
      newPlacement?: { prototypeId: string; focus: boolean; selectionAtStart: SelectionState } }
  | { type: "desktopSnapshotSaved"; snapshot: WorkspaceSnapshot; baseSnapshot: WorkspaceSnapshot; expectedSessionId: string; completedPlaceholderId?: string }
  | { type: "desktopSaveFailed"; message: string; expectedSessionId: string }
  | { type: "artifactRevisionsReconciled"; snapshot: WorkspaceSnapshot; basePrototypes: Prototype[]; response: ConversationEntry }
  | { type: "workspaceFailed"; placeholderId: string; message: string }
  | { type: "setTool"; tool: CanvasTool }
  | { type: "setPromptScope"; scope: PromptScope }
  | { type: "setViewport"; viewport: Viewport }
  | { type: "selectPrototype"; prototypeId?: string }
  | { type: "focusPrototype"; prototypeId?: string }
  | { type: "setActivePage"; prototypeId: string; pageId: string }
  | { type: "selectNode"; prototypeId: string; pageId?: string; nodeId: string; additive: boolean }
  | { type: "clearNodeSelection" }
  | { type: "movePrototype"; prototypeId: string; x: number; y: number }
  | { type: "moveNode"; prototypeId: string; pageId?: string; nodeId: string; x: number; y: number }
  | { type: "generationStarted"; placeholderId: string; anchor: Point; label: string; size?: Size; kind?: PrototypeKind | DiagramType; retainedSubmission?: boolean; retryHomeOnBoard?: string }
  | { type: "generationSubmissionsListed"; sessionId: string; unconfirmedIds: string[] }
  | { type: "generationSubmissionObserved"; sessionId: string; placeholderId: string; snapshot: WorkspaceSnapshot; basePrototypes: Prototype[];
      open?: { generationId: string; selectionAtStart: SelectionState } }
  | { type: "generationResumed"; placeholderId: string; mode?: "manual" }
  | { type: "generationProgressed"; placeholderId: string; phase: GenerationProgressUpdate }
  | { type: "generationResolved"; placeholderId: string; prototype: Prototype; prompt: ConversationEntry; response: ConversationEntry; boardId?: string; boardRevision?: number; contextRevisionId?: string }
  | { type: "artifactEditResolved"; placeholderId: string; prototype: Prototype; basePrototype: Prototype; prompt: ConversationEntry; response: ConversationEntry }
  | { type: "generationFailed"; placeholderId: string; message: string }
  | { type: "conversationAdded"; entry: ConversationEntry }
  | { type: "keepSelected"; target: PrototypeMutationTarget; artifactRevisionId?: string; version?: number }
  | { type: "revertSelected"; target: PrototypeMutationTarget }
  | { type: "prototypeMutationFailed"; target: PrototypeMutationTarget }
  | { type: "saveDraftStarted"; prototypeId: string; editSequence: number; target: PrototypeMutationTarget }
  | { type: "saveDraftResolved"; prototypeId: string; editSequence: number; target: PrototypeMutationTarget; prototype: Prototype; boardId?: string; boardRevision?: number; contextRevisionId?: string }
  | { type: "saveDraftFailed"; prototypeId: string; editSequence: number; target: PrototypeMutationTarget }
  | { type: "updateSelectedNode"; fields: UiNodeEditPayload }
  | { type: "updateNode"; prototypeId: string; pageId?: string; nodeId: string; fields: UiNodeEditPayload }
  | { type: "updateUiExperience"; prototypeId: string; experience: NonNullable<Extract<Prototype, { kind: "web" }>["experience"]> }
  | { type: "updateHtmlSource"; prototypeId: string; html: NonNullable<Extract<Prototype, { kind: "web" }>["html"]> }
  | { type: "resizeHtmlViewport"; prototypeId: string; viewport: Size }
  | { type: "setDeviceFrame"; prototypeId: string; deviceFrame?: string }
  | { type: "addNode"; node: UiNode }
  | { type: "duplicateSelection"; idSuffix: string }
  | { type: "deleteSelection" }
  | { type: "alignSelection" }
  | { type: "distributeSelection" }
  | { type: "groupSelection"; groupId: string }
  | { type: "ungroupSelection" }
  | { type: "connectSelection"; edgeId: string }
  | { type: "togglePrototypeLock" }
  | { type: "renamePrototype"; value: string }
  | { type: "updateDiagramNode"; nodeId: string; label?: string; fill?: string }
  | { type: "updateDiagramEdge"; edgeId: string; label?: string; kind?: "association" | "flow" | "message" | "dependency" }
  | { type: "openPreview"; prototypeId: string }
  | { type: "closePreview" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "setProjectName"; value: string }
  | { type: "setSyncStatus"; status: WorkspaceState["syncStatus"] };

const DEFAULT_VIEWPORT: Viewport = { x: 180, y: 110, zoom: 0.72 };
const PROTOTYPE_GAP = 96;
const PROTOTYPE_CHROME_HEIGHT = 42;
export const AUTOMATIC_LAYOUT_MAX_ROW_WIDTH = 5_200;

interface PrototypeBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function boundsFor(prototype: Prototype): PrototypeBounds {
  const size = prototypeSize(prototype);
  return {
    left: prototype.x,
    top: prototype.y,
    right: prototype.x + size.width,
    bottom: prototype.y + size.height + PROTOTYPE_CHROME_HEIGHT,
  };
}

function overlaps(left: PrototypeBounds, right: PrototypeBounds): boolean {
  return left.left < right.right + PROTOTYPE_GAP
    && left.right + PROTOTYPE_GAP > right.left
    && left.top < right.bottom + PROTOTYPE_GAP
    && left.bottom + PROTOTYPE_GAP > right.top;
}

const SPATIAL_ROW_BAND = 1_024;

interface SpatialBoundsIndex {
  occupied: PrototypeBounds[];
  byRow: Map<number, PrototypeBounds[]>;
  maxBottom: number;
}

function createSpatialBoundsIndex(): SpatialBoundsIndex {
  return { occupied: [], byRow: new Map(), maxBottom: -Infinity };
}

function addSpatialBounds(index: SpatialBoundsIndex, bounds: PrototypeBounds): void {
  index.occupied.push(bounds);
  if (bounds.bottom > index.maxBottom) index.maxBottom = bounds.bottom;
  const startRow = Math.floor((bounds.top - PROTOTYPE_GAP) / SPATIAL_ROW_BAND);
  const endRow = Math.floor((bounds.bottom + PROTOTYPE_GAP) / SPATIAL_ROW_BAND);
  for (let row = startRow; row <= endRow; row += 1) {
    let bucket = index.byRow.get(row);
    if (bucket === undefined) {
      bucket = [];
      index.byRow.set(row, bucket);
    }
    bucket.push(bounds);
  }
}

function findFirstOverlapInIndex(index: SpatialBoundsIndex, candidate: PrototypeBounds): PrototypeBounds | undefined {
  const startRow = Math.floor(candidate.top / SPATIAL_ROW_BAND);
  const endRow = Math.floor(candidate.bottom / SPATIAL_ROW_BAND);
  if (startRow === endRow) {
    const bucket = index.byRow.get(startRow);
    if (bucket === undefined) return undefined;
    for (let i = 0; i < bucket.length; i += 1) {
      const bounds = bucket[i]!;
      if (overlaps(candidate, bounds)) return bounds;
    }
    return undefined;
  }
  // Multi-row candidates are rare; preserve exact first-occupied-order collision semantics.
  let earliest: PrototypeBounds | undefined;
  let earliestIndex = Infinity;
  const indexLookup = new Map<PrototypeBounds, number>();
  for (let row = startRow; row <= endRow; row += 1) {
    const bucket = index.byRow.get(row);
    if (bucket === undefined) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      const bounds = bucket[i]!;
      if (!overlaps(candidate, bounds)) continue;
      let order = indexLookup.get(bounds);
      if (order === undefined) {
        order = index.occupied.indexOf(bounds);
        indexLookup.set(bounds, order);
      }
      if (order < earliestIndex) {
        earliestIndex = order;
        earliest = bounds;
      }
    }
  }
  return earliest;
}

function nextAnchorWithIndex(index: SpatialBoundsIndex, preferred: Point, size: Size): Point {
  let x = preferred.x;
  let y = preferred.y;
  const count = index.occupied.length;
  const height = size.height + PROTOTYPE_CHROME_HEIGHT;
  const wrap = () => {
    x = 0;
    const nextRowTop = count === 0 ? preferred.y : index.maxBottom + PROTOTYPE_GAP;
    if (nextRowTop > y) y = nextRowTop;
  };

  if (size.width <= AUTOMATIC_LAYOUT_MAX_ROW_WIDTH && x >= 0 && x + size.width > AUTOMATIC_LAYOUT_MAX_ROW_WIDTH) wrap();

  const candidate: PrototypeBounds = { left: x, top: y, right: x + size.width, bottom: y + height };
  for (let attempt = 0; attempt <= count; attempt += 1) {
    candidate.left = x;
    candidate.top = y;
    candidate.right = x + size.width;
    candidate.bottom = y + height;
    const collision = findFirstOverlapInIndex(index, candidate);
    if (collision === undefined) return { x, y };
    x = collision.right + PROTOTYPE_GAP;
    if (size.width <= AUTOMATIC_LAYOUT_MAX_ROW_WIDTH && x >= 0 && x + size.width > AUTOMATIC_LAYOUT_MAX_ROW_WIDTH) wrap();
  }

  return { x, y };
}

export function nextAutomaticPrototypeAnchor(prototypes: Prototype[], preferred: Point, size: Size): Point {
  const index = createSpatialBoundsIndex();
  for (let i = 0; i < prototypes.length; i += 1) addSpatialBounds(index, boundsFor(prototypes[i]!));
  return nextAnchorWithIndex(index, preferred, size);
}

function placeWithoutOverlaps(prototypes: Prototype[]): Prototype[] {
  const index = createSpatialBoundsIndex();
  let previous: Prototype | undefined;
  let previousWidth = 0;
  return prototypes.map((prototype) => {
    const size = prototypeSize(prototype);
    const preferred = prototype.x >= 0
      && size.width <= AUTOMATIC_LAYOUT_MAX_ROW_WIDTH
      && prototype.x + size.width > AUTOMATIC_LAYOUT_MAX_ROW_WIDTH
      && previous !== undefined
      ? {
          x: previous.x + previousWidth + PROTOTYPE_GAP,
          y: previous.y,
        }
      : prototype;
    const anchor = nextAnchorWithIndex(index, preferred, size);
    const positioned = anchor.x === prototype.x && anchor.y === prototype.y ? prototype : { ...prototype, ...anchor };
    addSpatialBounds(index, {
      left: positioned.x,
      top: positioned.y,
      right: positioned.x + size.width,
      bottom: positioned.y + size.height + PROTOTYPE_CHROME_HEIGHT,
    });
    previous = positioned;
    previousWidth = size.width;
    return positioned;
  });
}

function placeWorkspacePrototypes(prototypes: Prototype[]): Prototype[] {
  const rootPrototypes = prototypes.filter((prototype) => prototype.frameId === undefined && prototype.boardElementId === undefined);
  if (rootPrototypes.length === 0) return prototypes;
  const root = new Map(placeWithoutOverlaps(rootPrototypes).map((prototype) => [prototype.id, prototype]));
  return prototypes.map((prototype) => root.get(prototype.id) ?? prototype);
}

export function createInitialWorkspaceState(input?: WorkspaceSnapshotInput): WorkspaceState {
  const snapshot = input === undefined ? undefined : normalizeWorkspaceSnapshot(input);
  const prototypes = placeWorkspacePrototypes(snapshot?.prototypes ?? []);
  const selected = prototypes[0];
  return withComputedSyncStatus({
    sessionId: nextClientId("workspace-session"),
    stage: snapshot === undefined ? "entry" : "workspace",
    intent: snapshot?.intent ?? "",
    preset: undefined,
    customOutput: "software-diagram",
    customWidth: 1200,
    customHeight: 800,
    customDiagramType: "architecture",
    projectId: snapshot?.projectId,
    boardId: snapshot?.boardId,
    boardRevision: snapshot?.boardRevision,
    contextRevisionId: snapshot?.contextRevisionId,
    projectName: snapshot?.projectName ?? "Untitled project",
    prototypes,
    frames: structuredClone(snapshot?.frames ?? []),
    conversations: snapshot?.conversations ?? [],
    selection: selected === undefined ? { nodeIds: [] } : { prototypeId: selected.id, nodeIds: [] },
    focusedPrototypeId: undefined,
    focusRequestId: 0,
    tool: "select",
    promptScope: "canvas",
    viewport: DEFAULT_VIEWPORT,
    previewPrototypeId: undefined,
    syncStatus: "saved",
    pendingSavePrototypeIds: [],
    editSequenceByPrototype: {},
    saveInFlight: undefined,
    saveErrorPrototypeIds: [],
    hasLocalOnlyChanges: false,
    busyGenerationIds: [],
    past: [],
    future: [],
    history: [],
  });
}

function stripGenerationPages(prototype: Prototype): Prototype {
  if (prototype.generationPages === undefined) return prototype;
  const snapshot = { ...prototype };
  delete snapshot.generationPages;
  return snapshot;
}

function historyPrototypes(prototypes: Prototype[]): Prototype[] {
  // Structural sharing: prototypes in state are treated as immutable, so only strip
  // transient generationPages when present without deep-cloning all N prototypes.
  let copied: Prototype[] | undefined;
  for (let i = 0; i < prototypes.length; i += 1) {
    const prototype = prototypes[i]!;
    if (prototype.generationPages !== undefined) {
      if (copied === undefined) copied = prototypes.slice();
      copied[i] = stripGenerationPages(prototype);
    }
  }
  return copied ?? prototypes.slice();
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) if (!deepEqual(left[i], right[i])) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keysA = Object.keys(a);
  let definedA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i]!;
    const valA = a[key];
    if (valA === undefined) continue;
    definedA += 1;
    if (!deepEqual(valA, b[key])) return false;
  }
  const keysB = Object.keys(b);
  let definedB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    if (b[keysB[i]!] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}

function restoreHistoryPrototypes(snapshot: PrototypeHistorySnapshot, current: Prototype[]): Prototype[] {
  const targets = new Set(snapshot.prototypeIds);
  const historicalById = new Map<string, Prototype>();
  for (let i = 0; i < snapshot.prototypes.length; i += 1) {
    const p = snapshot.prototypes[i]!;
    if (targets.has(p.id)) historicalById.set(p.id, p);
  }
  const latestById = new Map<string, Prototype>();
  for (let i = 0; i < current.length; i += 1) {
    const p = current[i]!;
    latestById.set(p.id, p);
  }
  const restore = (historical: Prototype): Prototype => {
    const latest = latestById.get(historical.id);
    const hasGenerating = latest?.status === "generating" || latest?.status === "failed";
    const hasDurable = latest?.artifactRevisionId !== undefined;
    if (!hasGenerating && !hasDurable) return historical;
    const prototype: Prototype = { ...historical };
    if (hasGenerating && latest !== undefined) Object.assign(prototype, {
      status: latest.status,
      generationLabel: latest.generationLabel,
      generationProgress: latest.generationProgress,
      generationSteps: latest.generationSteps,
      generationSources: latest.generationSources,
      generationWarnings: latest.generationWarnings,
      generationTools: latest.generationTools,
      generationActivity: latest.generationActivity,
      generationStartedAt: latest.generationStartedAt,
      generationUpdatedAt: latest.generationUpdatedAt,
      generationPages: latest.generationPages,
    });
    if (!hasDurable || latest === undefined) return prototype;
    // Only this history action's targets restore content against their current durable revisions.
    return {
      ...prototype,
      artifactRevisionId: latest.artifactRevisionId,
      artifactHeadRevisionId: latest.artifactHeadRevisionId,
      elementRevision: latest.elementRevision,
      artifactCreatedAt: latest.artifactCreatedAt,
      artifactUpdatedAt: latest.artifactUpdatedAt,
      version: latest.version,
      status: latest.status,
    };
  };
  const restored: Prototype[] = [];
  for (let i = 0; i < current.length; i += 1) {
    const prototype = current[i]!;
    if (!targets.has(prototype.id)) {
      restored.push(prototype);
      continue;
    }
    const historical = historicalById.get(prototype.id);
    if (historical !== undefined) restored.push(restore(historical));
  }
  for (let index = 0; index < snapshot.prototypes.length; index += 1) {
    const prototype = snapshot.prototypes[index]!;
    if (targets.has(prototype.id) && !latestById.has(prototype.id)) {
      restored.splice(Math.min(index, restored.length), 0, restore(prototype));
    }
  }
  return restored;
}

export function canReloadFailedInitialGeneration(state: WorkspaceState): boolean {
  // Recovery polling can populate the empty Board's revision before navigation.
  // Only transient failures can be discarded; durable previews and edits stay protected.
  return state.boardId !== undefined
    && state.busyGenerationIds.length === 0
    && !state.hasLocalOnlyChanges
    && state.pendingSavePrototypeIds.length === 0
    && state.saveInFlight === undefined
    && state.saveErrorPrototypeIds.length === 0
    && state.frames.length === 0
    && state.prototypes.length > 0
    && state.prototypes.every((prototype) => prototype.status === "failed"
      && prototype.artifactRevisionId === undefined
      && prototype.boardElementId === undefined
      && prototype.generationRecovery === undefined);
}

function computedSyncStatus(state: WorkspaceState): WorkspaceState["syncStatus"] {
  if (state.saveErrorPrototypeIds.length > 0) return "error";
  if (state.saveInFlight !== undefined) return "saving";
  if (
    state.pendingSavePrototypeIds.length > 0
    || state.hasLocalOnlyChanges
    || state.prototypes.some((prototype) => prototype.generationRecovery === undefined && prototype.retainedSubmissionId !== prototype.id && (prototype.artifactRevisionId === undefined || prototype.artifactRevisionId.startsWith("development:")) && prototype.status !== "generating")
  ) return "local";
  return "saved";
}

function withComputedSyncStatus(state: WorkspaceState): WorkspaceState {
  return { ...state, syncStatus: computedSyncStatus(state) };
}

function queueDraftSaves(state: WorkspaceState, prototypeIds: string[]): WorkspaceState {
  const durableIds = prototypeIds.filter((prototypeId) =>
    state.prototypes.some((prototype) => prototype.id === prototypeId && prototype.artifactRevisionId !== undefined));
  if (durableIds.length === 0) return withComputedSyncStatus(state);
  const editSequenceByPrototype = { ...state.editSequenceByPrototype };
  for (const prototypeId of durableIds) {
    editSequenceByPrototype[prototypeId] = (editSequenceByPrototype[prototypeId] ?? 0) + 1;
  }
  return withComputedSyncStatus({
    ...state,
    pendingSavePrototypeIds: [...new Set([...state.pendingSavePrototypeIds, ...durableIds])],
    editSequenceByPrototype,
    saveErrorPrototypeIds: state.saveErrorPrototypeIds.filter((prototypeId) => !durableIds.includes(prototypeId)),
  });
}

function record(
  state: WorkspaceState,
  prototypes: Prototype[],
  label: string,
  prototypeIdsToSave: string[] = [],
  localOnlyChange = false,
  explicitChangedIds?: string[],
): WorkspaceState {
  let prototypeIds: string[];
  if (explicitChangedIds !== undefined) {
    prototypeIds = explicitChangedIds;
  } else {
    const beforeById = new Map<string, Prototype>();
    for (let i = 0; i < state.prototypes.length; i += 1) {
      const p = state.prototypes[i]!;
      beforeById.set(p.id, p);
    }
    const afterById = new Map<string, Prototype>();
    for (let i = 0; i < prototypes.length; i += 1) {
      const p = prototypes[i]!;
      afterById.set(p.id, p);
    }
    prototypeIds = [];
    for (const [id, before] of beforeById) {
      const after = afterById.get(id);
      if (before !== after && (after === undefined || !deepEqual(before, after))) prototypeIds.push(id);
    }
    for (const [id] of afterById) {
      if (!beforeById.has(id)) prototypeIds.push(id);
    }
  }
  let pendingSavePrototypeIds = state.pendingSavePrototypeIds;
  let saveInFlight = state.saveInFlight;
  if (pendingSavePrototypeIds.length > 0 || saveInFlight !== undefined) {
    const presentIds = new Set<string>();
    for (let i = 0; i < prototypes.length; i += 1) presentIds.add(prototypes[i]!.id);
    if (pendingSavePrototypeIds.length > 0) {
      pendingSavePrototypeIds = pendingSavePrototypeIds.filter((prototypeId) => presentIds.has(prototypeId));
    }
    if (saveInFlight !== undefined && !presentIds.has(saveInFlight.prototypeId)) {
      saveInFlight = undefined;
    }
  }
  const now = Date.now();
  const past = state.past.length >= 40 ? state.past.slice(-39) : state.past.slice();
  past.push({ prototypes: historyPrototypes(state.prototypes), prototypeIds, label });
  const history = [{ id: `${now}:${state.history.length}`, label, createdAt: new Date(now).toISOString() }, ...state.history];
  if (history.length > 80) history.length = 80;
  const next: WorkspaceState = {
    ...state,
    prototypes,
    pendingSavePrototypeIds,
    saveInFlight,
    hasLocalOnlyChanges: state.hasLocalOnlyChanges || localOnlyChange,
    past,
    future: [],
    history,
  };
  return queueDraftSaves(next, prototypeIdsToSave);
}

function updatePrototype(state: WorkspaceState, prototypeId: string, mutate: (prototype: Prototype) => void, label: string): WorkspaceState {
  const prototypeIndex = state.prototypes.findIndex((item) => item.id === prototypeId);
  const original = state.prototypes[prototypeIndex];
  if (original === undefined || !isLegacyPrototype(original)) return state;
  const prototype = structuredClone(original);
  mutate(prototype);
  if (deepEqual(prototype, original)) return state;
  const prototypes = state.prototypes.slice();
  prototypes[prototypeIndex] = prototype;
  return record(state, prototypes, label, [prototypeId], false, [prototypeId]);
}

function applyUiNodeEdit(node: UiNode, fields: UiNodeEditPayload): void {
  const fillChanged = fields.fill !== undefined && (fields.fill !== node.fill || (node.presentation?.background !== undefined && node.presentation.background !== fields.fill));
  const colorChanged = fields.color !== undefined && (fields.color !== node.color || (node.presentation?.color !== undefined && node.presentation.color !== fields.color));
  const incomingPresentation = fields.presentation === undefined ? undefined : structuredClone(fields.presentation);
  const incomingOptions = fields.options === undefined ? undefined : structuredClone(fields.options);
  const restFields = { ...fields };
  delete restFields.presentation;
  delete restFields.options;
  Object.assign(node, restFields);
  if (incomingPresentation !== undefined) {
    node.presentation = incomingPresentation;
  }
  if (incomingOptions !== undefined) {
    node.options = incomingOptions;
  }
  if (fields.inputType !== undefined && fields.inputType !== "select" && fields.options === undefined) {
    delete node.options;
  } else if (fields.inputType === "select" && (node.options === undefined || node.options.length === 0)) {
    node.options = [{ value: "option-1", label: "Option 1" }];
  }
  if (fields.action !== undefined) delete node.targetPageId;
  else if (fields.targetPageId !== undefined) delete node.action;
  const fontSizeChanged = fields.fontSize !== undefined && (fields.fontSize !== node.fontSize || (node.presentation?.fontSize !== undefined && node.presentation.fontSize !== fields.fontSize));
  if (fillChanged) node.fillAuthored = true;
  if (colorChanged) node.colorAuthored = true;
  const needsPresentationSync = (node.presentation !== undefined && (fillChanged || colorChanged || fontSizeChanged))
    || (node.kind !== "text" && fontSizeChanged)
    || ((node.kind === "component" || node.kind === "container" || node.controlType === "input") && (fillChanged || colorChanged));
  // A direct property edit detaches only that property from its design token.
  if (needsPresentationSync) {
    node.presentation = { ...node.presentation,
      ...(!fillChanged || fields.fill === undefined ? {} : { background: fields.fill }),
      ...(!colorChanged || fields.color === undefined ? {} : { color: fields.color }),
      ...(!fontSizeChanged || fields.fontSize === undefined ? {} : { fontSize: fields.fontSize }),
    };
  }
  if (incomingPresentation?.background !== undefined && fields.fill === undefined) {
    node.fill = incomingPresentation.background;
    if (node.kind === "container") node.fillAuthored = true;
  }
  if (incomingPresentation?.color !== undefined && fields.color === undefined) {
    node.color = incomingPresentation.color;
    if (node.kind === "text") node.colorAuthored = true;
  }
  if (incomingPresentation?.fontSize !== undefined && fields.fontSize === undefined) {
    node.fontSize = incomingPresentation.fontSize;
  }
}

function selectedPrototype(state: WorkspaceState): Prototype | undefined {
  return state.prototypes.find((prototype) => prototype.id === state.selection.prototypeId);
}

function selectedPageId(state: WorkspaceState, prototype: Prototype): string | undefined {
  if (prototype.kind !== "mobile" && prototype.kind !== "web") return undefined;
  return state.selection.pageId ?? prototype.activePageId;
}

function subtreeIds(nodes: UiNode[], initialIds: Iterable<string>): Set<string> {
  const ids = new Set(initialIds);
  const childrenByParent = new Map<string, string[]>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.parentId === undefined) continue;
    let list = childrenByParent.get(node.parentId);
    if (list === undefined) {
      list = [];
      childrenByParent.set(node.parentId, list);
    }
    list.push(node.id);
  }
  const queue = [...ids];
  let head = 0;
  while (head < queue.length) {
    const parentId = queue[head++]!;
    const children = childrenByParent.get(parentId);
    if (children === undefined) continue;
    for (let i = 0; i < children.length; i += 1) {
      const childId = children[i]!;
      if (!ids.has(childId)) {
        ids.add(childId);
        queue.push(childId);
      }
    }
  }
  return ids;
}

function attachToRoot(page: { rootNodeIds?: string[]; nodes: UiNode[] }, node: UiNode): UiNode {
  const explicitRoot = page.rootNodeIds
    ?.map((id) => page.nodes.find((item) => item.id === id))
    .find((item) => item?.kind === "container");
  const root = explicitRoot ?? page.nodes.find((item) => item.parentId === undefined && item.kind === "container");
  if (root === undefined || root.kind !== "container") {
    if (page.rootNodeIds !== undefined && !page.rootNodeIds.includes(node.id)) {
      page.rootNodeIds.push(node.id);
    }
    return node;
  }
  root.childIds = [...new Set([...(root.childIds ?? []), node.id])];
  return { ...node, parentId: root.id };
}

function mutateSelectedUiNodes(
  state: WorkspaceState,
  mutate: (nodes: UiNode[], selectedIds: Set<string>, page?: UiPage) => void,
  label: string,
): WorkspaceState {
  const prototypeId = state.selection.prototypeId;
  if (prototypeId === undefined || state.selection.nodeIds.length === 0) return state;
  return updatePrototype(state, prototypeId, (prototype) => {
    if (prototype.kind === "mobile" || prototype.kind === "web") {
      const page = prototype.pages.find((item) => item.id === selectedPageId(state, prototype));
      if (page !== undefined) mutate(page.nodes, new Set(state.selection.nodeIds), page);
    } else if (prototype.kind === "blank") {
      mutate(prototype.nodes, new Set(state.selection.nodeIds));
    }
  }, label);
}

function completedGeneration(prototype: Prototype | undefined, pending: Prototype | undefined): Prototype | undefined {
  if (prototype === undefined) return undefined;
  const completed = { ...prototype };
  delete completed.generationPages;
  delete completed.generationRecovery;
  delete completed.retainedSubmissionId;
  delete completed.placeholderKind;
  const steps = prototype.generationSteps ?? pending?.generationSteps;
  const sources = prototype.generationSources ?? pending?.generationSources;
  const warnings = prototype.generationWarnings ?? pending?.generationWarnings;
  const completion = generationCompletion({ steps: steps ?? [], warnings });
  return {
    ...completed,
    ...(pending?.generationPlaceholderId === undefined ? {} : { generationPlaceholderId: pending.generationPlaceholderId }),
    ...(steps === undefined ? {} : {
      generationSteps: structuredClone(steps),
      generationSources: structuredClone(sources ?? []),
      ...(warnings === undefined ? {} : { generationWarnings: structuredClone(warnings) }),
      ...((prototype.generationTools ?? pending?.generationTools) === undefined ? {} : { generationTools: structuredClone(prototype.generationTools ?? pending?.generationTools) }),
      generationProgress: completion.kind === "manual" ? prototype.generationProgress ?? 0
        : completion.kind === "incomplete" || completion.kind === "stopped" ? generationProgressFields({ steps, sources: sources ?? [], warnings }).generationProgress : 100,
      generationLabel: completion.label,
    }),
  };
}

const LOCAL_EDIT_IGNORED_KEYS = new Set(["x", "y", "locked", "frameId", "bookmarked", "activePageId"]);
const WORKSPACE_CONTENT_IGNORED_KEYS = new Set(["activePageId"]);

function structuralEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null || typeof left !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!structuralEqual(left[i], right[i])) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  let leftDefined = 0;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    if (leftObj[key] === undefined) continue;
    leftDefined += 1;
    if (!structuralEqual(leftObj[key], rightObj[key])) return false;
  }
  let rightDefined = 0;
  for (let i = 0; i < rightKeys.length; i += 1) {
    if (rightObj[rightKeys[i]!] !== undefined) rightDefined += 1;
  }
  return leftDefined === rightDefined;
}

function prototypesEqualIgnoring(left: Prototype | undefined, right: Prototype | undefined, ignored: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const leftObj = left as unknown as Record<string, unknown>;
  const rightObj = right as unknown as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  let leftCount = 0;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    if (ignored.has(key) || leftObj[key] === undefined) continue;
    leftCount += 1;
    if (!structuralEqual(leftObj[key], rightObj[key])) return false;
  }
  let rightCount = 0;
  for (let i = 0; i < rightKeys.length; i += 1) {
    const key = rightKeys[i]!;
    if (!ignored.has(key) && rightObj[key] !== undefined) rightCount += 1;
  }
  return leftCount === rightCount;
}

function reconcileWorkspace(state: WorkspaceState, snapshot: WorkspaceSnapshot, basePrototypes?: Prototype[]): WorkspaceState {
  const bases = new Map((basePrototypes ?? state.prototypes).map((prototype) => [prototype.id, prototype]));
  const current = new Map(state.prototypes.map((prototype) => [prototype.id, prototype]));
  const currentOrder = new Map(state.prototypes.map((prototype, index) => [prototype.id, index]));
  const deletedIds = new Set([...bases.keys()].filter((id) => !current.has(id)));
  const incoming = new Map(snapshot.prototypes.map((prototype) => [prototype.id, prototype]));
  const recoveredIds = new Set(snapshot.prototypes.flatMap((prototype) => prototype.generationPlaceholderId === undefined ? [] : [prototype.generationPlaceholderId]));
  const busySet = state.busyGenerationIds.length === 0 ? undefined : new Set(state.busyGenerationIds);
  const pendingSaveSet = state.pendingSavePrototypeIds.length === 0 ? undefined : new Set(state.pendingSavePrototypeIds);
  const saveErrorSet = state.saveErrorPrototypeIds.length === 0 ? undefined : new Set(state.saveErrorPrototypeIds);
  const preserved = new Map(state.prototypes.filter((prototype) => {
    if (busySet?.has(prototype.id) === true) return true;
    if (recoveredIds.has(prototype.id)) return false;
    if (prototype.generationRecovery !== undefined) return true;
    return prototype.status === "failed"
      || prototype.artifactRevisionId === undefined
      || prototype.artifactRevisionId.startsWith("development:")
      || (basePrototypes !== undefined && (
        !bases.has(prototype.id)
        || !prototypesEqualIgnoring(prototype, bases.get(prototype.id), WORKSPACE_CONTENT_IGNORED_KEYS)
        || pendingSaveSet?.has(prototype.id) === true
        || state.saveInFlight?.prototypeId === prototype.id
        || saveErrorSet?.has(prototype.id) === true
      ));
  }).map((prototype) => [prototype.id, prototype]));
  // The response may predate a generation or edit completed while the request was running.
  const prototypes = placeWorkspacePrototypes([
    ...[...incoming.values()].filter((prototype) => !deletedIds.has(prototype.id)).map((prototype) => {
      const local = current.get(prototype.id);
      return preserved.get(prototype.id) ?? (local !== undefined && (local.kind === "web" || local.kind === "mobile") && (prototype.kind === "web" || prototype.kind === "mobile") && prototype.pages.some((page) => page.id === local.activePageId)
        ? { ...prototype, activePageId: local.activePageId } : prototype);
    }),
    ...[...preserved.values()].filter((prototype) => !incoming.has(prototype.id)),
  ].sort((left, right) => (currentOrder.get(left.id) ?? current.size) - (currentOrder.get(right.id) ?? current.size)));
  const missingPlacement = (id: string | undefined) => id !== undefined && !prototypes.some((prototype) => prototype.id === id);
  const existingConversationIds = new Set(state.conversations.map((entry) => entry.id));
  const mergedConversations = snapshot.conversations.some((entry) => !existingConversationIds.has(entry.id))
    ? [...state.conversations, ...snapshot.conversations.filter((entry) => !existingConversationIds.has(entry.id))]
    : state.conversations;
  return withComputedSyncStatus({
    ...state,
    projectId: snapshot.projectId,
    boardId: snapshot.boardId,
    boardRevision: snapshot.boardRevision,
    contextRevisionId: snapshot.contextRevisionId,
    projectName: snapshot.projectName,
    prototypes,
    frames: structuredClone(snapshot.frames ?? []),
    conversations: mergedConversations,
    // A refresh must not redirect a pending edit or a repeated remove click to another placement.
    selection: missingPlacement(state.selection.prototypeId) ? { nodeIds: [] } : state.selection,
    focusedPrototypeId: missingPlacement(state.focusedPrototypeId) ? undefined : state.focusedPrototypeId,
    pendingSavePrototypeIds: state.pendingSavePrototypeIds.filter((id) => preserved.has(id)),
    editSequenceByPrototype: Object.fromEntries(Object.entries(state.editSequenceByPrototype).filter(([id]) => preserved.has(id))),
    saveInFlight: state.saveInFlight !== undefined && preserved.has(state.saveInFlight.prototypeId) ? state.saveInFlight : undefined,
    saveErrorPrototypeIds: state.saveErrorPrototypeIds.filter((id) => preserved.has(id)),
    hasLocalOnlyChanges: state.hasLocalOnlyChanges && (preserved.size > 0 || deletedIds.size > 0),
  });
}

function withFocusedPrototype(state: WorkspaceState, prototypeId?: string): WorkspaceState {
  return {
    ...state,
    focusedPrototypeId: prototypeId,
    focusRequestId: state.focusRequestId + 1,
    selection: prototypeId === undefined ? state.selection : { prototypeId, nodeIds: [] },
  };
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  if ("snapshot" in action) action = { ...action, snapshot: normalizeWorkspaceSnapshot(action.snapshot) };
  switch (action.type) {
    case "setIntent": return { ...state, intent: action.value };
    case "setPreset": return { ...state, preset: action.preset };
    case "setCustomOutput": return { ...state, customOutput: action.output };
    case "setCustomSize": return {
      ...state,
      customWidth: action.width ?? state.customWidth,
      customHeight: action.height ?? state.customHeight,
    };
    case "setCustomDiagramType": return { ...state, customDiagramType: action.diagramType };
    case "newSession": return createInitialWorkspaceState();
    case "sessionLoaded": {
      if (state.stage !== "entry") return state;
      const snapshot = action.snapshot as WorkspaceSnapshot;
      const prototypes = placeWorkspacePrototypes(snapshot.prototypes);
      let selected: Prototype | undefined;
      let bestSelectableCount = -1;
      for (let i = 0; i < prototypes.length; i += 1) {
        const candidate = prototypes[i]!;
        const count = countSelectableObjects([candidate]);
        if (selected === undefined || count > bestSelectableCount) {
          selected = candidate;
          bestSelectableCount = count;
        }
      }
      return withComputedSyncStatus({
        ...state,
        sessionId: nextClientId("workspace-session"),
        past: [],
        future: [],
        history: [],
        projectId: action.snapshot.projectId,
        boardId: action.snapshot.boardId,
        boardRevision: action.snapshot.boardRevision,
        contextRevisionId: action.snapshot.contextRevisionId,
        projectName: action.snapshot.projectName,
        intent: action.snapshot.intent,
        prototypes,
        frames: structuredClone(action.snapshot.frames ?? []),
        conversations: action.snapshot.conversations,
        selection: selected === undefined ? { nodeIds: [] } : { prototypeId: selected.id, nodeIds: [] },
        pendingSavePrototypeIds: [],
        editSequenceByPrototype: {},
        saveInFlight: undefined,
        saveErrorPrototypeIds: [],
        hasLocalOnlyChanges: false,
        busyGenerationIds: [],
      });
    }
    case "openSession": return { ...state, stage: "workspace", focusedPrototypeId: state.selection.prototypeId };
    case "returnHome": return {
      ...state,
      stage: "entry",
      focusedPrototypeId: undefined,
      previewPrototypeId: undefined,
      selection: state.prototypes[0] === undefined ? { nodeIds: [] } : { prototypeId: state.prototypes[0].id, nodeIds: [] },
    };
    case "enterWorkspace": {
      const targetKind = action.kind ?? "diagram";
      const presentation = generationPlaceholderForKind(targetKind, state.intent);
      const placeholder = createPlaceholder(action.placeholderId, action.anchor, presentation.label, presentation.size, targetKind);
      return withComputedSyncStatus({
        ...state,
        stage: "workspace",
        sessionId: nextClientId("workspace-session"),
        projectId: undefined,
        boardId: undefined,
        boardRevision: undefined,
        contextRevisionId: undefined,
        past: [],
        future: [],
        history: [],
        projectName: state.intent.trim().slice(0, 42) || "Untitled project",
        prototypes: [placeholder],
        frames: [],
        conversations: [],
        selection: { prototypeId: placeholder.id, nodeIds: [] },
        pendingSavePrototypeIds: [],
        editSequenceByPrototype: {},
        saveInFlight: undefined,
        saveErrorPrototypeIds: [],
        hasLocalOnlyChanges: false,
        busyGenerationIds: [placeholder.id],
      });
    }
    case "canvasCreated": return state.busyGenerationIds.includes(action.placeholderId)
      ? { ...state, projectId: action.projectId, boardId: action.boardId }
      : state;
    case "workspaceLoaded": {
      if (!state.busyGenerationIds.includes(action.placeholderId)) return state;
      const pending = state.prototypes.find((prototype) => prototype.id === action.placeholderId);
      const completed = completedGeneration(action.snapshot.prototypes[0], pending);
      const prototypes = placeWorkspacePrototypes([
        ...state.prototypes.filter((prototype) => prototype.id !== action.placeholderId),
        ...action.snapshot.prototypes.map((prototype, index) => index === 0 ? completed ?? prototype : prototype),
      ]);
      const resolved = prototypes[0];
      return withComputedSyncStatus({
        ...state,
        stage: "workspace",
        intent: action.snapshot.intent,
        projectId: action.snapshot.projectId,
        boardId: action.snapshot.boardId,
        boardRevision: action.snapshot.boardRevision,
        contextRevisionId: action.snapshot.contextRevisionId,
        projectName: action.snapshot.projectName,
        prototypes,
        frames: structuredClone(action.snapshot.frames ?? []),
        conversations: action.snapshot.conversations.map((entry) => entry.role === "assistant" && completed?.generationSteps !== undefined
          ? { ...entry, generationProgress: { steps: completed.generationSteps, sources: completed.generationSources ?? [], ...(completed.generationTools === undefined ? {} : { tools: completed.generationTools }), ...(completed.generationWarnings === undefined ? {} : { warnings: completed.generationWarnings }) } } : entry),
        selection: resolved === undefined ? { nodeIds: [] } : { prototypeId: resolved.id, nodeIds: [] },
        focusedPrototypeId: resolved?.id,
        busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId),
        pendingSavePrototypeIds: [],
        editSequenceByPrototype: {},
        saveInFlight: undefined,
        saveErrorPrototypeIds: [],
        hasLocalOnlyChanges: false,
        history: [{ id: `${Date.now()}:create`, label: "Created first structured draft", createdAt: new Date().toISOString() }],
      });
    }
    case "homeSubmissionObserved": {
      if (!state.busyGenerationIds.includes(action.placeholderId)) return state;
      const prototypes = placeWorkspacePrototypes([
        ...state.prototypes.filter((prototype) => prototype.id !== action.placeholderId),
        ...action.snapshot.prototypes,
      ]);
      const resolved = prototypes.find((prototype) => prototype.generationPlaceholderId === action.placeholderId || prototype.id === action.placeholderId) ?? prototypes[0];
      return withComputedSyncStatus({
        ...state,
        stage: "workspace",
        intent: action.snapshot.intent,
        projectId: action.snapshot.projectId,
        boardId: action.snapshot.boardId,
        boardRevision: action.snapshot.boardRevision,
        contextRevisionId: action.snapshot.contextRevisionId,
        projectName: action.snapshot.projectName,
        prototypes,
        frames: structuredClone(action.snapshot.frames ?? []),
        conversations: action.snapshot.conversations,
        selection: resolved === undefined ? { nodeIds: [] } : { prototypeId: resolved.id, nodeIds: [] },
        focusedPrototypeId: resolved?.id,
        busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId),
        pendingSavePrototypeIds: [],
        editSequenceByPrototype: {},
        saveInFlight: undefined,
        saveErrorPrototypeIds: [],
        hasLocalOnlyChanges: false,
      });
    }
    case "desktopSaveFailed": return action.expectedSessionId === state.sessionId ? { ...state, syncStatus: "error", desktopSaveMessage: action.message } : state;
    case "desktopSnapshotSaved": {
      if (action.expectedSessionId !== state.sessionId || state.projectId !== action.snapshot.projectId) return state;
      try {
        const current = desktopSessionSnapshot(state, true);
        if (action.completedPlaceholderId !== undefined) current.prototypes = current.prototypes.filter(prototype => prototype.id !== action.completedPlaceholderId || prototype.artifactRevisionId !== undefined);
        const snapshot = mergeLocalSnapshots(action.baseSnapshot, current, action.snapshot);
        const prototypeIds = new Set(snapshot.prototypes.map(prototype => prototype.id));
        const saved = localSnapshotEquals(desktopSessionSnapshot({ ...state, ...snapshot }), action.snapshot);
        return { ...state, ...snapshot, frames: snapshot.frames ?? [], desktopSaveMessage: undefined,
          syncStatus: saved ? "saved" : "local", hasLocalOnlyChanges: !saved,
          busyGenerationIds: state.busyGenerationIds.filter(id => id !== action.completedPlaceholderId),
          selection: state.selection.prototypeId === undefined || prototypeIds.has(state.selection.prototypeId) ? state.selection : { nodeIds: [] },
          past: action.completedPlaceholderId === undefined ? state.past : [], future: action.completedPlaceholderId === undefined ? state.future : [],
        };
      } catch (error) {
        return { ...state, syncStatus: "error", desktopSaveMessage: error instanceof Error ? error.message : "本机修改与已保存画布冲突，当前内容仍保留。" };
      }
    }
    case "workspaceReconciled": {
      if (action.expectedSessionId !== undefined && action.expectedSessionId !== state.sessionId) return state;
      if (
        state.projectId !== action.snapshot.projectId
        || state.boardId !== action.snapshot.boardId
        || (state.boardRevision !== undefined && (action.snapshot.boardRevision ?? -1) < state.boardRevision)
      ) return state;
      let reconciled = reconcileWorkspace(state, action.snapshot, action.basePrototypes);
      const placed = action.newPlacement;
      if (placed !== undefined && state.selection === placed.selectionAtStart && reconciled.prototypes.some((prototype) => prototype.id === placed.prototypeId)) {
        reconciled = {
          ...reconciled,
          selection: { prototypeId: placed.prototypeId, nodeIds: [] },
          promptScope: "prototype",
          ...(placed.focus ? { focusedPrototypeId: placed.prototypeId } : {}),
        };
      }
      return action.clearHistory === true && reconciled.pendingSavePrototypeIds.length === 0 && reconciled.saveInFlight === undefined && !reconciled.hasLocalOnlyChanges ? { ...reconciled, past: [], future: [] } : reconciled;
    }
    case "artifactRevisionsReconciled": {
      if (
        state.projectId !== action.snapshot.projectId
        || state.boardId === undefined
        || state.boardId !== action.snapshot.boardId
        || (state.boardRevision !== undefined && (action.snapshot.boardRevision ?? -1) < state.boardRevision)
      ) return state;
      const bases = new Map(action.basePrototypes.filter((prototype) => prototype.boardElementId !== undefined).map((prototype) => [prototype.boardElementId, prototype]));
      if (!state.prototypes.some((prototype) => bases.get(prototype.boardElementId)?.id === prototype.id)) return state;
      const authoritative = new Map(action.snapshot.prototypes.map((prototype) => [prototype.boardElementId, prototype]));
      const conflictedIds: string[] = [];
      const prototypes = state.prototypes.map((current) => {
        const base = bases.get(current.boardElementId);
        if (base?.id !== current.id) return current;
        const revised = authoritative.get(current.boardElementId);
        if (
          revised?.id !== current.id
          || !prototypesEqualIgnoring(current, base, LOCAL_EDIT_IGNORED_KEYS)
          || state.pendingSavePrototypeIds.includes(current.id)
          || state.saveInFlight?.prototypeId === current.id
        ) {
          conflictedIds.push(current.id);
          return current;
        }
        return completedGeneration({
          ...revised,
          generationSources: revised.generationSources ?? current.generationSources,
          generationWarnings: revised.generationWarnings ?? current.generationWarnings,
          generationTools: revised.generationTools ?? current.generationTools,
          x: current.x,
          y: current.y,
          locked: current.locked,
          frameId: current.frameId,
          bookmarked: current.bookmarked,
          ...((current.kind === "mobile" || current.kind === "web") && (revised.kind === "mobile" || revised.kind === "web") && revised.pages.some((page) => page.id === current.activePageId) ? { activePageId: current.activePageId } : {}),
        }, current)!;
      });
      return withComputedSyncStatus({
        ...state,
        boardRevision: action.snapshot.boardRevision,
        contextRevisionId: action.snapshot.contextRevisionId,
        prototypes,
        saveErrorPrototypeIds: [...new Set([...state.saveErrorPrototypeIds, ...conflictedIds])],
        saveInFlight: state.saveInFlight !== undefined && conflictedIds.includes(state.saveInFlight.prototypeId) ? undefined : state.saveInFlight,
        conversations: [...state.conversations, conflictedIds.length === 0 ? action.response : {
          ...action.response,
          text: "The Candidate was applied, but this artifact could not be refreshed. Your local edits were kept; reload the latest artifact revision before continuing to edit.",
        }],
      });
    }
    case "workspaceFailed": return withComputedSyncStatus({
      ...state,
      prototypes: state.prototypes.map((prototype) => prototype.id === action.placeholderId
        ? {
          ...prototype,
          status: "failed",
          generationLabel: action.message,
          generationSteps: prototype.generationSteps?.map((step) => step.status === "active" ? { ...step, status: "failed" as const } : step),
        }
        : prototype),
      busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId),
    });
    case "setTool": return { ...state, tool: action.tool };
    case "setPromptScope": {
      const selected = selectedPrototype(state);
      const nextScope = isHtmlPrototype(selected) && (action.scope === "page" || action.scope === "selection")
        ? "prototype"
        : selected?.kind === "blank" && (action.scope === "page" || action.scope === "selection")
          ? "canvas"
          : selected?.kind === "diagram" && action.scope === "page"
            ? "prototype"
            : action.scope;
      return { ...state, promptScope: nextScope };
    }
    case "setViewport": return { ...state, viewport: action.viewport };
    case "selectPrototype": return {
      ...state,
      selection: action.prototypeId === undefined ? { nodeIds: [] } : { prototypeId: action.prototypeId, nodeIds: [] },
      promptScope: action.prototypeId === undefined ? "canvas" : "prototype",
    };
    case "focusPrototype": return withFocusedPrototype(state, action.prototypeId);
    case "setActivePage": return {
      ...state,
      prototypes: state.prototypes.map((prototype) =>
        prototype.id === action.prototypeId && (prototype.kind === "mobile" || prototype.kind === "web")
          ? { ...prototype, activePageId: action.pageId }
          : prototype),
    };
    case "selectNode": {
      const targetPrototype = state.prototypes.find((item) => item.id === action.prototypeId);
      const current = state.selection.prototypeId === action.prototypeId && action.additive ? state.selection.nodeIds : [];
      const selected = current.includes(action.nodeId)
        ? current.filter((id) => id !== action.nodeId)
        : [...current, action.nodeId];
      let nextPromptScope: PromptScope;
      if (targetPrototype?.kind === "blank") {
        nextPromptScope = state.promptScope === "canvas" || state.promptScope === "generate-here" ? state.promptScope : "canvas";
      } else if (targetPrototype?.kind === "diagram") {
        if (selected.length === 0) {
          nextPromptScope = "prototype";
        } else {
          const diagramNodeIds = new Set(targetPrototype.nodes.map((node) => node.id));
          nextPromptScope = selected.every((id) => diagramNodeIds.has(id)) ? "selection" : "prototype";
        }
      } else {
        nextPromptScope = selected.length === 0 ? "page" : "selection";
      }
      return {
        ...state,
        selection: { prototypeId: action.prototypeId, ...(action.pageId === undefined ? {} : { pageId: action.pageId }), nodeIds: selected },
        promptScope: nextPromptScope,
      };
    }
    case "clearNodeSelection": return { ...state, selection: { ...state.selection, nodeIds: [] } };
    case "movePrototype": {
      const prototypeIndex = state.prototypes.findIndex((item) => item.id === action.prototypeId);
      const original = state.prototypes[prototypeIndex];
      if (original === undefined || !isLegacyPrototype(original)) return state;
      if (original.x === action.x && original.y === action.y) return state;
      const prototypes = state.prototypes.slice();
      prototypes[prototypeIndex] = { ...original, x: action.x, y: action.y };
      return record(state, prototypes, "Moved prototype", [action.prototypeId], false, [action.prototypeId]);
    }
    case "moveNode": {
      const prototypeIndex = state.prototypes.findIndex((item) => item.id === action.prototypeId);
      const original = state.prototypes[prototypeIndex];
      if (original === undefined || !isLegacyPrototype(original)) return state;
      if (original.kind === "mobile" || original.kind === "web") {
        const pageIndex = original.pages.findIndex((item) => item.id === action.pageId);
        const page = original.pages[pageIndex];
        const node = page?.nodes.find((item) => item.id === action.nodeId);
        if (node === undefined || page === undefined) return state;
        const dx = action.x - node.x;
        const dy = action.y - node.y;
        if (dx === 0 && dy === 0) return state;
        const movedIds = subtreeIds(page.nodes, [node.id]);
        const nextNodes = page.nodes.map((item) => movedIds.has(item.id) ? { ...item, x: item.x + dx, y: item.y + dy } : item);
        const nextPages = original.pages.slice();
        nextPages[pageIndex] = { ...page, nodes: nextNodes };
        const prototypes = state.prototypes.slice();
        prototypes[prototypeIndex] = { ...original, pages: nextPages };
        return record(state, prototypes, "Moved node", [action.prototypeId], false, [action.prototypeId]);
      }
      if (original.kind === "diagram") {
        const nodeIndex = original.nodes.findIndex((item) => item.id === action.nodeId);
        const node = original.nodes[nodeIndex];
        if (node === undefined || (node.x === action.x && node.y === action.y)) return state;
        const nextNodes = original.nodes.slice();
        nextNodes[nodeIndex] = { ...node, x: action.x, y: action.y };
        const nextWidth = Math.max(original.width, Math.ceil(action.x + node.width + 48));
        const nextHeight = Math.max(original.height, Math.ceil(action.y + node.height + 48));
        const prototypes = state.prototypes.slice();
        prototypes[prototypeIndex] = { ...original, width: nextWidth, height: nextHeight, nodes: nextNodes };
        return record(state, prototypes, "Moved node", [action.prototypeId], false, [action.prototypeId]);
      }
      if (original.kind === "blank") {
        const nodeIndex = original.nodes.findIndex((item) => item.id === action.nodeId);
        const node = original.nodes[nodeIndex];
        if (node === undefined || (node.x === action.x && node.y === action.y)) return state;
        const nextNodes = original.nodes.slice();
        nextNodes[nodeIndex] = { ...node, x: action.x, y: action.y };
        const prototypes = state.prototypes.slice();
        prototypes[prototypeIndex] = { ...original, nodes: nextNodes };
        return record(state, prototypes, "Moved node", [action.prototypeId], false, [action.prototypeId]);
      }
      return state;
    }
    case "generationStarted": {
      const existing = state.prototypes.find(prototype => prototype.id === action.placeholderId);
      if (state.busyGenerationIds.includes(action.placeholderId)) return state;
      if (action.retryHomeOnBoard !== undefined) {
        if (action.retryHomeOnBoard !== state.boardId || existing !== undefined && !canReloadFailedInitialGeneration(state)) return state;
      } else if (existing !== undefined && (existing.retainedSubmissionId !== action.placeholderId || existing.artifactRevisionId !== undefined)) return state;
      const placeholder = createPlaceholder(action.placeholderId, action.anchor, action.label, action.size, action.kind);
      if (action.retainedSubmission) { placeholder.retainedSubmissionId = action.placeholderId; placeholder.generationPlaceholderId = action.placeholderId; }
      return withComputedSyncStatus({
        ...state,
        prototypes: existing === undefined ? [...state.prototypes, placeholder] : state.prototypes.map(prototype => prototype.id === action.placeholderId ? placeholder : prototype),
        selection: { prototypeId: placeholder.id, nodeIds: [] },
        busyGenerationIds: [...state.busyGenerationIds, placeholder.id],
      });
    }
    case "generationSubmissionsListed": {
      if (action.sessionId !== state.sessionId) return state;
      const retired = new Set(state.prototypes.filter(prototype =>
        prototype.retainedSubmissionId === prototype.id && prototype.status === "failed"
        && prototype.kind === "blank" && prototype.nodes.length === 0 && !prototype.generationPages?.length
        && prototype.artifactRevisionId === undefined && prototype.boardElementId === undefined
        && prototype.generationId === undefined && prototype.generationRecovery === undefined
        && !state.busyGenerationIds.includes(prototype.id) && !action.unconfirmedIds.includes(prototype.id)
      ).map(prototype => prototype.id));
      if (retired.size === 0) return state;
      const keep = (prototypes: Prototype[]) => prototypes.filter(prototype => !retired.has(prototype.id));
      const prune = (history: PrototypeHistorySnapshot[]) => history.flatMap(snapshot => {
        const prototypeIds = snapshot.prototypeIds.filter(id => !retired.has(id));
        return prototypeIds.length === 0 && snapshot.prototypeIds.length > 0 ? [] : [{ ...snapshot, prototypeIds, prototypes: keep(snapshot.prototypes) }];
      });
      const clearSelection = state.selection.prototypeId !== undefined && retired.has(state.selection.prototypeId);
      return {
        ...state, prototypes: keep(state.prototypes), past: prune(state.past), future: prune(state.future),
        selection: clearSelection ? { nodeIds: [] } : state.selection,
        promptScope: clearSelection && state.promptScope !== "generate-here" ? "canvas" : state.promptScope,
        focusedPrototypeId: state.focusedPrototypeId !== undefined && retired.has(state.focusedPrototypeId) ? undefined : state.focusedPrototypeId,
        previewPrototypeId: state.previewPrototypeId !== undefined && retired.has(state.previewPrototypeId) ? undefined : state.previewPrototypeId,
      };
    }
    case "generationSubmissionObserved": {
      // Recovery reads can finish after another generation or edit has advanced
      // the board. Apply the same revision fence as ordinary workspace reads.
      if (
        action.sessionId !== state.sessionId
        || action.snapshot.projectId !== state.projectId
        || action.snapshot.boardId !== state.boardId
        || (state.boardRevision !== undefined && (action.snapshot.boardRevision ?? -1) < state.boardRevision)
      ) return state;
      const reconciled = reconcileWorkspace({ ...state, busyGenerationIds: state.busyGenerationIds.filter(id => id !== action.placeholderId) }, action.snapshot, action.basePrototypes);
      const open = action.open;
      if (open !== undefined && state.selection === open.selectionAtStart) {
        const target = action.snapshot.prototypes.find(prototype => prototype.generationId === open.generationId);
        if (target !== undefined && reconciled.prototypes.some(prototype => prototype.id === target.id && prototype.generationId === open.generationId)) {
          const promptScope = state.promptScope === "page" || state.promptScope === "selection" ? target.kind === "blank" ? "canvas" : "prototype" : state.promptScope;
          return withFocusedPrototype({ ...reconciled, promptScope }, target.id);
        }
      }
      return reconciled;
    }
    case "generationResumed": {
      const prototype = state.prototypes.find((item) => item.id === action.placeholderId);
      if (!prototype?.generationRecovery?.canResume || state.busyGenerationIds.includes(action.placeholderId)) return state;
      return withComputedSyncStatus({
        ...state,
        prototypes: state.prototypes.map((item) => item.id === action.placeholderId ? {
          ...item, status: "generating", generationLabel: action.mode === "manual" ? "Opening the saved draft" : "Resuming from saved progress", generationUpdatedAt: Date.now(),
        } : item),
        busyGenerationIds: [...state.busyGenerationIds, action.placeholderId],
        selection: { prototypeId: action.placeholderId, nodeIds: [] },
      });
    }
    case "generationProgressed": return {
      ...state,
      prototypes: state.prototypes.map((prototype) => prototype.id === action.placeholderId && prototype.status === "generating"
        ? { ...prototype, generationUpdatedAt: Date.now(), ...(typeof action.phase !== "string" ? { ...generationProgressFields(action.phase), generationPages: mergeGenerationPages(prototype.generationPages, action.phase) }
          : prototype.generationSteps !== undefined ? {}
          : generationStatusForPhase(action.phase)) }
        : prototype),
    };
    case "generationResolved": {
      if (action.boardId !== undefined && state.boardId !== undefined && action.boardId !== state.boardId) return state;
      const pending = state.prototypes.find((prototype) => prototype.id === action.placeholderId);
      if (pending === undefined || !state.busyGenerationIds.includes(action.placeholderId)) return state;
      const staleBoardMetadata = action.boardRevision !== undefined && state.boardRevision !== undefined
        && action.boardRevision < state.boardRevision;
      const normalized = normalizeWorkspaceSnapshot({ projectId: state.projectId ?? "local", projectName: state.projectName, intent: state.intent, prototypes: [action.prototype], conversations: [] }).prototypes[0];
      const completed = completedGeneration(normalized, pending)!;
      const prototypes = placeWorkspacePrototypes(state.prototypes.filter((prototype) => prototype.id === action.placeholderId || prototype.id !== completed.id).map((prototype) => prototype.id === action.placeholderId ? completed : prototype));
      const prompt = { ...action.prompt, ...(completed.generationId === undefined ? {} : { id: `${completed.generationId}:prompt` }) };
      const response = { ...action.response, ...(completed.generationId === undefined ? {} : { id: `${completed.generationId}:result` }), ...(completed.generationSteps === undefined ? {} : { generationProgress: { steps: completed.generationSteps, sources: completed.generationSources ?? [], ...(completed.generationTools === undefined ? {} : { tools: completed.generationTools }), ...(completed.generationWarnings === undefined ? {} : { warnings: completed.generationWarnings }) } }) };
      return record({
        ...state,
        boardId: action.boardId ?? state.boardId,
        boardRevision: staleBoardMetadata ? state.boardRevision : action.boardRevision ?? state.boardRevision,
        contextRevisionId: staleBoardMetadata ? state.contextRevisionId : action.contextRevisionId ?? state.contextRevisionId,
        conversations: [...state.conversations.filter((entry) => entry.id !== response.id), ...(state.conversations.some((entry) => entry.id === prompt.id) ? [] : [prompt]), response],
        busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId),
        selection: pending.retainedSubmissionId === action.placeholderId && state.selection.prototypeId !== action.placeholderId
          ? state.selection : { prototypeId: completed.id, nodeIds: [] },
      }, prototypes, "Generated structured draft");
    }
    case "artifactEditResolved": {
      const current = state.prototypes.find((prototype) => prototype.id === action.basePrototype.id);
      const pending = state.prototypes.find((prototype) => prototype.id === action.placeholderId);
      if (pending === undefined || !state.busyGenerationIds.includes(action.placeholderId)) return state;
      const removePending = (prototypes: Prototype[]) => prototypes.filter((prototype) => prototype.id !== action.placeholderId);
      const baseState = { ...state, prototypes: removePending(state.prototypes), past: state.past.map((snapshot) => ({ ...snapshot, prototypes: removePending(snapshot.prototypes) })), future: state.future.map((snapshot) => ({ ...snapshot, prototypes: removePending(snapshot.prototypes) })), busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId) };
      if (current === undefined || action.prototype.id !== current.id || !prototypesEqualIgnoring(current, action.basePrototype, LOCAL_EDIT_IGNORED_KEYS)) {
        return withComputedSyncStatus({ ...baseState, selection: current === undefined ? { nodeIds: [] } : { prototypeId: current.id, nodeIds: [] }, conversations: [...state.conversations, action.prompt, { ...action.response, text: "This artifact changed while the edit was running. Submit the edit again using its latest content." }] });
      }
      const completed = completedGeneration({ ...action.prototype, x: current.x, y: current.y, locked: current.locked, frameId: current.frameId, bookmarked: current.bookmarked, ...((current.kind === "mobile" || current.kind === "web") && (action.prototype.kind === "mobile" || action.prototype.kind === "web") && action.prototype.pages.some((page) => page.id === current.activePageId) ? { activePageId: current.activePageId } : {}) }, pending)!;
      return record({
        ...baseState,
        conversations: [...state.conversations, action.prompt, { ...action.response, ...(completed.generationSteps === undefined ? {} : { generationProgress: { steps: completed.generationSteps, sources: completed.generationSources ?? [], ...(completed.generationTools === undefined ? {} : { tools: completed.generationTools }), ...(completed.generationWarnings === undefined ? {} : { warnings: completed.generationWarnings }) } }) }],
        selection: { prototypeId: completed.id, nodeIds: [] },
      }, baseState.prototypes.map((prototype) => prototype.id === completed.id ? completed : prototype), "Edited local draft", [], true);
    }
    case "generationFailed": return withComputedSyncStatus({
      ...state,
      prototypes: state.prototypes.map((prototype) => prototype.id === action.placeholderId
        ? {
          ...prototype,
          status: "failed",
          generationLabel: action.message,
          generationSteps: prototype.retainedSubmissionId === prototype.id ? prototype.generationSteps : prototype.generationSteps?.map((step) => step.status === "active" ? { ...step, status: "failed" as const } : step),
        }
        : prototype),
      busyGenerationIds: state.busyGenerationIds.filter((id) => id !== action.placeholderId),
    });
    case "conversationAdded": return state.conversations.some(entry => entry.id === action.entry.id)
      ? state : { ...state, conversations: [...state.conversations, action.entry] };
    case "keepSelected": {
      if (!matchesMutationTarget(state, action.target) || (state.editSequenceByPrototype[action.target.prototypeId] ?? 0) !== action.target.editSequence) return state;
      const prototypeId = action.target.prototypeId;
      const index = state.prototypes.findIndex((item) => item.id === prototypeId);
      const original = state.prototypes[index];
      if (original === undefined) return state;
      const prototypes = state.prototypes.slice();
      prototypes[index] = {
        ...original,
        status: "kept",
        ...(action.artifactRevisionId === undefined ? {} : { artifactRevisionId: action.artifactRevisionId }),
        ...(action.version === undefined ? {} : { version: action.version }),
      };
      return withComputedSyncStatus({
        ...state,
        prototypes,
        pendingSavePrototypeIds: state.pendingSavePrototypeIds.filter((id) => id !== prototypeId),
        saveErrorPrototypeIds: state.saveErrorPrototypeIds.filter((id) => id !== prototypeId),
        history: [{ id: `${Date.now()}:${state.history.length}`, label: "Kept draft", createdAt: new Date().toISOString() }, ...state.history].slice(0, 80),
      });
    }
    case "revertSelected": {
      if (!matchesMutationTarget(state, action.target) || (state.editSequenceByPrototype[action.target.prototypeId] ?? 0) !== action.target.editSequence) return state;
      const prototype = state.prototypes.find((candidate) => candidate.id === action.target.prototypeId);
      if (prototype === undefined || prototype.status !== "draft") return state;
      const prototypes = state.prototypes.filter((item) => item.id !== prototype.id);
      return withComputedSyncStatus({
        ...state,
        prototypes,
        selection: state.selection.prototypeId === prototype.id ? { nodeIds: [] } : state.selection,
        pendingSavePrototypeIds: state.pendingSavePrototypeIds.filter((id) => id !== prototype.id),
        saveErrorPrototypeIds: state.saveErrorPrototypeIds.filter((id) => id !== prototype.id),
        history: [{ id: `${Date.now()}:${state.history.length}`, label: "Reverted draft", createdAt: new Date().toISOString() }, ...state.history].slice(0, 80),
      });
    }
    case "prototypeMutationFailed": return matchesMutationTarget(state, action.target) ? { ...state, syncStatus: "error" } : state;
    case "saveDraftStarted": {
      if (
        !matchesMutationTarget(state, action.target) || action.target.prototypeId !== action.prototypeId
        ||
        state.saveInFlight !== undefined
        || !state.pendingSavePrototypeIds.includes(action.prototypeId)
        || state.editSequenceByPrototype[action.prototypeId] !== action.editSequence
      ) return state;
      return withComputedSyncStatus({
        ...state,
        saveInFlight: { prototypeId: action.prototypeId, editSequence: action.editSequence, target: action.target },
      });
    }
    case "saveDraftResolved": {
      if (
        !matchesMutationTarget(state, action.target)
        || action.prototype.id !== action.prototypeId || action.prototype.artifactId !== action.target.artifactId
        || !sameMutationTarget(state.saveInFlight?.target, action.target)
        ||
        state.saveInFlight?.prototypeId !== action.prototypeId
        || state.saveInFlight.editSequence !== action.editSequence
      ) return state;
      const prototypes = state.prototypes.map((prototype) => {
        if (prototype.id === action.prototypeId) {
          return {
            ...prototype,
            artifactRevisionId: action.prototype.artifactRevisionId,
            elementRevision: action.prototype.elementRevision === undefined ? prototype.elementRevision : Math.max(prototype.elementRevision ?? 0, action.prototype.elementRevision),
            artifactHeadRevisionId: action.prototype.artifactHeadRevisionId,
            artifactCreatedAt: action.prototype.artifactCreatedAt,
            artifactUpdatedAt: action.prototype.artifactUpdatedAt,
            version: action.prototype.version,
            status: action.prototype.status,
          };
        }
        if (action.prototype.artifactHeadRevisionId !== undefined && prototype.artifactId === action.target.artifactId) {
          return { ...prototype, artifactHeadRevisionId: action.prototype.artifactHeadRevisionId };
        }
        return prototype;
      });
      const hasNewerEdit = state.editSequenceByPrototype[action.prototypeId] !== action.editSequence;
      const staleBoardMetadata = (action.boardId === undefined || action.boardId === state.boardId)
        && action.boardRevision !== undefined && state.boardRevision !== undefined
        && action.boardRevision < state.boardRevision;
      return withComputedSyncStatus({
        ...state,
        boardId: action.boardId ?? state.boardId,
        boardRevision: staleBoardMetadata ? state.boardRevision : action.boardRevision ?? state.boardRevision,
        contextRevisionId: staleBoardMetadata ? state.contextRevisionId : action.contextRevisionId ?? state.contextRevisionId,
        prototypes,
        pendingSavePrototypeIds: hasNewerEdit
          ? state.pendingSavePrototypeIds
          : state.pendingSavePrototypeIds.filter((prototypeId) => prototypeId !== action.prototypeId),
        saveInFlight: undefined,
        saveErrorPrototypeIds: state.saveErrorPrototypeIds.filter((prototypeId) => prototypeId !== action.prototypeId),
      });
    }
    case "saveDraftFailed": {
      if (
        !matchesMutationTarget(state, action.target)
        || !sameMutationTarget(state.saveInFlight?.target, action.target)
        ||
        state.saveInFlight?.prototypeId !== action.prototypeId
        || state.saveInFlight.editSequence !== action.editSequence
      ) return state;
      return withComputedSyncStatus({
        ...state,
        saveInFlight: undefined,
        saveErrorPrototypeIds: [...new Set([...state.saveErrorPrototypeIds, action.prototypeId])],
      });
    }
    case "updateSelectedNode": return mutateSelectedUiNodes(state, (nodes, selectedIds) => {
      nodes.forEach((node) => { if (selectedIds.has(node.id)) applyUiNodeEdit(node, action.fields); });
    }, "Edited selection");
    case "updateNode": {
      const prototypeIndex = state.prototypes.findIndex((item) => item.id === action.prototypeId);
      const original = state.prototypes[prototypeIndex];
      if (original === undefined || !isLegacyPrototype(original)) return state;
      if (original.kind === "mobile" || original.kind === "web") {
        const pageIndex = original.pages.findIndex((item) => item.id === action.pageId);
        const page = original.pages[pageIndex];
        if (page === undefined) return state;
        const nodeIndex = page.nodes.findIndex((item) => item.id === action.nodeId);
        const originalNode = page.nodes[nodeIndex];
        if (originalNode === undefined) return state;
        const editedNode = structuredClone(originalNode);
        applyUiNodeEdit(editedNode, action.fields);
        if (deepEqual(editedNode, originalNode)) return state;
        const nextNodes = page.nodes.slice();
        nextNodes[nodeIndex] = editedNode;
        const nextPages = original.pages.slice();
        nextPages[pageIndex] = { ...page, nodes: nextNodes };
        const prototypes = state.prototypes.slice();
        prototypes[prototypeIndex] = { ...original, pages: nextPages };
        return record(state, prototypes, "Edited node", [action.prototypeId], false, [action.prototypeId]);
      }
      if (original.kind === "blank") {
        const nodeIndex = original.nodes.findIndex((item) => item.id === action.nodeId);
        const originalNode = original.nodes[nodeIndex];
        if (originalNode === undefined) return state;
        const editedNode = structuredClone(originalNode);
        applyUiNodeEdit(editedNode, action.fields);
        if (deepEqual(editedNode, originalNode)) return state;
        const nextNodes = original.nodes.slice();
        nextNodes[nodeIndex] = editedNode;
        const prototypes = state.prototypes.slice();
        prototypes[prototypeIndex] = { ...original, nodes: nextNodes };
        return record(state, prototypes, "Edited node", [action.prototypeId], false, [action.prototypeId]);
      }
      return state;
    }
    case "updateUiExperience": return updatePrototype(state, action.prototypeId, (prototype) => {
      if ((prototype.kind === "mobile" || prototype.kind === "web") && prototype.html === undefined) prototype.experience = structuredClone(action.experience);
    }, "Updated design brief");
    case "updateHtmlSource": {
      const updated = updatePrototype(state, action.prototypeId, (prototype) => {
      if (!isHtmlPrototype(prototype)) return;
      prototype.html = structuredClone(action.html);
      prototype.activePageId = action.html.entrypoint;
      const viewport = prototype.defaultViewport ?? prototype.pages[0] ?? { width: 390, height: 844 };
      prototype.pages = [{ id: action.html.entrypoint, name: prototype.title, width: viewport.width, height: viewport.height, background: "#ffffff", nodes: [] }];
    }, "Saved App source");
      return updated === state && state.saveErrorPrototypeIds.includes(action.prototypeId) ? queueDraftSaves(state, [action.prototypeId]) : updated;
    }
    case "resizeHtmlViewport": return updatePrototype(state, action.prototypeId, (prototype) => {
      if (!isHtmlPrototype(prototype) || !Number.isInteger(action.viewport.width) || !Number.isInteger(action.viewport.height) || action.viewport.width < 240 || action.viewport.height < 240 || action.viewport.width > 4096 || action.viewport.height > 4096) return;
      prototype.defaultViewport = { ...action.viewport };
      const frame = getDeviceFrame(prototype.deviceFrame);
      if (frame !== undefined && (frame.width !== action.viewport.width || frame.height !== action.viewport.height)) delete prototype.deviceFrame;
      prototype.pages = [{ id: prototype.html.entrypoint, name: prototype.title, ...action.viewport, background: "#ffffff", nodes: [] }];
    }, "Resized App viewport");
    case "setDeviceFrame": return updatePrototype(state, action.prototypeId, (prototype) => {
      if ((prototype.kind !== "mobile" && prototype.kind !== "web") || prototype.locked || prototype.status === "generating" || prototype.status === "failed") return;
      if (action.deviceFrame === undefined) {
        delete prototype.deviceFrame;
        return;
      }
      if (prototype.kind !== "mobile") return;
      const frame = getDeviceFrame(action.deviceFrame);
      if (frame === undefined) return;
      prototype.deviceFrame = frame.id;
      prototype.defaultViewport = { width: frame.width, height: frame.height };
      const responsive = prototype.html === undefined && prototype.experience?.layout === "responsive";
      prototype.pages = prototype.pages.map((page) => ({
        ...page,
        width: frame.width,
        height: responsive ? Math.min(8000, Math.max(page.height, frame.height)) : frame.height,
      }));
    }, action.deviceFrame === undefined ? "Removed device frame" : "Changed device frame");
    case "addNode": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      const prototype = selectedPrototype(state);
      if (prototype === undefined || isHtmlPrototype(prototype)) return state;
      const pageId = selectedPageId(state, prototype);
      const updated = updatePrototype(state, prototypeId, (draft) => {
        if (draft.kind === "mobile" || draft.kind === "web") {
          const page = draft.pages.find((item) => item.id === pageId);
          if (page !== undefined) {
            const uiNode: UiNode = action.node.kind === "shape"
              ? {
                  ...action.node,
                  kind: "container",
                  layout: draft.experience?.layout === "responsive" ? "vertical" : "free",
                  childIds: [],
                  fillAuthored: true,
                  presentation: {
                    background: action.node.fill,
                    color: action.node.color,
                    ...(action.node.borderRadius === undefined ? {} : { radius: action.node.borderRadius }),
                    ...action.node.presentation,
                  },
                }
              : action.node;
            page.nodes.push(attachToRoot(page, uiNode));
          }
        } else if (draft.kind === "blank") draft.nodes.push(action.node);
        else if (draft.kind === "diagram") {
          const isSequence = draft.diagramType === "sequence";
          const semanticType = isSequence ? "lifeline" : "box";
          const style = canvasLightDiagramNodeStyle(semanticType);
          const nextNode = {
            id: action.node.id,
            semanticType,
            label: (action.node.text ?? action.node.label).trim() || (isSequence ? "Participant" : "Node"),
            x: action.node.x,
            y: action.node.y,
            width: isSequence ? Math.max(120, action.node.width) : action.node.width,
            height: isSequence ? Math.max(260, action.node.height) : action.node.height,
            shape: isSequence ? diagramSvgNodeShape("lifeline") : action.node.kind === "shape" ? "rounded" : "rectangle",
            ...style,
          } as const;
          draft.nodes.push(nextNode);
          draft.width = Math.max(draft.width, Math.ceil(nextNode.x + nextNode.width + 48));
          draft.height = Math.max(draft.height, Math.ceil(nextNode.y + nextNode.height + 48));
        }
      }, `Added ${action.node.kind}`);
      const nextPromptScope: PromptScope = prototype.kind === "blank"
        ? (state.promptScope === "canvas" || state.promptScope === "generate-here" ? state.promptScope : "canvas")
        : "selection";
      return updated === state ? state : {
        ...updated,
        selection: { prototypeId, ...(pageId === undefined ? {} : { pageId }), nodeIds: [action.node.id] },
        promptScope: nextPromptScope,
      };
    }
    case "duplicateSelection": {
      if (state.selection.nodeIds.length === 0) {
        const prototype = selectedPrototype(state);
        if (prototype === undefined || !isLegacyPrototype(prototype)) return state;
        const duplicate = structuredClone(prototype);
        duplicate.id = `${prototype.id}:${action.idSuffix}`;
        duplicate.artifactId = `${prototype.artifactId}:${action.idSuffix}`;
        duplicate.title = `${prototype.title} copy`;
        duplicate.x += prototypeSize(prototype).width + 96;
        duplicate.status = "draft";
        duplicate.variantOf = prototype.artifactId;
        delete duplicate.boardElementId;
        delete duplicate.elementRevision;
        delete duplicate.artifactRevisionId;
        delete duplicate.artifactHeadRevisionId;
        delete duplicate.placementIdentityUnresolved;
        delete duplicate.artifactCreatedAt;
        delete duplicate.artifactUpdatedAt;
        delete duplicate.generationId;
        return record({ ...state, selection: { prototypeId: duplicate.id, nodeIds: [] } }, [...state.prototypes, duplicate], "Duplicated prototype", [], true);
      }
      return mutateSelectedUiNodes(state, (nodes, selectedIds, page) => {
        const cloneIds = subtreeIds(nodes, selectedIds);
        const originals = nodes.filter((node) => cloneIds.has(node.id));
        const idMap = new Map(originals.map((node, index) => [node.id, `${node.id}:${action.idSuffix}:${index}`]));
        const copies = originals.map((node) => ({
          ...structuredClone(node),
          id: idMap.get(node.id)!,
          x: node.x + 24,
          y: node.y + 24,
          ...(node.parentId === undefined ? {} : { parentId: idMap.get(node.parentId) ?? node.parentId }),
          ...(node.childIds === undefined ? {} : { childIds: node.childIds.map((id) => idMap.get(id) ?? id) }),
        }));
        for (const original of originals) {
          if (original.parentId === undefined || cloneIds.has(original.parentId)) continue;
          const parent = nodes.find((node) => node.id === original.parentId);
          const copyId = idMap.get(original.id);
          if (parent !== undefined && copyId !== undefined) parent.childIds = [...new Set([...(parent.childIds ?? []), copyId])];
        }
        nodes.push(...copies);
        if (page?.rootNodeIds !== undefined) page.rootNodeIds.push(...copies.filter((node) => node.parentId === undefined).map((node) => node.id));
      }, "Duplicated selection");
    }
    case "deleteSelection": {
      if (state.selection.nodeIds.length === 0) {
        const prototypeId = state.selection.prototypeId;
        if (prototypeId === undefined) return state;
        return record({ ...state, selection: { nodeIds: [] }, focusedPrototypeId: undefined }, state.prototypes.filter((item) => item.id !== prototypeId), "Deleted prototype", [], true);
      }
      const selectedIds = new Set(state.selection.nodeIds);
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      const updated = updatePrototype(state, prototypeId, (prototype) => {
        if (prototype.kind === "mobile" || prototype.kind === "web") {
          const page = prototype.pages.find((item) => item.id === selectedPageId(state, prototype));
          if (page !== undefined) {
            const deletedIds = subtreeIds(page.nodes, selectedIds);
            page.nodes = page.nodes.filter((node) => !deletedIds.has(node.id)).map((node) => node.childIds === undefined ? node : { ...node, childIds: node.childIds.filter((id) => !deletedIds.has(id)) });
            page.rootNodeIds = page.rootNodeIds?.filter((id) => !deletedIds.has(id));
          }
        } else if (prototype.kind === "diagram") {
          prototype.nodes = prototype.nodes.filter((node) => !selectedIds.has(node.id));
          prototype.edges = prototype.edges.filter((edge) => !selectedIds.has(edge.id) && !selectedIds.has(edge.sourceId) && !selectedIds.has(edge.targetId));
        } else if (prototype.kind === "blank") prototype.nodes = prototype.nodes.filter((node) => !selectedIds.has(node.id));
      }, "Deleted selection");
      return { ...updated, selection: { ...updated.selection, nodeIds: [] } };
    }
    case "alignSelection": return mutateSelectedUiNodes(state, (nodes, selectedIds) => {
      const selected = nodes.filter((node) => selectedIds.has(node.id));
      const left = Math.min(...selected.map((node) => node.x));
      selected.forEach((node) => { node.x = left; });
    }, "Aligned selection");
    case "distributeSelection": return mutateSelectedUiNodes(state, (nodes, selectedIds) => {
      const selected = nodes.filter((node) => selectedIds.has(node.id)).sort((left, right) => left.x - right.x);
      if (selected.length < 3) return;
      const first = selected[0];
      const last = selected.at(-1);
      if (first === undefined || last === undefined) return;
      const step = (last.x - first.x) / (selected.length - 1);
      selected.forEach((node, index) => { node.x = first.x + step * index; });
    }, "Distributed selection");
    case "groupSelection": return mutateSelectedUiNodes(state, (nodes, selectedIds) => {
      nodes.forEach((node) => { if (selectedIds.has(node.id)) node.groupId = action.groupId; });
    }, "Grouped selection");
    case "ungroupSelection": return mutateSelectedUiNodes(state, (nodes, selectedIds) => {
      nodes.forEach((node) => { if (selectedIds.has(node.id)) delete node.groupId; });
    }, "Ungrouped selection");
    case "connectSelection": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined || state.selection.nodeIds.length < 2) return state;
      return updatePrototype(state, prototypeId, (prototype) => {
        const [sourceId, targetId] = state.selection.nodeIds;
        if (sourceId === undefined || targetId === undefined) return;
        if (prototype.kind === "diagram") {
          const nodeIds = new Set(prototype.nodes.map((node) => node.id));
          if (!nodeIds.has(sourceId) || !nodeIds.has(targetId)) return;
          const kind = prototype.diagramType === "sequence" ? "message" : "association";
          prototype.edges.push({ id: action.edgeId, sourceId, targetId, kind, dashed: isDiagramEdgeDashed({ kind }) });
        }
        if (prototype.kind === "mobile" || prototype.kind === "web") {
          for (const page of prototype.pages) {
            const source = page.nodes.find((node) => node.id === sourceId);
            const targetPage = prototype.pages.find((candidate) => candidate.nodes.some((node) => node.id === targetId));
            if (source?.kind === "component" && source.controlType !== "input" && targetPage !== undefined && targetPage.id !== page.id) applyUiNodeEdit(source, { targetPageId: targetPage.id });
          }
        }
      }, "Connected selection");
    }
    case "togglePrototypeLock": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      return updatePrototype(state, prototypeId, (prototype) => { prototype.locked = !prototype.locked; }, "Toggled prototype lock");
    }
    case "renamePrototype": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      return updatePrototype(state, prototypeId, (prototype) => { prototype.title = action.value; }, "Renamed prototype");
    }
    case "updateDiagramNode": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      return updatePrototype(state, prototypeId, (prototype) => {
        if (prototype.kind !== "diagram") return;
        const node = prototype.nodes.find((item) => item.id === action.nodeId);
        if (node === undefined) return;
        if (action.label !== undefined) {
          const normalized = action.label.replaceAll("\r\n", "\n");
          if (normalized.trim().length > 0) node.label = normalized;
        }
        if (action.fill !== undefined) node.fill = action.fill;
      }, "Edited diagram node");
    }
    case "updateDiagramEdge": {
      const prototypeId = state.selection.prototypeId;
      if (prototypeId === undefined) return state;
      return updatePrototype(state, prototypeId, (prototype) => {
        if (prototype.kind !== "diagram") return;
        const edge = prototype.edges.find((item) => item.id === action.edgeId);
        if (edge === undefined) return;
        if (action.kind !== undefined && (prototype.diagramType !== "sequence" || action.kind === "message")) {
          edge.kind = action.kind;
          edge.dashed = isDiagramEdgeDashed({ kind: action.kind });
        }
        if (action.label !== undefined) {
          const normalized = action.label.replaceAll("\r\n", "\n").trim();
          if (normalized.length > 0) edge.label = normalized;
          else delete edge.label;
        }
      }, "Edited diagram edge");
    }
    case "openPreview": return { ...state, previewPrototypeId: action.prototypeId };
    case "closePreview": return { ...state, previewPrototypeId: undefined };
    case "undo": {
      const previous = state.past.at(-1);
      if (previous === undefined) return state;
      const prototypes = restoreHistoryPrototypes(previous, state.prototypes);
      let pendingSavePrototypeIds = state.pendingSavePrototypeIds;
      if (pendingSavePrototypeIds.length > 0) {
        const presentIds = new Set<string>();
        for (let i = 0; i < prototypes.length; i += 1) presentIds.add(prototypes[i]!.id);
        pendingSavePrototypeIds = pendingSavePrototypeIds.filter((id) => presentIds.has(id));
      }
      const next = {
        ...state,
        prototypes,
        pendingSavePrototypeIds,
        past: state.past.slice(0, -1),
        future: [{ prototypes: historyPrototypes(state.prototypes), prototypeIds: previous.prototypeIds, label: previous.label }, ...state.future],
      };
      return queueDraftSaves(next, previous.prototypeIds);
    }
    case "redo": {
      const next = state.future[0];
      if (next === undefined) return state;
      const prototypes = restoreHistoryPrototypes(next, state.prototypes);
      let pendingSavePrototypeIds = state.pendingSavePrototypeIds;
      if (pendingSavePrototypeIds.length > 0) {
        const presentIds = new Set<string>();
        for (let i = 0; i < prototypes.length; i += 1) presentIds.add(prototypes[i]!.id);
        pendingSavePrototypeIds = pendingSavePrototypeIds.filter((id) => presentIds.has(id));
      }
      const updated = {
        ...state,
        prototypes,
        pendingSavePrototypeIds,
        past: [...state.past, { prototypes: historyPrototypes(state.prototypes), prototypeIds: next.prototypeIds, label: next.label }],
        future: state.future.slice(1),
      };
      return queueDraftSaves(updated, next.prototypeIds);
    }
    case "setProjectName": return withComputedSyncStatus({ ...state, projectName: action.value, hasLocalOnlyChanges: true });
    case "setSyncStatus": return { ...state, syncStatus: action.status };
  }
}

export function currentPrototype(state: WorkspaceState): Prototype | undefined {
  return selectedPrototype(state);
}

// Keep composer readiness and submission admission on the same edit-target rules.
export function scopedPromptTargetError(state: WorkspaceState): string | undefined {
  if (state.promptScope !== "prototype" && state.promptScope !== "page" && state.promptScope !== "selection") return undefined;
  const selected = currentPrototype(state);
  if (selected === undefined) return "Select an artifact to edit, or choose Canvas to create something new.";
  if (selected.status !== "draft" && selected.status !== "kept") return "Wait for the selected artifact to finish generating before editing it.";
  if (isHistoricalPrototype(selected)) return "Fork this historical revision from Project resources before editing it.";
  if (selected.kind === "poster" || selected.kind === "scene") return "Open this document's native editor to choose its page or objects for AI editing.";
  if (selected.kind === "unsupported") return "This document requires a compatible editor before it can be changed.";
  if (selected.kind === "blank") {
    if (state.promptScope === "selection") {
      return "Select existing objects on an App or Diagram, or choose Canvas to generate a new artifact.";
    }
    if (state.promptScope === "page") {
      return "Select an existing page on an App, or choose Canvas to generate a new artifact.";
    }
    return "Blank surfaces are freeform scratchpads; choose Canvas scope or Here in Target options to generate a new artifact.";
  }
  if (state.promptScope === "prototype") return undefined;
  if (isHtmlPrototype(selected)) return "Choose Prototype (whole App scope) to edit HTML source.";
  const page = selected.kind === "mobile" || selected.kind === "web"
    ? selected.pages.find((candidate) => candidate.id === (state.selection.pageId ?? selected.activePageId))
    : undefined;
  if (state.promptScope === "page" || selected.kind === "mobile" || selected.kind === "web") {
    if (page === undefined) return "Select an existing page before asking Canvas to edit it.";
  }
  if (state.promptScope === "selection") {
    const nodes = page?.nodes ?? (selected.kind === "diagram" ? selected.nodes : []);
    if (state.selection.nodeIds.length === 0) {
      return "Select existing objects before asking Canvas to edit the selection.";
    }
    const nodeIds = new Set<string>();
    for (let i = 0; i < nodes.length; i += 1) nodeIds.add(nodes[i]!.id);
    if (state.selection.nodeIds.some((id) => !nodeIds.has(id))) {
      if (selected.kind === "diagram") {
        const edgeIds = new Set(selected.edges.map((edge) => edge.id));
        if (state.selection.nodeIds.every((id) => nodeIds.has(id) || edgeIds.has(id))) {
          return "Diagram connectors cannot be targeted with Selection scope; select diagram nodes or choose Prototype.";
        }
      }
      return "Select existing objects before asking Canvas to edit the selection.";
    }
  }
  return undefined;
}

export function currentPage(state: WorkspaceState) {
  const prototype = selectedPrototype(state);
  if (prototype?.kind !== "mobile" && prototype?.kind !== "web") return undefined;
  return prototype.pages.find((page) => page.id === selectedPageId(state, prototype));
}

export function currentUiNodes(state: WorkspaceState): UiNode[] {
  const prototype = selectedPrototype(state);
  if (prototype?.kind === "blank") return prototype.nodes;
  return currentPage(state)?.nodes ?? [];
}

export function scopeLabel(state: WorkspaceState): string {
  const prototype = selectedPrototype(state);
  const page = currentPage(state);
  if (state.promptScope === "selection") return `${state.selection.nodeIds.length} selected objects`;
  if (state.promptScope === "page") return page === undefined ? "Current page" : `Page · ${page.name}`;
  if (state.promptScope === "prototype") return prototype === undefined ? "Current prototype" : `Prototype · ${prototype.title}`;
  if (state.promptScope === "generate-here") return "Generate here";
  return "Entire canvas";
}
