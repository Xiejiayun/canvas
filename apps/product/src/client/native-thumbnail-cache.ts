import type { NativePrototype } from "./model";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { NativeDraftScope } from "./native-artifact-drafts";

export type NativeThumbnailScope = Pick<NativeDraftScope, "actorId" | "projectId" | "desktopSessionId">;
export interface NativeThumbnailStore { read(key: string): Promise<Blob | undefined>; write(key: string, value: Blob): Promise<void>; dispose(): void }
export interface NativeThumbnailState { status: "idle" | "loading" | "queued" | "rendering" | "ready" | "error"; url?: string; message?: string; cacheWarning?: string }
export const EMPTY_NATIVE_THUMBNAIL: NativeThumbnailState = Object.freeze({ status: "idle" });
export const MAX_THUMBNAIL_ENTRIES = 100;
export const MAX_THUMBNAIL_CACHE_BYTES = 64 * 1024 * 1024;
export const MAX_IN_MEMORY_THUMBNAIL_STATES = 64;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export interface ThumbnailCacheEntry {
  key: string;
  size: number;
  createdAt: number;
}

interface StoredThumbnailMetadata {
  size: number;
  createdAt: number;
}

interface StoredThumbnailRecord {
  key?: unknown;
  blob?: Blob;
  createdAt?: unknown;
}

/**
 * Selects cache keys to evict so at most `maxEntries` items and `maxBytes` bytes remain,
 * keeping the newest entries by `createdAt` (preserving input order on timestamp ties).
 */
export function selectThumbnailKeysToEvict(
  entries: ReadonlyArray<{ key: string; size: number; createdAt: number }>,
  maxEntries = MAX_THUMBNAIL_ENTRIES,
  maxBytes = MAX_THUMBNAIL_CACHE_BYTES,
): string[] {
  const sorted = [...entries].sort((left, right) => right.createdAt - left.createdAt);
  const evicted: string[] = [];
  let cumulativeBytes = 0;
  for (let index = 0; index < sorted.length; index++) {
    const entry = sorted[index]!;
    cumulativeBytes += entry.size;
    if (index >= maxEntries || cumulativeBytes > maxBytes) {
      evicted.push(entry.key);
    }
  }
  return evicted;
}

export function nativeThumbnailKey(scope: NativeThumbnailScope, prototype: NativePrototype): string | undefined {
  return prototype.artifactRevisionId === undefined ? undefined : JSON.stringify(["native-png/1", scope.actorId, scope.projectId, scope.desktopSessionId ?? null, prototype.kind, prototype.artifactId, prototype.artifactRevisionId]);
}
function verifyPng(blob: Blob): void { if (blob.type !== "image/png" || blob.size < 8 || blob.size > MAX_THUMBNAIL_BYTES) throw new Error("缩略图缓存格式或大小无效。"); }

function attachRequestError(request: unknown, onError: (error: DOMException | null) => void): void {
  if (request !== null && request !== undefined && typeof request === "object") {
    (request as IDBRequest).onerror = () => onError((request as IDBRequest).error ?? null);
  }
}

function toStoredMetadata(record: StoredThumbnailRecord | undefined): StoredThumbnailMetadata {
  return {
    size: typeof record?.blob?.size === "number" ? record.blob.size : 0,
    createdAt: typeof record?.createdAt === "number" ? record.createdAt : 0,
  };
}

function loadStoreMetadata(
  store: IDBObjectStore,
  onSuccess: (loaded: Map<string, StoredThumbnailMetadata>) => void,
  onError: (reason: unknown) => void,
): void {
  const loaded = new Map<string, StoredThumbnailMetadata>();
  if (typeof store.openCursor === "function") {
    const cursorRequest = store.openCursor();
    cursorRequest.onsuccess = () => {
      try {
        const cursor = cursorRequest.result;
        if (cursor !== null && cursor !== undefined) {
          const record = cursor.value as StoredThumbnailRecord | undefined;
          const recordKey = typeof record?.key === "string"
            ? record.key
            : typeof cursor.key === "string"
              ? cursor.key
              : undefined;
          if (recordKey !== undefined) {
            loaded.set(recordKey, toStoredMetadata(record));
          }
          cursor.continue();
          return;
        }
        onSuccess(loaded);
      } catch (reason) {
        onError(reason);
      }
    };
    cursorRequest.onerror = () => onError(cursorRequest.error ?? null);
    return;
  }

  const allRequest = store.getAll();
  allRequest.onsuccess = () => {
    try {
      const records = (allRequest.result as StoredThumbnailRecord[] | undefined) ?? [];
      for (const record of records) {
        if (typeof record.key === "string") {
          loaded.set(record.key, toStoredMetadata(record));
        }
      }
      onSuccess(loaded);
    } catch (reason) {
      onError(reason);
    }
  };
  allRequest.onerror = () => onError(allRequest.error ?? null);
}

