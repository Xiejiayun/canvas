/** Local request retention. Server authorization and idempotency remain authoritative. */
export interface SubmissionRecoveryScope { actorId: string; projectId: string; boardId?: string }
export interface SubmissionRecoveryDraft {
  prompt: string;
  images: Array<{ revisionId: string; name: string; role: "reference" | "asset"; mediaType: "image/png" | "image/jpeg" | "image/webp"; base64: string; width: number; height: number }>;
  artifactReferences: Array<Record<string, unknown>>;
  outputChoice?: string;
  target?: { label: string; boardElementId: string; artifactRevisionId?: string; pageId?: string; pageLabel?: string };
}
export function sameSubmissionDraft(left: SubmissionRecoveryDraft, right: SubmissionRecoveryDraft): boolean {
  const key = (draft: SubmissionRecoveryDraft) => JSON.stringify([
    draft.prompt, draft.outputChoice ?? null,
    draft.images.map(image => [image.revisionId, image.name, image.role, image.mediaType, image.base64, image.width, image.height]),
    draft.artifactReferences.map(pin => Object.entries(pin).sort(([a], [b]) => a.localeCompare(b))),
    draft.target === undefined ? null : [draft.target.label, draft.target.boardElementId, draft.target.artifactRevisionId ?? null, draft.target.pageId ?? null, draft.target.pageLabel ?? null],
  ]);
  return key(left) === key(right);
}
export interface SubmissionRecoveryInput {
  id: string;
  scope: SubmissionRecoveryScope;
  entry: "home" | "generation" | "agent";
  /** Exact prepared request data only; never callbacks, model settings or a response envelope. */
  request: Record<string, unknown>;
  draft: SubmissionRecoveryDraft;
}
export interface SubmissionRecoveryCheckpoint {
  phase: "prepared" | "sending" | "unconfirmed" | "observing" | "completed";
  message?: string;
  /** Preserve partial Home admission and Agent admission independently from observation. */
  canvasId?: string;
  taskId?: string;
  generationId?: string;
}
export interface SubmissionRecoveryRecord extends SubmissionRecoveryInput {
  schemaVersion: 1;
  revision: number;
  createdAt: string;
  updatedAt: string;
  checkpoint: SubmissionRecoveryCheckpoint;
}
export interface SubmissionRecoveryStore {
  /** Only an explicit separate-create action may proceed past unreadable Home records. */
  prepare(input: SubmissionRecoveryInput, options?: { allowUnreadableHomeRecords?: boolean }): Promise<SubmissionRecoveryRecord>;
  list(scope: SubmissionRecoveryScope): Promise<{ records: SubmissionRecoveryRecord[]; unreadable: number }>;
  read(scope: SubmissionRecoveryScope, id: string): Promise<SubmissionRecoveryRecord | undefined>;
  advance(scope: SubmissionRecoveryScope, id: string, revision: number, checkpoint: SubmissionRecoveryCheckpoint): Promise<SubmissionRecoveryRecord>;
  removeCompleted(scope: SubmissionRecoveryScope, id: string, revision: number): Promise<void>;
  dismiss?(scope: SubmissionRecoveryScope, id: string, revision: number): Promise<void>;
  close(): void;
}

