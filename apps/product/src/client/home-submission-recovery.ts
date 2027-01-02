/** Web Home orchestration: canvas admission and generation are separate checkpoints. */
import { isDiagramType } from "@societas/prototype-artifacts/light";
import { generationImageBytes, generationImageReferences, type GenerationImageAttachment } from "./generation-image-attachments.js";
import type { GenerationRequest, WorkspaceSnapshot } from "./model.js";
import type { PrototypeGenerationResult } from "./product-adapter.js";
import type { CanvasSession } from "./canvas-sessions.js";
import { isCanvasDeletedError, localizeSubmissionError } from "./submission-error-locale.js";
import { submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store.js";

type HomeGeneration = Omit<GenerationRequest, "onProgress" | "onInteraction"> & { contextRevisionId: string; artifactKind: NonNullable<GenerationRequest["artifactKind"]>; scope: "canvas" };
export interface HomeSubmissionRequest { canvas: { canvasId: string; title: string; intent: string }; generation: HomeGeneration }
const object = (raw: unknown): Record<string, unknown> => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("原创建请求格式无效；输入仍保留。");
  return raw as Record<string, unknown>;
};
const text = (raw: unknown, maximum = 500): string => {
  if (typeof raw !== "string" || !raw.trim() || raw.length > maximum) throw new Error("原创建请求缺少有效身份或内容；输入仍保留。");
  return raw;
};
const fields = (raw: Record<string, unknown>, allowed: string[]) => {
  if (Object.keys(raw).some(key => !allowed.includes(key))) throw new Error("原创建请求包含不支持的字段；原记录没有改变。");
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
// The browser checks retained data correspondence. Authoritative uploaded pixel
// validation remains on the server; never bundle its Node image decoder here.
function images(raw: unknown): GenerationImageAttachment[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 4) throw new Error("原图片列表无效。");
  let total = 0;
  const result = raw.map(value => {
    const image = object(value); fields(image, ["revisionId", "name", "role", "mediaType", "base64", "width", "height"]);
    const revisionId = text(image.revisionId, 320), name = text(image.name, 240);
    if (image.role !== "reference" && image.role !== "asset" || image.mediaType !== "image/png" && image.mediaType !== "image/jpeg" && image.mediaType !== "image/webp" || typeof image.base64 !== "string" || !image.base64 || image.base64.length > 2_796_204 || image.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.base64) || !Number.isSafeInteger(image.width) || Number(image.width) < 1 || !Number.isSafeInteger(image.height) || Number(image.height) < 1) throw new Error("原图片数据格式无效。");
    if (btoa(atob(image.base64)) !== image.base64) throw new Error("原图片编码无效。");
    const parsed: GenerationImageAttachment = { revisionId, name, role: image.role, mediaType: image.mediaType, base64: image.base64, width: Number(image.width), height: Number(image.height) };
    const bytes = generationImageBytes(parsed); total += bytes;
    if (bytes > 2 * 1024 * 1024 || total > 6 * 1024 * 1024) throw new Error("原图片超过保留限制。");
    return parsed;
  });
  if (new Set(result.map(image => image.revisionId)).size !== result.length) throw new Error("原图片引用重复。");
  return result;
}
function imageReferences(raw: unknown) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 4) throw new Error("原图片引用列表无效。");
  return raw.map(value => {
    const reference = object(value); fields(reference, ["revisionId", "name", "role"]);
    if (reference.role !== "reference" && reference.role !== "asset") throw new Error("原图片引用用途无效。");
    return { revisionId: text(reference.revisionId, 320), name: text(reference.name, 240), role: reference.role };
  });
}
function input(scope: SubmissionRecoveryScope, raw: unknown, draft: SubmissionRecoveryDraft): HomeSubmissionRequest {
  submissionRecoveryScopeKey(scope);
  if (scope.boardId !== undefined) throw new Error("首页创建记录不能归属于另一已有画布。");
  const request = object(raw), canvas = object(request.canvas), generation = object(request.generation);
  fields(request, ["canvas", "generation"]); fields(canvas, ["canvasId", "title", "intent"]);
  fields(generation, ["prompt", "artifactKind", "scope", "placeholderId", "anchor", "selectedNodeIds", "contextRevisionId", "artifactReferences", "imageReferences", "referenceImages", "purpose"]);
  const canvasId = text(canvas.canvasId), title = text(canvas.title), intent = text(canvas.intent, 20_000);
  text(generation.placeholderId); text(generation.contextRevisionId);
  if (generation.prompt !== intent || draft.prompt !== intent || generation.scope !== "canvas") throw new Error("首页草稿与原始需求或范围不一致。");
  const kind = generation.artifactKind;
  if (kind !== "web" && kind !== "mobile" && kind !== "diagram" && kind !== "poster" && kind !== "scene" && !isDiagramType(kind)) throw new Error("原创建请求的作品类型无效。");
  const anchor = object(generation.anchor); fields(anchor, ["x", "y"]);
  if (typeof anchor.x !== "number" || !Number.isFinite(anchor.x) || typeof anchor.y !== "number" || !Number.isFinite(anchor.y)) throw new Error("原创建请求的位置无效。");
  if (!Array.isArray(generation.selectedNodeIds) || generation.selectedNodeIds.length !== 0 || draft.artifactReferences.length !== 0 || generation.artifactReferences !== undefined && (!Array.isArray(generation.artifactReferences) || generation.artifactReferences.length !== 0)) throw new Error("首页创建请求不能混入另一个画布的选择或引用。");
  if (generation.purpose !== undefined && generation.purpose !== "design" && generation.purpose !== "prototype") throw new Error("原创建请求的生成用途无效。");
  const originals = images(generation.referenceImages), references = imageReferences(generation.imageReferences);
  if (!equal(originals, images(draft.images)) || !equal(references, generationImageReferences(originals))) throw new Error("原图片或已上传引用不一致；没有重新上传或更改原请求。");
  // Keep the caller's exact serialized field presence/order. The existing Web
  // adapter builds the same transport body on every explicit replay.
  return JSON.parse(JSON.stringify({ canvas: { canvasId, title, intent }, generation })) as HomeSubmissionRequest;
}
export async function prepareHomeSubmission(store: SubmissionRecoveryStore, scope: SubmissionRecoveryScope, request: HomeSubmissionRequest, draft: SubmissionRecoveryDraft, options?: { allowUnreadableHomeRecords?: boolean }) {
  const frozen = input(scope, request, draft);
  return store.prepare({ id: frozen.generation.placeholderId, scope, entry: "home", request: { canvas: frozen.canvas, generation: frozen.generation }, draft }, options);
}
export function readHomeSubmissionRequest(record: SubmissionRecoveryRecord): HomeSubmissionRequest {
  if (record.entry !== "home") throw new Error("这不是首页创建请求。");
  const request = input(record.scope, record.request, record.draft);
  if (record.id !== request.generation.placeholderId) throw new Error("原创建请求身份不一致。");
  return request;
}
export interface HomeSubmissionRecoveryPorts {
  /** Check the current Web actor/project and editing permission before every call. */
  authorize(scope: SubmissionRecoveryScope): void;
  /** A session interruption stops any POST that hasn't started yet. */
  canSubmit?(id: string): boolean;
  /** Wait for the same client instance before checking access for a read or delivery. */
  waitForDelivery?(): Promise<void>;
  createCanvas(input: HomeSubmissionRequest["canvas"]): Promise<CanvasSession>;
  canvasReady?(canvasId: string, record: SubmissionRecoveryRecord): void;
  /** Read saved canvas runs before replay or after failure so admitted runs hand off cleanly. */
  loadWorkspace?(canvasId: string): Promise<WorkspaceSnapshot>;
  /** Use createHttpProductAdapter({projectId, boardId: canvasId}).generate(frozen). */
  generate(canvasId: string, frozen: HomeGeneration): Promise<PrototypeGenerationResult>;
}
export interface HomeSubmissionRecoveryOutcome { record: SubmissionRecoveryRecord; result?: PrototypeGenerationResult; snapshot?: WorkspaceSnapshot; dismissed?: boolean; error?: string }
type HomeWorkspaceObservation =
  | { status: "admitted"; record: SubmissionRecoveryRecord; snapshot: WorkspaceSnapshot }
  | { status: "deleted"; record: SubmissionRecoveryRecord; message: string }
  | { status: "none" | "unavailable" };
