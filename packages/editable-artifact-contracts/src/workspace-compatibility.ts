import type { BoardDocument } from "@societas/board-schema";
import { PrototypeArtifactValidationError } from "@societas/prototype-artifacts";
import { ARTIFACT_METADATA } from "./metadata.js";
import { ArtifactUpgradeRequiredError, assertArtifactClientCanWrite, validateArtifactClientCapabilities } from "./compatibility.js";
import type { ArtifactClientCapabilities, EditableArtifactDocument } from "./contracts.js";
import { ArtifactValidationError } from "./registry.js";
export class ArtifactCompatibilityError extends Error {
  constructor(readonly statusCode: 400 | 409, readonly code: string, message: string) {
    super(message);
    this.name = "ArtifactCompatibilityError";
  }
}

function validateCapabilities(value: unknown): asserts value is ArtifactClientCapabilities {
  try { validateArtifactClientCapabilities(value); }
  catch { throw new ArtifactCompatibilityError(400, "invalid_artifact_capabilities", "Artifact capabilities must declare protocolVersion 1 and supported document versions."); }
}

type CompatibilityRevisionRecord = { artifactId: string; projectId: string; document: unknown };
type CompatibilityArtifactRecord = { projectId: string; currentRevisionId: string; deletedAt?: string };

interface ArtifactCompatibilityReader {
  getRevision(revisionId: string): Promise<CompatibilityRevisionRecord | undefined>;
  getRevisionsBatch?(revisionIds: readonly string[]): Promise<ReadonlyMap<string, CompatibilityRevisionRecord>>;
}

/** Old lifecycle endpoints identify content, not placements. Never let them fan out or rewrite historical pins. */
export async function assertLegacyPlacementCompatibility(
  reader: ArtifactCompatibilityReader & {
    getArtifact(artifactId: string): Promise<CompatibilityArtifactRecord | undefined>;
    getArtifactsBatch?(artifactIds: readonly string[]): Promise<ReadonlyMap<string, CompatibilityArtifactRecord>>;
  },
  board: BoardDocument,
): Promise<void> {
  const seen = new Set<string>();
  const legacyPlacements: Array<{ artifactId: string; artifactRevisionId: string }> = [];
  for (const id in board.elements) {
    if (!Object.hasOwn(board.elements, id)) continue;
    const element = board.elements[id]!;
    if (element.type !== "ui" && element.type !== "diagram") continue;
    if (seen.has(element.artifactId)) throw new ArtifactCompatibilityError(409, "placement_protocol_required", "This Canvas has multiple placements of one artifact; use placement mutations.");
    seen.add(element.artifactId);
    legacyPlacements.push({ artifactId: element.artifactId, artifactRevisionId: element.artifactRevisionId });
  }
  if (legacyPlacements.length === 0) return;

  if (typeof reader.getArtifactsBatch === "function") {
    const batch = await reader.getArtifactsBatch(legacyPlacements.map((p) => p.artifactId));
    for (let i = 0; i < legacyPlacements.length; i += 1) {
      const placement = legacyPlacements[i]!;
      const artifact = batch.get(placement.artifactId);
      if (artifact === undefined || artifact.projectId !== board.projectId || artifact.deletedAt !== undefined || artifact.currentRevisionId !== placement.artifactRevisionId) {
        throw new ArtifactCompatibilityError(409, "placement_protocol_required", "This Canvas has a historical or unavailable pin; use placement mutations.");
      }
    }
    return;
  }

  for (let i = 0; i < legacyPlacements.length; i += 1) {
    const placement = legacyPlacements[i]!;
    const artifact = await reader.getArtifact(placement.artifactId);
    if (artifact === undefined || artifact.projectId !== board.projectId || artifact.deletedAt !== undefined || artifact.currentRevisionId !== placement.artifactRevisionId) {
      throw new ArtifactCompatibilityError(409, "placement_protocol_required", "This Canvas has a historical or unavailable pin; use placement mutations.");
    }
  }
}

function checkDocuments(capabilities: unknown, documents: readonly unknown[]): void {
  try { assertArtifactClientCanWrite(capabilities, documents); }
  catch (error) {
    if (error instanceof ArtifactUpgradeRequiredError) {
      throw new ArtifactCompatibilityError(409, error.code, error.message);
    }
    throw new ArtifactCompatibilityError(409, "artifact_document_invalid", "An artifact cannot be safely validated; reload the Canvas before writing.");
  }
}

const INLINE_OR_LEGACY_MEDIA_TYPES = new Set(["shape", "text", "frame", "group", "image", "video"]);
const EDITABLE_PLACEMENT_TYPES = new Set(["ui", "diagram", "poster", "model3d"]);