/** Local previews are disposable derived data. Original documents and resources live elsewhere. */
export function createNativeThumbnailStore(): NativeThumbnailStore {
  let connection: Promise<IDBDatabase> | undefined;
  let database: IDBDatabase | undefined, disposed = false;
  let metadata: Map<string, StoredThumbnailMetadata> | undefined;
  let writeChain: Promise<void> = Promise.resolve();
  let writeEpoch = 0;
  const closed = () => new Error("预览缓存已关闭。");
  const resetMetadata = () => {
    metadata = undefined;
    writeEpoch++;
  };
  const open = () => disposed ? Promise.reject(closed()) : connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (globalThis.indexedDB === undefined) { reject(new Error("本机预览缓存不可用。")); return; }
    const request = indexedDB.open("canvas-native-thumbnails", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("previews", { keyPath: "key" });
    request.onsuccess = () => {
      // Opening is asynchronous: a Home card may have unmounted before it finishes.
      if (disposed) { request.result.close(); reject(closed()); return; }
      database = request.result; resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error("无法打开本机预览缓存。"));
  });
  const serialWrite = (run: () => Promise<void>): Promise<void> => {
    const next = writeChain.then(run, run);
    writeChain = next.then(() => undefined, () => undefined);
    return next;
  };
  return {
    dispose() {
      disposed = true;
      resetMetadata();
      database?.close();
      database = undefined;
    },
    async read(key) {
      const epoch = writeEpoch;
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction("previews", "readonly").objectStore("previews").get(key);
        request.onsuccess = () => {
          const record = request.result as StoredThumbnailRecord | undefined;
          const blob = record?.blob;
          try {
            if (blob !== undefined) verifyPng(blob);
            if (metadata !== undefined && epoch === writeEpoch) {
              if (blob === undefined) {
                metadata.delete(key);
              } else {
                const existing = metadata.get(key);
                const createdAt = typeof record?.createdAt === "number" ? record.createdAt : existing?.createdAt;
                if (createdAt !== undefined) {
                  metadata.set(key, { size: blob.size, createdAt });
                }
              }
            }
            resolve(blob);
          } catch (reason) {
            reject(reason);
          }
        };
        request.onerror = () => reject(request.error ?? new Error("无法读取本机预览缓存。"));
      });
    },
    async write(key, blob) {
      verifyPng(blob);
      return serialWrite(async () => {
        const db = await open();
        if (disposed) throw closed();
        writeEpoch++;
        try {
          await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction("previews", "readwrite");
            const store = transaction.objectStore("previews");
            let workingMetadata: Map<string, StoredThumbnailMetadata> | undefined;
            let settled = false;
            const fail = (reason: unknown) => {
              if (settled) return;
              settled = true;
              resetMetadata();
              reject(reason);
            };
            const applyPutAndEvict = (index: Map<string, StoredThumbnailMetadata>) => {
              if (settled) return;
              if (disposed) {
                try { transaction.abort(); } catch { /* ignore if transaction already finished */ }
                fail(closed());
                return;
              }
              const createdAt = Date.now();
              const putRequest = store.put({ key, blob, createdAt });
              attachRequestError(putRequest, error => fail(error ?? transaction.error ?? new Error("无法保存本机预览缓存。")));
              if (settled) return;

              // Delete and re-insert so Map order reflects write recency when Date.now() ties.
              index.delete(key);
              index.set(key, { size: blob.size, createdAt });

              const entries: ThumbnailCacheEntry[] = [];
              for (const [entryKey, entry] of index) {
                entries.push({ key: entryKey, size: entry.size, createdAt: entry.createdAt });
              }
              entries.reverse();

              for (const evictKey of selectThumbnailKeysToEvict(entries)) {
                const deleteRequest = store.delete(evictKey);
                attachRequestError(deleteRequest, error => fail(error ?? transaction.error ?? new Error("无法保存本机预览缓存。")));
                if (settled) return;
                index.delete(evictKey);
              }
              workingMetadata = index;
            };

            transaction.oncomplete = () => {
              if (settled) return;
              settled = true;
              if (!disposed && workingMetadata !== undefined) {
                metadata = workingMetadata;
              }
              resolve();
            };
            transaction.onerror = () => fail(transaction.error ?? new Error("无法保存本机预览缓存。"));
            transaction.onabort = () => fail(transaction.error ?? new Error("本机预览缓存写入已取消。"));

            if (metadata !== undefined) {
              applyPutAndEvict(new Map(metadata));
              return;
            }
            // Populate metadata once inside the active readwrite transaction so put/delete stay atomic.
            loadStoreMetadata(
              store,
              applyPutAndEvict,
              reason => fail(reason ?? transaction.error ?? new Error("无法保存本机预览缓存。")),
            );
          });
        } catch (reason) {
          resetMetadata();
          throw reason;
        }
      });
    },
  };
}
export type NativeSnapshotRenderer = (prototype: NativePrototype, port: NativeArtifactPort, signal: AbortSignal) => Promise<Uint8Array>;
export const renderNativeSnapshot: NativeSnapshotRenderer = async (prototype, port, signal) => {
  const revisionId = prototype.artifactRevisionId;
  if (revisionId === undefined) throw new Error("缩略图需要固定的已保存版本。");
  const read: NativeArtifactPort["read"] = (resource) => port.read(resource, { kind: "revision", artifactId: prototype.artifactId, revisionId });
  const options = { width: 640, height: 480, signal };
  if (prototype.kind === "poster") return (await import("@societas/poster-editor/snapshot")).renderPosterSnapshot(prototype.document.content, resource => read(resource, { kind: "revision", artifactId: prototype.artifactId, revisionId }), options);
  return (await import("@societas/scene-editor/snapshot")).renderSceneSnapshot(prototype.document.content, resource => read(resource, { kind: "revision", artifactId: prototype.artifactId, revisionId }), options);
};
// Even when Canvas sessions switch during a render, only one background renderer owns a turn.
let renderTurn: Promise<void> = Promise.resolve();
export function withNativeRenderTurn<T>(run: () => Promise<T>): Promise<T> {
  const turn = renderTurn.then(run, run);
  // Drop the resolved payload on the shared chain so PNG buffers are eligible for GC immediately.
  renderTurn = turn.then(() => undefined, () => undefined);
  return turn;
}
export class NativeThumbnailQueue {
  private readonly states = new Map<string, NativeThumbnailState>();
  private readonly queued = new Map<string, NativePrototype>();
  private readonly listeners = new Set<() => void>();
  private readonly keyListeners = new Map<string, Set<() => void>>();
  private active?: AbortController;
  private enabled = true;
  private disposed = false;
  private owners = 0;
  /** Each queue owns its store unless explicitly shared; disposal closes only owned stores. */
  constructor(
    readonly scope: NativeThumbnailScope,
    private readonly port: NativeArtifactPort,
    private readonly store: NativeThumbnailStore = createNativeThumbnailStore(),
    private readonly renderer: NativeSnapshotRenderer = renderNativeSnapshot,
    private readonly options: { maxStates?: number; ownsStore?: boolean } = {},
  ) {}
  key(prototype: NativePrototype): string | undefined { return nativeThumbnailKey(this.scope, prototype); }
  get(key: string): NativeThumbnailState { return this.states.get(key) ?? EMPTY_NATIVE_THUMBNAIL; }
  subscribe = (listener: () => void, key?: string): (() => void) => {
    if (key === undefined) {
      this.listeners.add(listener);
      return () => { this.listeners.delete(listener); };
    }
    let bucket = this.keyListeners.get(key);
    if (bucket === undefined) {
      bucket = new Set();
      this.keyListeners.set(key, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket!.delete(listener);
      if (bucket!.size === 0) this.keyListeners.delete(key);
    };
  };
  private set(key: string, state: NativeThumbnailState): void {
    if (this.disposed) return;
    const previous = this.states.get(key);
    if (previous?.url !== undefined && previous.url !== state.url) {
      URL.revokeObjectURL(previous.url);
    }
    if (this.states.has(key)) this.states.delete(key);
    this.states.set(key, state);
    const maxStates = this.options.maxStates ?? MAX_IN_MEMORY_THUMBNAIL_STATES;
    if (this.states.size > maxStates) {
      for (const [candidateKey, candidateState] of this.states) {
        if (this.states.size <= maxStates) break;
        if (candidateKey === key) continue;
        if (this.keyListeners.has(candidateKey)) continue;
        if (candidateState.url !== undefined) URL.revokeObjectURL(candidateState.url);
        this.states.delete(candidateKey);
      }
      while (this.states.size > maxStates) {
        const oldest = this.states.entries().next();
        if (oldest.done) break;
        const [evictKey, evictedState] = oldest.value;
        if (evictKey === key) break;
        if (evictedState.url !== undefined) URL.revokeObjectURL(evictedState.url);
        this.states.delete(evictKey);
      }
    }
    for (const listener of this.listeners) listener();
    const keyed = this.keyListeners.get(key);
    if (keyed !== undefined) {
      for (const listener of keyed) listener();
    }
  }
  request(prototype: NativePrototype): void {
    const key = this.key(prototype);
    if (this.disposed || key === undefined || this.states.has(key)) return;
    this.set(key, { status: "loading" });
    void this.store.read(key).then(blob => {
      if (this.disposed) return;
      if (blob !== undefined) { this.set(key, { status: "ready", url: URL.createObjectURL(blob) }); return; }
      this.queued.set(key, structuredClone(prototype)); this.set(key, { status: "queued" }); this.drain();
    }, (reason: unknown) => {
      if (this.disposed) return;
      this.queued.set(key, structuredClone(prototype)); this.set(key, { status: "queued", cacheWarning: reason instanceof Error ? reason.message : String(reason) }); this.drain();
    });
  }
  rejectImage(prototype: NativePrototype): void {
    const key = this.key(prototype); if (key === undefined || this.disposed) return;
    const state = this.get(key); if (state.status !== "ready") return;
    if (state.url) URL.revokeObjectURL(state.url);
    this.set(key, { status: "error", message: "无法读取已保存的预览图，请重新生成预览。" });
  }
  retry(prototype: NativePrototype): void {
    const key = this.key(prototype); if (key === undefined || this.disposed || this.get(key).status !== "error") return;
    // A retry renders from the saved source instead of rereading a damaged cached PNG.
    this.queued.set(key, structuredClone(prototype)); this.set(key, { status: "queued" }); this.drain();
  }
  retain(): () => void { this.owners++; return () => { this.owners--; queueMicrotask(() => { if (this.owners === 0) this.dispose(); }); }; }
  setEnabled(enabled: boolean): void { this.enabled = enabled; if (!enabled) this.active?.abort(); else this.drain(); }
  private drain(): void {
    if (!this.enabled || this.disposed || this.active !== undefined) return;
    const next = this.queued.entries().next().value as [string, NativePrototype] | undefined;
    if (next === undefined) return;
    const [key, prototype] = next; this.queued.delete(key);
    const controller = new AbortController(); this.active = controller;
    const previous = this.get(key); this.set(key, { ...previous, status: "rendering" });
    void withNativeRenderTurn(async () => {
      controller.signal.throwIfAborted();
      const bytes = await this.renderer(prototype, this.port, controller.signal); controller.signal.throwIfAborted();
      if (bytes.length > MAX_THUMBNAIL_BYTES || !PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) throw new Error("渲染器未返回有效的缩略图 PNG。");
      const blob = new Blob([new Uint8Array(bytes).buffer], { type: "image/png" });
      let cacheWarning = previous.cacheWarning;
      try { await this.store.write(key, blob); cacheWarning = undefined; } catch (reason) { cacheWarning = reason instanceof Error ? reason.message : String(reason); }
      controller.signal.throwIfAborted();
      this.set(key, { status: "ready", url: URL.createObjectURL(blob), ...(cacheWarning === undefined ? {} : { cacheWarning }) });
    }).catch((reason: unknown) => {
      if (this.disposed) return;
      if (controller.signal.aborted) { this.queued.set(key, prototype); this.set(key, { ...previous, status: "queued" }); }
      else this.set(key, { status: "error", message: reason instanceof Error ? reason.message : String(reason) });
    }).finally(() => { this.active = undefined; this.drain(); });
  }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.active?.abort(); for (const state of this.states.values()) if (state.url) URL.revokeObjectURL(state.url); this.states.clear(); this.listeners.clear(); this.keyListeners.clear(); this.queued.clear(); if (this.options.ownsStore !== false) this.store.dispose(); }
}
