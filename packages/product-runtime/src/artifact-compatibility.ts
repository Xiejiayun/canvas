import type { BoardDocument } from "@societas/board-schema";
import {
  ARTIFACT_METADATA,
  ArtifactUpgradeRequiredError,
  assertArtifactClientCanWrite,
  validateArtifactClientCapabilities,
  type ArtifactClientCapabilities,
  type EditableArtifactDocument,
} from "@societas/editable-artifact-contracts";
import { PrototypeArtifactValidationError } from "@societas/prototype-artifacts";

export const ARTIFACT_CAPABILITIES_HEADER = "x-canvas-artifact-capabilities";
export const ARTIFACT_CAPABILITIES_MAX_BYTES = 4096;

export class ArtifactCompatibilityError extends Error {
  constructor(readonly statusCode: 400 | 409, readonly code: string, message: string) {
    super(message);
    this.name = "ArtifactCompatibilityError";
  }
}

/** Compatibility claims are transport metadata, never fields in a mutation body. */
export function parseArtifactCapabilitiesHeader(value: unknown): ArtifactClientCapabilities | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > ARTIFACT_CAPABILITIES_MAX_BYTES) {
    throw new ArtifactCompatibilityError(400, "invalid_artifact_capabilities", "Artifact capabilities require one JSON header of at most 4096 bytes.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new ArtifactCompatibilityError(400, "invalid_artifact_capabilities", "Artifact capabilities must be valid JSON."); }
  validateCapabilities(parsed);
  return parsed;
}

function validateCapabilities(value: unknown): asserts value is ArtifactClientCapabilities {
  try { validateArtifactClientCapabilities(value); }
  catch { throw new ArtifactCompatibilityError(400, "invalid_artifact_capabilities", "Artifact capabilities must declare protocolVersion 1 and supported document versions."); }
}

interface ArtifactCompatibilityReader {
  getRevision(revisionId: string): Promise<{ artifactId: string; projectId: string; document: unknown } | undefined>;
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

/** Request preflight only. M4 must repeat this under the mutation's Board lock.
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
  const placements: { elementType: string; revision: { artifactId: string; document: unknown } }[] = [];
  const revisions = new Map<string, { artifactId: string; projectId: string; document: unknown }>();
  for (const element of Object.values(board.elements)) {
    if (element.schemaVersion !== 1 || element.type === "unknown" || (!INLINE_OR_LEGACY_MEDIA_TYPES.has(element.type) && !EDITABLE_PLACEMENT_TYPES.has(element.type))) {
      throw new ArtifactCompatibilityError(409, "artifact_client_upgrade_required", "This Canvas contains an unsupported element; upgrade before writing.");
    }
    if (!EDITABLE_PLACEMENT_TYPES.has(element.type)) continue;
    const pin = element as { artifactId?: unknown; artifactRevisionId?: unknown };
    if (typeof pin.artifactId !== "string" || typeof pin.artifactRevisionId !== "string") {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A Canvas artifact reference is invalid; reload before writing.");
    }
    let revision = revisions.get(pin.artifactRevisionId);
    if (revision === undefined) {
      try { revision = await reader.getRevision(pin.artifactRevisionId); }
      catch (error) {
        // The legacy reader still rejects newer persisted schemas. Do not erase
        // them or confuse a database/network failure with a compatibility error.
        if (!(error instanceof PrototypeArtifactValidationError)) throw error;
        throw new ArtifactCompatibilityError(409, "artifact_document_unreadable", "A stored artifact needs a newer reader before this Canvas can be written.");
      }
      if (revision !== undefined) revisions.set(pin.artifactRevisionId, revision);
    }
    if (revision === undefined || revision.projectId !== projectId || revision.artifactId !== pin.artifactId) {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A pinned artifact is missing or does not belong to this Canvas project.");
    }
    placements.push({ elementType: element.type, revision });
  }
  checkDocuments(capabilities, [...Array.from(revisions.values(), revision => revision.document), ...incomingDocuments]);
  // Check capabilities first so unknown schemas remain upgrade errors rather than
  // being interpreted through this host's identity or placement conventions.
  for (const { elementType, revision } of placements) {
    const document = revision.document as EditableArtifactDocument;
    if (document.prototypeId !== revision.artifactId || ARTIFACT_METADATA[document.kind].boardElementType !== elementType) {
      throw new ArtifactCompatibilityError(409, "artifact_reference_unavailable", "A pinned artifact does not match its stored identity or Canvas element type.");
    }
  }
}
