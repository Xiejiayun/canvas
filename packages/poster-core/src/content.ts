import {
  admitPosterFontSources, assertPosterScene, assertPosterSnapshotFitsHost,
  clonePoster, collectResourceEntries, readPosterScene, sha256Hex,
  validateAssetBytes, validateImageHeader,
  type DraftResourceEntry, type LocalAssetBytes, type PosterDraftScene,
  type ResourceAdmissionOptions,
} from "#poster-domain";
import { validateArtifactResourceRef, type ArtifactResourceRef } from "@societas/blob-store-contracts";

/** A resource identity, never an authorization token or an arbitrary URL. */
export type PosterResourceRef = ArtifactResourceRef;

/** Canvas stores the original editable scene plus resource references, not SBlob. */
export interface PosterContent {
  format: "canvas-poster/1";
  scene: PosterDraftScene;
  resources: Record<string, PosterResourceRef>;
}

export interface PosterResourceWrite {
  resource: DraftResourceEntry;
  bytes: Uint8Array;
  sha256: string;
}

// The caller binds these ports to an already authorized project/revision. Core
// validates content integrity; it cannot grant access to a blob or commit a version.
export type StorePosterResource = (request: PosterResourceWrite) => Promise<PosterResourceRef>;
export type ReadPosterResource = (reference: PosterResourceRef) => Promise<Uint8Array>;
export interface PosterContentAdmission extends ResourceAdmissionOptions {
  /** Browser/renderer decode validation supplements static image-container checks. */
  validateImages?: (scene: PosterDraftScene, resources: LocalAssetBytes) => Promise<void>;
}

function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function hasExactPosterContentFields(value: Record<string, unknown>): boolean {
  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (key !== "format" && key !== "scene" && key !== "resources") return false;
    count++;
  }
  return count === 3;
}

function assertReference(value: unknown, entry: DraftResourceEntry): asserts value is PosterResourceRef {
  record(value, "Poster resource");
  validateArtifactResourceRef(value);
  if (value.sizeBytes !== entry.metadata.byteLength || value.mediaType !== entry.metadata.mediaType
    || (entry.kind === "font" && value.hash !== `sha256:${entry.metadata.digest}`)) {
    throw new TypeError(`Invalid Poster resource reference: ${entry.id}`);
  }
}

export function assertPosterContent(value: unknown): asserts value is PosterContent {
  record(value, "Poster content");
  if (!hasExactPosterContentFields(value)) {
    throw new TypeError("Poster content has missing or unknown fields");
  }
  if (value.format !== "canvas-poster/1") throw new TypeError("Unsupported Poster content format");
  assertPosterScene(value.scene);
  // Keep the source's conservative complexity/encoding admission until a measured
  // Canvas budget replaces it. This does not serialize SBlob into Canvas content.
  assertPosterSnapshotFitsHost(value.scene);
  record(value.resources, "Poster resources");
  const entries = collectResourceEntries(value.scene);
  const resourceKeys = Object.keys(value.resources);
  if (resourceKeys.length !== entries.length) {
    throw new TypeError("Poster resource references must exactly cover the scene");
  }
  const entryIdSet = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const id = entries[i]!.id;
    if (!Object.hasOwn(value.resources, id) || entryIdSet.has(id)) {
      throw new TypeError("Poster resource references must exactly cover the scene");
    }
    entryIdSet.add(id);
  }
  const identities = new Map<string, string>();
  for (const entry of entries) {
    const ref = value.resources[entry.id];
    assertReference(ref, entry);
    const identity = `${ref.sizeBytes}:${ref.mediaType}`;
    const existingIdentity = identities.get(ref.hash);
    if (existingIdentity !== undefined && existingIdentity !== identity) {
      throw new TypeError("One blob identity cannot describe different Poster bytes");
    }
    identities.set(ref.hash, identity);
  }
}