export function createHomeSubmissionRecovery(store: SubmissionRecoveryStore, ports: HomeSubmissionRecoveryPorts) {
  const running = new Map<string, Promise<HomeSubmissionRecoveryOutcome>>();
  const reconciling = new Set<string>();
  const receivedCanvas = new Map<string, string>();
  const keyFor = (scope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(scope), text(id)]);
  const retainUnconfirmed = async (record: SubmissionRecoveryRecord, message: string): Promise<HomeSubmissionRecoveryOutcome> => {
    await ports.waitForDelivery?.();
    ports.authorize(record.scope);
    const next = await store.advance(record.scope, record.id, record.revision, { ...record.checkpoint, phase: "unconfirmed", message });
    await ports.waitForDelivery?.();
    ports.authorize(record.scope);
    return { record: next, error: message };
  };
  const inspectAdmittedWorkspace = async (
    record: SubmissionRecoveryRecord,
    source: "submission" | "catalog",
  ): Promise<HomeWorkspaceObservation> => {
    const { scope, id, checkpoint: { canvasId } } = record;
    if (ports.loadWorkspace === undefined || canvasId === undefined) return { status: "unavailable" };
    let snapshot: WorkspaceSnapshot;
    ports.authorize(scope);
    try {
      snapshot = await ports.loadWorkspace(canvasId);
    } catch (error) {
      if (source === "submission" && isCanvasDeletedError(error)) {
        await ports.waitForDelivery?.();
        ports.authorize(scope);
        await store.dismiss?.(scope, id, record.revision);
        return { status: "deleted", record, message: localizeSubmissionError(error, "原画布已被删除，请新建画布后重新生成。") };
      }
      return { status: "unavailable" };
    }
    if (source === "submission") await ports.waitForDelivery?.();
    ports.authorize(scope);
    if (source === "catalog" && running.has(keyFor(scope, id))) return { status: "none" };
    if (snapshot.projectId !== scope.projectId || snapshot.boardId !== canvasId) throw new Error("恢复的画布与原提交不一致，请重新打开原画布。");
    const confirmedId = record.checkpoint.generationId;
    const matches = snapshot.prototypes.filter(prototype =>
      prototype.generationPlaceholderId === id
      || prototype.id === id && prototype.generationId !== undefined
      || confirmedId !== undefined && prototype.generationId === confirmedId);
    if (matches.length > 1) throw new Error("原创建请求对应多个结果，请在原画布中检查，未重新生成。");
    const prototype = matches[0];
    if (prototype === undefined) return { status: "none" };
    const generationId = text(prototype.generationId);
    if (confirmedId !== undefined && generationId !== confirmedId) throw new Error("原生成回执身份发生变化，未重新生成。");
    if (source === "catalog") {
      const current = await store.read(scope, id);
      ports.authorize(scope);
      if (current?.revision !== record.revision || running.has(keyFor(scope, id))) return { status: "none" };
    }
    const next = record.checkpoint.phase === "completed"
      ? record
      : await store.advance(scope, id, record.revision, { ...record.checkpoint, canvasId, generationId, phase: "completed", message: undefined });
    if (source === "submission") await ports.waitForDelivery?.();
    ports.authorize(scope);
    return { status: "admitted", record: next, snapshot };
  };
  const run = async (scope: SubmissionRecoveryScope, id: string, key: string): Promise<HomeSubmissionRecoveryOutcome> => {
    ports.authorize(scope);
    let record = await store.read(scope, id);
    if (record === undefined || record.entry !== "home") throw new Error("找不到当前账户与项目的原创建请求。");
    const request = input(scope, record.request, record.draft);
    if (record.id !== request.generation.placeholderId || record.checkpoint.canvasId !== undefined && record.checkpoint.canvasId !== request.canvas.canvasId) throw new Error("原创建请求或画布回执身份不一致；没有发送请求。");
    await ports.waitForDelivery?.();
    if (record.checkpoint.phase === "completed") {
      // A stored receipt is read-only. A reopened workspace must still match
      // the original generation and pass access checks after the read.
      const saved = await inspectAdmittedWorkspace(record, "submission");
      if (saved.status === "admitted") return { record, snapshot: saved.snapshot };
      if (saved.status === "deleted") return { record, dismissed: true, error: saved.message };
      throw new Error("暂时无法读取原生成结果，请稍后重新打开。未重新生成。");
    }
    const hadPersistedCanvas = record.checkpoint.canvasId !== undefined;
    let canvasId = record.checkpoint.canvasId ?? receivedCanvas.get(key);
    if (canvasId === undefined) {
      ports.authorize(scope);
      record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "sending" });
      if (ports.canSubmit?.(id) === false) return retainUnconfirmed(record, "连接中断，请核对原提交后继续创建。");
      try {
        ports.authorize(scope);
        const canvas = await ports.createCanvas(structuredClone(request.canvas));
        if (canvas.canvasId !== request.canvas.canvasId || canvas.projectId !== scope.projectId) throw new Error("创建回执属于另一画布或项目；原结果仍未确认。");
        canvasId = canvas.canvasId; receivedCanvas.set(key, canvasId);
      } catch (error) {
        return retainUnconfirmed(record, localizeSubmissionError(error, "无法确认画布是否已创建。"));
      }
    }
    // Persist the first receipt before generation. A later failure or restart
    // cannot fall back to creating a different canvas for the original draft.
    record = await store.advance(scope, id, record.revision, { ...record.checkpoint, canvasId, phase: "sending", message: undefined });
    receivedCanvas.delete(key);
    if (!hadPersistedCanvas && ports.canSubmit?.(id) === false) {
      return retainUnconfirmed(record, "生成请求尚未发送。请点击「继续原提交」。");
    }
    if (hadPersistedCanvas) await ports.waitForDelivery?.();
    ports.authorize(scope);
    ports.canvasReady?.(canvasId, record);
    if (hadPersistedCanvas) {
      const prior = await inspectAdmittedWorkspace(record, "submission");
      if (prior.status === "admitted") return { record: prior.record, snapshot: prior.snapshot };
      if (prior.status === "deleted") return { record: prior.record, dismissed: true, error: prior.message };
      if (prior.status === "unavailable") return retainUnconfirmed(record, "暂时无法读取原画布，未重新发送生成请求。请稍后重试。");
      if (record.checkpoint.generationId !== undefined) return retainUnconfirmed(record, "原生成已接收，暂时找不到进度或结果。未重新发送生成请求，请稍后重试。");
    }
    if (ports.canSubmit?.(id) === false) return retainUnconfirmed(record, "连接中断，本次未重新发送生成请求。请继续原提交。");
    let result: PrototypeGenerationResult;
    try {
      ports.authorize(scope);
      result = await ports.generate(canvasId, structuredClone(request.generation));
      if (result.boardId !== canvasId || result.contextRevisionId !== request.generation.contextRevisionId || result.prototype.generationId === undefined || !Number.isSafeInteger(result.boardRevision)) throw new Error("生成回执与原画布或上下文不一致；原结果仍未确认。");
    } catch (error) {
      await ports.waitForDelivery?.();
      if (isCanvasDeletedError(error)) {
        ports.authorize(scope);
        await store.dismiss?.(scope, id, record.revision);
        return { record, dismissed: true, error: localizeSubmissionError(error, "原画布已被删除，请新建画布后重新生成。") };
      }
      const afterFailure = await inspectAdmittedWorkspace(record, "submission");
      if (afterFailure.status === "admitted") return { record: afterFailure.record, snapshot: afterFailure.snapshot };
      if (afterFailure.status === "deleted") return { record: afterFailure.record, dismissed: true, error: afterFailure.message };
      return retainUnconfirmed(record, localizeSubmissionError(error, "画布已创建，但无法确认原生成结果。"));
    }
    record = await store.advance(scope, id, record.revision, { ...record.checkpoint, generationId: result.prototype.generationId, phase: "completed", message: undefined });
    await ports.waitForDelivery?.();
    ports.authorize(scope);
    return { record, result };
  };
  return {
    async reconcile(record: SubmissionRecoveryRecord, session: CanvasSession): Promise<boolean> {
      if (record.entry !== "home" || record.checkpoint.phase === "completed"
        || session.projectId !== record.scope.projectId || session.canvasId !== record.checkpoint.canvasId) return false;
      const activity = session.generationActivity;
      if (session.prototypeCount === 0 && (activity === undefined || activity.running + activity.interrupted + activity.failed === 0)) return false;
      const key = keyFor(record.scope, record.id);
      const revisionKey = `${key}:${record.revision}`;
      if (running.has(key) || reconciling.has(revisionKey)) return false;
      if (readHomeSubmissionRequest(record).canvas.canvasId !== session.canvasId) throw new Error("原画布与创建回执不一致，原提交仍保留。");
      reconciling.add(revisionKey);
      try {
        const observation = await inspectAdmittedWorkspace(record, "catalog");
        return observation.status === "admitted";
      } finally {
        reconciling.delete(revisionKey);
      }
    },
    resume(scope: SubmissionRecoveryScope, id: string): Promise<HomeSubmissionRecoveryOutcome> {
      try { ports.authorize(scope); } catch (error) { return Promise.reject(error); }
      const key = keyFor(scope, id), previous = running.get(key);
      if (previous !== undefined) return previous;
      const operation = run({ ...scope }, id, key); running.set(key, operation);
      void operation.finally(() => { if (running.get(key) === operation) running.delete(key); }).catch(() => undefined);
      return operation;
    },
  };
}
