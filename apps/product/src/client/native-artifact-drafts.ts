import type { PosterEditorDraft } from "@societas/poster-editor";
import type { SceneEditorDraft } from "@societas/scene-editor";
import type { LocalArtifactStorageApi, LocalDraftRecord } from "../../../desktop/src/shared/artifact-storage";

export type NativeEditorDraft = PosterEditorDraft | SceneEditorDraft;
export interface NativeDraftScope {
  actorId: string;
  projectId: string;
  boardId: string;
  placementId: string;
  artifactId: string;
  /** Persisted Desktop session identity; independent of this editor's generation. */
  desktopSessionId?: string;
}
export interface NativeDraftRecord {
  kind: "poster" | "scene";
  baseRevisionId: string;
  editSequence: number;
  updatedAt: string;
  /** The complete editor envelope, including its original ZIP, is opaque to storage. */
  draft: NativeEditorDraft;
}
export interface NativeDraftLease {
  generationId: string;
  draft?: NativeDraftRecord;
  write(checkpointSequence: number, draft: NativeDraftRecord): Promise<void>;
  clear(checkpointSequence: number): Promise<void>;
}
export interface NativeDraftStore { open(scope: NativeDraftScope): Promise<NativeDraftLease> }

export function nativeDraftKey(scope: NativeDraftScope): string {
  const identity = [scope.actorId, scope.projectId, scope.boardId, scope.placementId, scope.artifactId];
  if (identity.some(value => !value.trim())) throw new Error("草稿缺少账号、项目或画布身份，未写入本地存储。");
  return JSON.stringify(identity);
}

interface BrowserRecord { key: string; generationId: string; checkpointSequence: number; draft?: NativeDraftRecord }
function transaction<T>(database: IDBDatabase, operation: (store: IDBObjectStore, result: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction("drafts", "readwrite");
    let value: T, failed: Error | undefined;
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(failed ?? tx.error ?? new Error("本机草稿写入失败，当前编辑仍未保存。"));
    tx.onabort = () => reject(failed ?? tx.error ?? new Error("本机草稿事务中止，当前编辑仍未保存。"));
    try { operation(tx.objectStore("drafts"), result => { value = result; }, error => { failed = error; tx.abort(); }); }
    catch (error) { failed = error instanceof Error ? error : new Error(String(error)); tx.abort(); }
  });
}

/** Same-device recovery only. No raw resources or recovery ZIP enter Board/session JSON. */
export function createBrowserNativeDraftStore(factory: IDBFactory | undefined = globalThis.indexedDB): NativeDraftStore {
  let connection: Promise<IDBDatabase> | undefined;
  const database = () => connection ??= new Promise((resolve, reject) => {
    if (factory === undefined) { reject(new Error("此浏览器未提供本机草稿存储，编辑器未打开。")); return; }
    const request = factory.open("canvas-native-editor-recovery", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "key" });
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onerror = () => { connection = undefined; reject(request.error ?? new Error("无法打开本机草稿库。")); };
    request.onblocked = () => { connection = undefined; reject(new Error("本机草稿库被另一窗口阻止，请关闭旧窗口后重试。")); };
  });
  return { async open(scope) {
    const key = nativeDraftKey(scope), db = await database(), generationId = crypto.randomUUID();
    const draft = await transaction<NativeDraftRecord | undefined>(db, (store, result) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const previous = request.result as BrowserRecord | undefined;
        const next: BrowserRecord = { key, generationId, checkpointSequence: 0, ...(previous?.draft === undefined ? {} : { draft: previous.draft }) };
        store.put(next); result(next.draft);
      };
    });
    const update = (checkpointSequence: number, next: NativeDraftRecord | undefined) => transaction<void>(db, (store, result, fail) => {
      if (!Number.isSafeInteger(checkpointSequence) || checkpointSequence < 1) throw new Error("草稿序号无效。");
      const request = store.get(key);
      request.onsuccess = () => {
        const previous = request.result as BrowserRecord | undefined;
        // A reopened placement or a later checkpoint always wins over a delayed cleanup.
        if (previous?.generationId !== generationId) { fail(new Error("此实例已在另一窗口重新打开；旧会话草稿没有覆盖新会话。")); return; }
        if (previous.checkpointSequence >= checkpointSequence) { result(); return; }
        store.put({ key, generationId, checkpointSequence, ...(next === undefined ? {} : { draft: next }) } satisfies BrowserRecord); result();
      };
    });
    return { generationId, ...(draft === undefined ? {} : { draft }), write: update, clear: sequence => update(sequence, undefined) };
  } };
}

export function createDesktopNativeDraftStore(api: LocalArtifactStorageApi): NativeDraftStore {
  return { async open(scope) {
    nativeDraftKey(scope);
    if (!scope.desktopSessionId) throw new Error("桌面草稿缺少已保存会话身份。");
    const target = { sessionId: scope.desktopSessionId, placementId: scope.placementId, artifactId: scope.artifactId };
    const opened = await api.openDraft(target);
    const read = (record: LocalDraftRecord): NativeDraftRecord => {
      let raw = "";
      for (let offset = 0; offset < record.bytes.length; offset += 16384) raw += String.fromCharCode(...record.bytes.subarray(offset, offset + 16384));
      const base = { placementId: scope.placementId, baseRevisionId: record.baseRevisionId, editSequence: record.editSequence, bytesBase64: btoa(raw) };
      let draft: NativeEditorDraft;
      if (record.kind === "poster" && record.encoding.startsWith("canvas-poster-editor-draft/1:")) draft = { ...base, format: "canvas-poster-editor-draft/1", encoding: record.encoding.slice("canvas-poster-editor-draft/1:".length) };
      else if (record.kind === "scene" && record.encoding === "canvas-scene-editor-draft/1") draft = { ...base, format: "canvas-scene-editor-draft/1" };
      else throw new Error("本机草稿封装版本不受支持；原始数据仍保留。");
      return { kind: record.kind, baseRevisionId: record.baseRevisionId, editSequence: record.editSequence, updatedAt: record.updatedAt, draft };
    };
    return {
      generationId: opened.generationId,
      ...(opened.draft === undefined ? {} : { draft: read(opened.draft) }),
      async write(checkpointSequence, record) {
        const encoding = record.draft.format === "canvas-poster-editor-draft/1" ? `${record.draft.format}:${record.draft.encoding}` : record.draft.format;
        const bytes = Uint8Array.from(atob(record.draft.bytesBase64), character => character.charCodeAt(0));
        await api.writeDraft({ ...target, generationId: opened.generationId, checkpointSequence, kind: record.kind, baseRevisionId: record.baseRevisionId, editSequence: record.editSequence, encoding, bytes });
      },
      clear: checkpointSequence => api.clearDraft({ ...target, generationId: opened.generationId, checkpointSequence }),
    };
  } };
}