const identity = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 500 || Array.from(value).some(character => character.charCodeAt(0) < 32)) throw new Error("恢复记录缺少有效身份；原输入仍保留。");
  return value;
};
export function submissionRecoveryScopeKey(scope: SubmissionRecoveryScope): string {
  return JSON.stringify([identity(scope.actorId), identity(scope.projectId), scope.boardId === undefined ? null : identity(scope.boardId)]);
}
const recordKey = (scope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(scope), identity(id)]);
function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, candidate: unknown) => {
    if (typeof candidate === "function" || typeof candidate === "symbol" || typeof candidate === "bigint") throw new Error("恢复请求必须是完整的可保存数据，不能包含回调。");
    if (typeof candidate === "number" && !Number.isFinite(candidate)) throw new Error("恢复请求包含无效数值。");
    if (candidate !== null && typeof candidate === "object" && !Array.isArray(candidate) && Object.getPrototypeOf(candidate) !== Object.prototype && Object.getPrototypeOf(candidate) !== null) throw new Error("恢复请求包含不可保存的数据类型。");
    return candidate;
  })) as T;
}
const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("本机恢复记录格式无效，原记录未删除。");
  return value as Record<string, unknown>;
};
function validCheckpoint(raw: unknown): SubmissionRecoveryCheckpoint {
  const value = object(raw);
  if (Object.keys(value).some(key => !["phase", "message", "canvasId", "taskId", "generationId"].includes(key)) || typeof value.phase !== "string" || !["prepared", "sending", "unconfirmed", "observing", "completed"].includes(value.phase)) throw new Error("恢复进度格式无效，原记录未删除。");
  if (value.message !== undefined && typeof value.message !== "string") throw new Error("恢复说明格式无效。");
  for (const key of ["canvasId", "taskId", "generationId"] as const) if (value[key] !== undefined) identity(value[key]);
  return jsonCopy(value) as unknown as SubmissionRecoveryCheckpoint;
}
function validInput(raw: unknown): SubmissionRecoveryInput {
  const value = object(raw), scope = object(value.scope) as unknown as SubmissionRecoveryScope, draft = object(value.draft);
  const id = identity(value.id); submissionRecoveryScopeKey(scope);
  if (value.entry !== "home" && value.entry !== "generation" && value.entry !== "agent") throw new Error("此提交类型暂不支持恢复；原记录未删除。");
  const request = object(value.request);
  if (typeof draft.prompt !== "string" || !Array.isArray(draft.images) || !Array.isArray(draft.artifactReferences) || draft.outputChoice !== undefined && typeof draft.outputChoice !== "string") throw new Error("恢复输入格式无效，原记录未删除。");
  let target: SubmissionRecoveryDraft["target"];
  if (draft.target !== undefined) {
    const rawTarget = object(draft.target);
    if (Object.keys(rawTarget).some(key => !["label", "boardElementId", "artifactRevisionId", "pageId", "pageLabel"].includes(key))
      || typeof rawTarget.label !== "string" || !rawTarget.label.trim() || rawTarget.label.length > 2000
      || rawTarget.pageLabel !== undefined && (typeof rawTarget.pageLabel !== "string" || rawTarget.pageLabel.length > 2000 || rawTarget.pageId === undefined)) throw new Error("恢复目标说明无效，原记录未删除。");
    target = { label: rawTarget.label, boardElementId: identity(rawTarget.boardElementId),
      ...(rawTarget.artifactRevisionId === undefined ? {} : { artifactRevisionId: identity(rawTarget.artifactRevisionId) }),
      ...(rawTarget.pageId === undefined ? {} : { pageId: identity(rawTarget.pageId) }),
      ...(rawTarget.pageLabel === undefined ? {} : { pageLabel: rawTarget.pageLabel as string }),
    };
  }
  const images = draft.images.map<SubmissionRecoveryDraft["images"][number]>(rawImage => {
    const image = object(rawImage); identity(image.revisionId); identity(image.name);
    if (image.role !== "reference" && image.role !== "asset" || image.mediaType !== "image/png" && image.mediaType !== "image/jpeg" && image.mediaType !== "image/webp" || typeof image.base64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/u.test(image.base64) || image.base64.length % 4 !== 0 || !image.base64.length || !Number.isSafeInteger(image.width) || Number(image.width) < 1 || !Number.isSafeInteger(image.height) || Number(image.height) < 1) throw new Error("恢复图片格式无效，原记录未删除。");
    return { revisionId: identity(image.revisionId), name: identity(image.name), role: image.role, mediaType: image.mediaType, base64: image.base64, width: Number(image.width), height: Number(image.height) };
  });
  return jsonCopy({ id, scope: { actorId: scope.actorId, projectId: scope.projectId, ...(scope.boardId === undefined ? {} : { boardId: scope.boardId }) }, entry: value.entry, request,
    draft: { prompt: draft.prompt, images, artifactReferences: draft.artifactReferences.map(object), ...(draft.outputChoice === undefined ? {} : { outputChoice: draft.outputChoice }), ...(target === undefined ? {} : { target }) } });
}
interface StoredRecord { key: string; scopeKey: string; value: SubmissionRecoveryRecord }
function decode(raw: unknown, scope: SubmissionRecoveryScope, id?: string): SubmissionRecoveryRecord {
  const stored = object(raw), value = object(stored.value);
  const input = validInput(value);
  if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1 || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))) throw new Error("本机恢复记录版本无效或不受支持，原记录未删除。");
  if (stored.scopeKey !== submissionRecoveryScopeKey(scope) || submissionRecoveryScopeKey(input.scope) !== stored.scopeKey || stored.key !== recordKey(input.scope, input.id) || id !== undefined && input.id !== id) throw new Error("恢复记录属于另一账户或画布，未载入。");
  return { ...input, schemaVersion: 1, revision: Number(value.revision), createdAt: value.createdAt, updatedAt: value.updatedAt, checkpoint: validCheckpoint(value.checkpoint) };
}
function pack(value: SubmissionRecoveryRecord): StoredRecord { return { key: recordKey(value.scope, value.id), scopeKey: submissionRecoveryScopeKey(value.scope), value }; }