function ownResources(scene: PosterDraftScene, input: LocalAssetBytes, entries?: readonly DraftResourceEntry[]): LocalAssetBytes {
  validateAssetBytes(scene, input);
  const resolvedEntries = entries ?? collectResourceEntries(scene);
  const out: LocalAssetBytes = {};
  for (let i = 0; i < resolvedEntries.length; i++) {
    const id = resolvedEntries[i]!.id;
    const src = resourceBytes(input, id);
    const copy = new Uint8Array(src.byteLength);
    copy.set(src);
    out[id] = copy;
  }
  return out;
}

function resourceBytes(assets: LocalAssetBytes, id: string): Uint8Array {
  const bytes = assets[id];
  if (!(bytes instanceof Uint8Array)) throw new TypeError(`Poster resource bytes missing: ${id}`);
  return bytes;
}

async function admit(
  scene: PosterDraftScene,
  assets: LocalAssetBytes,
  options: PosterContentAdmission,
  precollectedEntries?: readonly DraftResourceEntry[],
): Promise<void> {
  validateAssetBytes(scene, assets);
  const entries = precollectedEntries ?? collectResourceEntries(scene);
  for (const entry of entries) {
    if (entry.kind === "image") validateImageHeader(resourceBytes(assets, entry.id), entry.metadata.mediaType, entry.metadata);
  }
  await admitPosterFontSources(scene, assets, options);
  if (options.validateImages) await options.validateImages(clonePoster(scene), ownResources(scene, assets, entries));
}

/** Uploads a captured scene; the host separately commits its revision atomically. */
export async function materializePosterContent(
  scene: PosterDraftScene,
  input: LocalAssetBytes,
  store: StorePosterResource,
  options: PosterContentAdmission = {},
): Promise<PosterContent> {
  const owned = readPosterScene(scene);
  const entries = collectResourceEntries(owned);
  const assets = ownResources(owned, input, entries);
  assertPosterSnapshotFitsHost(owned);
  await admit(owned, assets, options, entries);
  const resources: Record<string, PosterResourceRef> = {};
  const identities = new Map<string, string>();
  for (const entry of entries) {
    const bytes = resourceBytes(assets, entry.id), sha256 = await sha256Hex(bytes);
    const returned = await store({ resource: clonePoster(entry), bytes: bytes.slice(), sha256 });
    // Capture the callback result before another await; callbacks do not own our content.
    const reference = clonePoster(returned);
    assertReference(reference, entry);
    if (reference.hash !== `sha256:${sha256}`) throw new Error(`Stored Poster digest mismatch: ${entry.id}`);
    const identity = `${reference.sizeBytes}:${reference.mediaType}`;
    const existingIdentity = identities.get(reference.hash);
    if (existingIdentity !== undefined && existingIdentity !== identity) {
      throw new TypeError("One blob identity cannot describe different Poster bytes");
    }
    identities.set(reference.hash, identity);
    resources[entry.id] = reference;
  }
  return { format: "canvas-poster/1", scene: owned, resources };
}

/** Reads only captured references and rejects corrupted or substituted resources. */
export async function hydratePosterContent(
  value: unknown,
  read: ReadPosterResource,
  options: PosterContentAdmission = {},
): Promise<{ scene: PosterDraftScene; assets: LocalAssetBytes }> {
  // Clone first to prevent getter/mutation TOCTOU, then validate once on the owned copy.
  const content = clonePoster(value);
  assertPosterContent(content);
  const entries = collectResourceEntries(content.scene);
  const assets: LocalAssetBytes = {};
  for (const entry of entries) {
    const reference = content.resources[entry.id]!;
    const result = await read({ ...reference });
    if (!(result instanceof Uint8Array)) throw new TypeError(`Poster resource bytes missing: ${entry.id}`);
    const bytes = new Uint8Array(result.byteLength);
    bytes.set(result);
    if (bytes.length !== reference.sizeBytes || `sha256:${await sha256Hex(bytes)}` !== reference.hash) {
      throw new Error(`Poster resource integrity mismatch: ${entry.id}`);
    }
    assets[entry.id] = bytes;
  }
  await admit(content.scene, assets, options, entries);
  return { scene: content.scene, assets };
}
