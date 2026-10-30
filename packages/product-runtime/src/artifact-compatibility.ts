import { ArtifactCompatibilityError, validateArtifactClientCapabilities, type ArtifactClientCapabilities } from "@societas/editable-artifact-contracts";
export { ArtifactCompatibilityError, assertWorkspaceArtifactCompatibility, assertLegacyPlacementCompatibility } from "@societas/editable-artifact-contracts";
export const ARTIFACT_CAPABILITIES_HEADER = "x-canvas-artifact-capabilities";
export const ARTIFACT_CAPABILITIES_MAX_BYTES = 4096;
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
