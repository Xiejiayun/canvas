import {assertPosterContent, clonePoster, collectResourceEntries, sha256Hex, type LocalAssetBytes, type PosterContent, type PosterDraftScene, type PosterResourceRef, type ReadPosterResource} from '@societas/poster-core';
import {decodeDraft} from './draft-codec.js';

export function resourceKey(reference: PosterResourceRef): string {
  return `${reference.hash}:${reference.mediaType}:${reference.sizeBytes}`;
}

/** Local bytes can satisfy only references already present in the authorized formal content. */
export async function readResourcesFromDraft(content: PosterContent, zip: Uint8Array, fallback: ReadPosterResource): Promise<ReadPosterResource> {
  assertPosterContent(content);
  const decoded = decodeDraft(zip), retained = new Map<string, Uint8Array>();
  for (const [id, reference] of Object.entries(content.resources)) {
    const bytes = decoded.bytes[id];
    if (bytes && bytes.length === reference.sizeBytes && `sha256:${await sha256Hex(bytes)}` === reference.hash) {
      retained.set(resourceKey(reference), bytes.slice());
    }
  }
  return async reference => {
    const local = retained.get(resourceKey(reference));
    return local ? local.slice() : fallback(reference);
  };
}

/** A local preview may use existing references, but journaling never uploads bytes. */
export async function projectDraftContent(scene: PosterDraftScene, bytes: LocalAssetBytes, known: ReadonlyMap<string, PosterResourceRef>): Promise<PosterContent | null> {
  const resources: Record<string, PosterResourceRef> = {};
  for (const entry of collectResourceEntries(scene)) {
    const data = bytes[entry.id];
    if (!data) throw new Error(`草稿缺少原始素材：${entry.id}`);
    const reference = known.get(`sha256:${await sha256Hex(data)}:${entry.metadata.mediaType}:${data.length}`);
    // The complete ZIP still contains this original local resource. A nullable
    // projection is explicit; stale formal content must never impersonate it.
    if (!reference) return null;
    resources[entry.id] = {...reference};
  }
  const content: PosterContent = {format: 'canvas-poster/1', scene: clonePoster(scene), resources};
  assertPosterContent(content);
  return content;
}
