import type { NativePrototype } from "./model";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { NativeDraftScope } from "./native-artifact-drafts";

export type NativeThumbnailScope = Pick<NativeDraftScope, "actorId" | "projectId" | "desktopSessionId">;
export interface NativeThumbnailStore { read(key: string): Promise<Blob | undefined>; write(key: string, value: Blob): Promise<void>; dispose(): void }
export interface NativeThumbnailState { status: "idle" | "loading" | "queued" | "rendering" | "ready" | "error"; url?: string; message?: string; cacheWarning?: string }
export const EMPTY_NATIVE_THUMBNAIL: NativeThumbnailState = Object.freeze({ status: "idle" });
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
export function nativeThumbnailKey(scope: NativeThumbnailScope, prototype: NativePrototype): string | undefined {
  return prototype.artifactRevisionId === undefined ? undefined : JSON.stringify(["native-png/1", scope.actorId, scope.projectId, scope.desktopSessionId ?? null, prototype.kind, prototype.artifactId, prototype.artifactRevisionId]);
}
function verifyPng(blob: Blob): void { if (blob.type !== "image/png" || blob.size < 8 || blob.size > MAX_THUMBNAIL_BYTES) throw new Error("缩略图缓存格式或大小无效。"); }

/** Local previews are disposable derived data. Original documents and resources live elsewhere. */
export function createNativeThumbnailStore(): NativeThumbnailStore {
  let connection: Promise<IDBDatabase> | undefined;
  let database: IDBDatabase | undefined, disposed = false;
  const closed = () => new Error("预览缓存已关闭。");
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
  return {
    dispose() { disposed = true; database?.close(); database = undefined; },
    async read(key) {
      const database = await open();
      return new Promise((resolve, reject) => {
        const request = database.transaction("previews", "readonly").objectStore("previews").get(key);
        request.onsuccess = () => { const blob = (request.result as { blob?: Blob } | undefined)?.blob; try { if (blob !== undefined) verifyPng(blob); resolve(blob); } catch (reason) { reject(reason); } };
        request.onerror = () => reject(request.error ?? new Error("无法读取本机预览缓存。"));
      });
    },
    async write(key, blob) {
      verifyPng(blob); const database = await open();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("previews", "readwrite"), store = transaction.objectStore("previews");
        store.put({ key, blob, createdAt: Date.now() });
        const all = store.getAll();
        all.onsuccess = () => {
          const records = (all.result as Array<{ key: string; blob: Blob; createdAt: number }>).sort((left, right) => right.createdAt - left.createdAt);
          let size = 0;
          for (let index = 0; index < records.length; index++) { const record = records[index]!; size += record.blob.size; if (index >= 100 || size > 64 * 1024 * 1024) store.delete(record.key); }
        };
        transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error ?? new Error("无法保存本机预览缓存。")); transaction.onabort = () => reject(transaction.error ?? new Error("本机预览缓存写入已取消。"));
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
  if (prototype.kind === "poster") return (await import("@societas/poster-editor")).renderPosterSnapshot(prototype.document.content, resource => read(resource, { kind: "revision", artifactId: prototype.artifactId, revisionId }), options);
  return (await import("@societas/scene-editor")).renderSceneSnapshot(prototype.document.content, resource => read(resource, { kind: "revision", artifactId: prototype.artifactId, revisionId }), options);
};
// Even when Canvas sessions switch during a render, only one background renderer owns a turn.
let renderTurn: Promise<unknown> = Promise.resolve();
function serialRender<T>(run: () => Promise<T>): Promise<T> { const turn = renderTurn.then(run, run); renderTurn = turn; return turn; }
export class NativeThumbnailQueue {
  private readonly states = new Map<string, NativeThumbnailState>();
  private readonly queued = new Map<string, NativePrototype>();
  private readonly listeners = new Set<() => void>();
  private active?: AbortController;
  private enabled = true;
  private disposed = false;
  private owners = 0;
  /** Each queue owns its store; disposal closes its connection without deleting cached PNGs. */
  constructor(readonly scope: NativeThumbnailScope, private readonly port: NativeArtifactPort, private readonly store: NativeThumbnailStore = createNativeThumbnailStore(), private readonly renderer: NativeSnapshotRenderer = renderNativeSnapshot) {}
  key(prototype: NativePrototype): string | undefined { return nativeThumbnailKey(this.scope, prototype); }
  get(key: string): NativeThumbnailState { return this.states.get(key) ?? EMPTY_NATIVE_THUMBNAIL; }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private set(key: string, state: NativeThumbnailState): void { if (this.disposed) return; this.states.set(key, state); for (const listener of this.listeners) listener(); }
  request(prototype: NativePrototype): void {
    const key = this.key(prototype);
    if (this.disposed || key === undefined || this.states.has(key)) return;
    const saved = structuredClone(prototype); this.set(key, { status: "loading" });
    void this.store.read(key).then(blob => {
      if (this.disposed) return;
      if (blob !== undefined) { this.set(key, { status: "ready", url: URL.createObjectURL(blob) }); return; }
      this.queued.set(key, saved); this.set(key, { status: "queued" }); this.drain();
    }, (reason: unknown) => {
      if (this.disposed) return;
      this.queued.set(key, saved); this.set(key, { status: "queued", cacheWarning: reason instanceof Error ? reason.message : String(reason) }); this.drain();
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
    void serialRender(async () => {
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
  dispose(): void { if (this.disposed) return; this.disposed = true; this.active?.abort(); for (const state of this.states.values()) if (state.url) URL.revokeObjectURL(state.url); this.listeners.clear(); this.queued.clear(); this.store.dispose(); }
}