/** Validate the full authoritative Board. Mutation facades repeat this under the Board lock.
 * Read the authoritative Board, not the legacy projection that omits new kinds.
 * Image/video records use their existing separate stores, not editable documents.
 */
export async function assertWorkspaceArtifactCompatibility(
  reader: ArtifactCompatibilityReader,
  board: BoardDocument,
  projectId: string,
  capabilities: unknown,
  incomingDocuments: readonly unknown[] = [],
): Promise<void> {
  if (capabilities !== undefined) validateCapabilities(capabilities);
  if (board.schemaVersion !== 1) {
    throw new ArtifactCompatibilityError(409, "artifact_client_upgrade_required", "This Canvas uses an unsupported schema; upgrade before writing.");
  }
  const pendingPlacements: Array<{ elementType: string; artifactId: string; artifactRevisionId: string }> = [];
  const neededRevisionIds: string[] = [];
  const neededSet = new Set<string>();

  for (const id in board.elements) {
    if (!Object.hasOwn(board.elements, id)) continue;
    const element = board.elements[id]!;
    if (element.schemaVersion !== 1 || element.type === "unknown" || (!INLINE_OR_LEGACY_MEDIA_TYPES.has(element.type) && !EDITABLE_PLACEMENT_TYPES.has(element.type))) {
      throw new ArtifactCompatibilityError(409, "artifact_client_upgrade_required", "This Canvas contains an unsupported element; upgrade before writing.");
    }
    if (!EDITABLE_PLACEMENT_TYPES.has(element.type)) continue;
    const pin = element as { artifactId?: unknown; artifactRevisionId?: unknown };
    if (typeof pin.artifactId !== "string" || typeof pin.artifactRevisionId !== "string") {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A Canvas artifact reference is invalid; reload before writing.");
    }
    pendingPlacements.push({
      elementType: element.type,
      artifactId: pin.artifactId,
      artifactRevisionId: pin.artifactRevisionId,
    });
    if (!neededSet.has(pin.artifactRevisionId)) {
      neededSet.add(pin.artifactRevisionId);
      neededRevisionIds.push(pin.artifactRevisionId);
    }
  }

  let revisions: ReadonlyMap<string, CompatibilityRevisionRecord>;
  if (neededRevisionIds.length === 0) {
    revisions = new Map();
  } else if (typeof reader.getRevisionsBatch === "function") {
    try {
      revisions = await reader.getRevisionsBatch(neededRevisionIds);
    } catch (error) {
      if (!(error instanceof PrototypeArtifactValidationError) && !(error instanceof ArtifactValidationError)) throw error;
      throw new ArtifactCompatibilityError(409, "artifact_document_unreadable", "A stored artifact needs a newer reader before this Canvas can be written.");
    }
  } else {
    const map = new Map<string, CompatibilityRevisionRecord>();
    for (let i = 0; i < neededRevisionIds.length; i += 1) {
      const revId = neededRevisionIds[i]!;
      let revision: CompatibilityRevisionRecord | undefined;
      try { revision = await reader.getRevision(revId); }
      catch (error) {
        if (!(error instanceof PrototypeArtifactValidationError) && !(error instanceof ArtifactValidationError)) throw error;
        throw new ArtifactCompatibilityError(409, "artifact_document_unreadable", "A stored artifact needs a newer reader before this Canvas can be written.");
      }
      if (revision !== undefined) map.set(revId, revision);
    }
    revisions = map;
  }

  const placements: { elementType: string; revision: CompatibilityRevisionRecord }[] = [];
  for (let i = 0; i < pendingPlacements.length; i += 1) {
    const item = pendingPlacements[i]!;
    const revision = revisions.get(item.artifactRevisionId);
    if (revision === undefined || revision.projectId !== projectId || revision.artifactId !== item.artifactId) {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A pinned artifact is missing or does not belong to this Canvas project.");
    }
    placements.push({ elementType: item.elementType, revision });
  }

  const documentsToCheck: unknown[] = [];
  for (let i = 0; i < neededRevisionIds.length; i += 1) {
    const rev = revisions.get(neededRevisionIds[i]!);
    if (rev !== undefined) documentsToCheck.push(rev.document);
  }
  for (let i = 0; i < incomingDocuments.length; i += 1) {
    documentsToCheck.push(incomingDocuments[i]);
  }
  checkDocuments(capabilities, documentsToCheck);
  // Check capabilities first so unknown schemas remain upgrade errors rather than
  // being interpreted through this host's identity or placement conventions.
  for (let i = 0; i < placements.length; i += 1) {
    const { elementType, revision } = placements[i]!;
    const document = revision.document as EditableArtifactDocument;
    if (document.prototypeId !== revision.artifactId || ARTIFACT_METADATA[document.kind].boardElementType !== elementType) {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A pinned artifact does not match its stored identity or Canvas element type.");
    }
  }
}