export function createSubmissionRecoveryStore(factory: IDBFactory | undefined = globalThis.indexedDB): SubmissionRecoveryStore {
  let connection: Promise<IDBDatabase> | undefined;
  const database = () => {
    if (connection !== undefined) return connection;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      if (factory === undefined) { reject(new Error("本机提交恢复存储不可用；原输入仍保留。")); return; }
      let settled = false;
      const request = factory.open("canvas-submission-recovery", 1);
      request.onupgradeneeded = () => { const store = request.result.createObjectStore("submissions", { keyPath: "key" }); store.createIndex("scope", "scopeKey", { unique: false }); };
      const fail = (error: Error) => { settled = true; reject(error); };
      request.onerror = () => fail(request.error ?? new Error("无法打开本机提交恢复存储；原输入仍保留。"));
      request.onblocked = () => fail(new Error("本机恢复存储被旧窗口阻止；请关闭旧窗口后重试，原输入仍保留。"));
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        settled = true;
        db.onversionchange = () => { db.close(); if (connection === opening) connection = undefined; };
        resolve(db);
      };
    });
    connection = opening;
    void opening.catch(() => { if (connection === opening) connection = undefined; });
    return opening;
  };
  const transact = async <T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, done: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> => {
    const db = await database();
    return new Promise((resolve, reject) => {
      let result: T, failure: unknown;
      const tx = db.transaction("submissions", mode);
      const fail = (error: unknown) => { failure = error; tx.abort(); };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(failure ?? tx.error ?? new Error("无法保存本机恢复记录；原输入仍保留。"));
      try { operation(tx.objectStore("submissions"), value => { result = value; }, fail); } catch (error) { fail(error); }
    });
  };
  const lookup = <T>(scope: SubmissionRecoveryScope, id: string, mode: IDBTransactionMode, operation: (value: SubmissionRecoveryRecord | undefined, store: IDBObjectStore, done: (value: T) => void) => void) => transact<T>(mode, (store, done, fail) => {
    const request = store.get(recordKey(scope, id));
    request.onsuccess = () => { try { operation(request.result === undefined ? undefined : decode(request.result, scope, id), store, done); } catch (error) { fail(error); } };
  });
  return {
    async prepare(input, options) {
      const retained = validInput(input);
      const insert = (previous: SubmissionRecoveryRecord | undefined, store: IDBObjectStore, done: (record: SubmissionRecoveryRecord) => void) => {
        if (previous !== undefined) {
          const previousInput = validInput(previous);
          if (JSON.stringify(previousInput) !== JSON.stringify(retained)) throw new Error("该提交身份已用于另一份输入；原请求没有被覆盖。");
          done(previous); return;
        }
        const now = new Date().toISOString();
        const value: SubmissionRecoveryRecord = { ...retained, schemaVersion: 1, revision: 1, createdAt: now, updatedAt: now, checkpoint: { phase: "prepared" } };
        store.add(pack(value)); done(jsonCopy(value));
      };
      if (retained.entry === "home") {
        // Two tabs may prepare the same Home draft before either list read
        // finishes. Choose its retained identity in the same write transaction.
        return transact<SubmissionRecoveryRecord>("readwrite", (store, done, fail) => {
          const request = store.index("scope").getAll(submissionRecoveryScopeKey(retained.scope));
          request.onsuccess = () => {
            try {
              const records: SubmissionRecoveryRecord[] = [];
              for (const raw of request.result) {
                try { records.push(decode(raw, retained.scope)); }
                catch (error) {
                  if (options?.allowUnreadableHomeRecords !== true) throw error;
                  // Keep the original bytes and key in place. Explicit creation
                  // may continue, but cannot repair, overwrite or replay this row.
                }
              }
              const sameId = records.find(record => record.id === retained.id);
              const original = records.find(record => record.entry === "home" && record.checkpoint.phase !== "completed" && sameSubmissionDraft(record.draft, retained.draft));
              if (sameId === undefined && original !== undefined) done(original);
              else insert(sameId, store, done);
            } catch (error) { fail(error); }
          };
        });
      }
      return lookup(retained.scope, retained.id, "readwrite", insert);
    },
    list(scope) {
      return transact("readonly", (store, done) => {
        const request = store.index("scope").getAll(submissionRecoveryScopeKey(scope));
        request.onsuccess = () => {
          const records: SubmissionRecoveryRecord[] = []; let unreadable = 0;
          for (const raw of request.result) { try { records.push(decode(raw, scope)); } catch { unreadable++; } }
          records.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
          done({ records, unreadable });
        };
      });
    },
    read: (scope, id) => lookup(scope, id, "readonly", (value, _store, done) => done(value)),
    async advance(scope, id, revision, rawCheckpoint) {
      const checkpoint = validCheckpoint(rawCheckpoint);
      if (scope.boardId !== undefined && checkpoint.canvasId !== undefined && checkpoint.canvasId !== scope.boardId) throw new Error("提交回执属于另一画布，原记录未改变。");
      return lookup(scope, id, "readwrite", (previous, store, done) => {
        if (previous === undefined || previous.revision !== revision) throw new Error("提交恢复状态已变化；请重新读取，旧回调没有覆盖新状态。");
        if (previous.checkpoint.phase === "completed") throw new Error("此提交已完成，旧回调没有重新打开它。");
        for (const key of ["canvasId", "taskId", "generationId"] as const) if (previous.checkpoint[key] !== undefined && checkpoint[key] !== previous.checkpoint[key]) throw new Error("已确认的提交回执不能丢失或替换。");
        const value: SubmissionRecoveryRecord = { ...previous, revision: revision + 1, updatedAt: new Date().toISOString(), checkpoint };
        store.put(pack(value)); done(jsonCopy(value));
      });
    },
    removeCompleted: (scope, id, revision) => lookup(scope, id, "readwrite", (previous, store, done) => {
      if (previous === undefined || previous.revision !== revision || previous.checkpoint.phase !== "completed") throw new Error("未确认或已变化的提交不能清理；原记录仍保留。");
      store.delete(recordKey(scope, id)); done();
    }),
    dismiss: (scope, id, revision) => lookup(scope, id, "readwrite", (previous, store, done) => {
      if (previous !== undefined && previous.revision !== revision) throw new Error("这条提交已有新进度，未放弃。请核对更新后的记录。");
      if (previous !== undefined) store.delete(recordKey(scope, id));
      done();
    }),
    close() { const opened = connection; connection = undefined; if (opened !== undefined) void opened.then(db => db.close(), () => undefined); },
  };
}
