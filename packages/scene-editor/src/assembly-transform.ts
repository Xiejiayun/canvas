import { assertAssemblyTransformEditable, type SceneDocument } from '@societas/scene-core';

/** Use the core's restriction for both numeric fields and viewport gestures. */
export function assemblyTransformError(document: SceneDocument, id: string): string | null {
  try { assertAssemblyTransformEditable(document, id); return null; }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
