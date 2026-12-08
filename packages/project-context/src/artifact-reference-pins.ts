export const MAX_ARTIFACT_REFERENCE_PINS = 4;

export interface ArtifactReferencePin {
  label: string;
  boardElementId: string;
  artifactRevisionId: string;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function pinString(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new TypeError(`${path} must be a non-empty string with at most ${maxLength} characters`);
  }
  return value.trim();
}

export function validateArtifactReferencePins(value: unknown): ArtifactReferencePin[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ARTIFACT_REFERENCE_PINS) {
    throw new TypeError(`artifactReferences must contain at most ${MAX_ARTIFACT_REFERENCE_PINS} pins`);
  }
  const pins = value.map((item, index): ArtifactReferencePin => {
    const input = record(item, `artifactReferences[${index}]`);
    const allowed = new Set(["label", "boardElementId", "artifactRevisionId"]);
    const unexpected = Object.keys(input).find((key) => !allowed.has(key));
    if (unexpected !== undefined) throw new TypeError(`artifactReferences[${index}].${unexpected} is not allowed`);
    return {
      label: pinString(input["label"], `artifactReferences[${index}].label`, 100),
      boardElementId: pinString(input["boardElementId"], `artifactReferences[${index}].boardElementId`, 240),
      artifactRevisionId: pinString(input["artifactRevisionId"], `artifactReferences[${index}].artifactRevisionId`, 240),
    };
  });
  const elementIds = pins.map((pin) => pin.boardElementId);
  if (new Set(elementIds).size !== elementIds.length) throw new TypeError("artifactReferences must not repeat a Board element");
  return pins;
}
