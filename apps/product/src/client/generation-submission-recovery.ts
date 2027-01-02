import { isDiagramType } from "@societas/prototype-artifacts/light";
import { validateArtifactReferencePins } from "@societas/project-context/pins";
import { generationImageBytes, generationImageReferences } from "./generation-image-attachments.js";
import type { GenerationRequest, WorkspaceSnapshot } from "./model.js";
import type { PrototypeGenerationResult } from "./product-adapter.js";
import { localizeSubmissionError } from "./submission-error-locale.js";
import { submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store.js";

export type RetainedGenerationRequest = Omit<GenerationRequest, "onProgress" | "onInteraction" | "desktopSessionId" | "createVariant"> & {
  scope: "canvas" | "generate-here";
  artifactKind: NonNullable<GenerationRequest["artifactKind"]>;
  contextRevisionId: string;
};
const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("原生成请求格式无效，原记录仍保留。");
  return value as Record<string, unknown>;
};
const text = (value: unknown, maximum = 500): string => {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw new Error("原生成请求缺少有效的内容或身份，原记录仍保留。");
  return value;
};
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
function requestInput(scope: SubmissionRecoveryScope, value: unknown, draft: SubmissionRecoveryDraft): RetainedGenerationRequest {
  submissionRecoveryScopeKey(scope); text(scope.boardId);
  const request = object(value);
  if (Object.keys(request).some(key => !["prompt", "purpose", "artifactKind", "scope", "placeholderId", "anchor", "contextRevisionId", "artifactReferences", "imageReferences", "referenceImages", "currentPrototype", "selectedNodeIds", "pageId", "modelId", "variantBaseRevisionId"].includes(key))) throw new Error("原生成请求包含不支持的字段，未发送请求。");
  text(request.placeholderId); text(request.contextRevisionId); text(request.prompt, 20_000);
  if (request.prompt !== draft.prompt || request.scope !== "canvas" && request.scope !== "generate-here") throw new Error("恢复草稿与原生成内容或范围不一致。");
  const kind = request.artifactKind;
  if (kind !== "mobile" && kind !== "web" && kind !== "diagram" && kind !== "poster" && kind !== "scene" && !isDiagramType(kind)) throw new Error("原生成作品类型无效。");
  if (request.purpose !== undefined && request.purpose !== "design" && request.purpose !== "prototype") throw new Error("原生成用途无效。");
  for (const key of ["pageId", "modelId", "variantBaseRevisionId"] as const) if (request[key] !== undefined) text(request[key]);
  const anchor = object(request.anchor);
  if (Object.keys(anchor).some(key => key !== "x" && key !== "y") || typeof anchor.x !== "number" || !Number.isFinite(anchor.x) || typeof anchor.y !== "number" || !Number.isFinite(anchor.y)) throw new Error("原生成位置无效。");
  if (!Array.isArray(request.selectedNodeIds) || request.selectedNodeIds.some(id => typeof id !== "string" || !id.trim())) throw new Error("原选择无效。");
  if (request.currentPrototype !== undefined) {
    const selected = object(request.currentPrototype); text(selected.id); text(selected.title);
    if (selected.artifactRevisionId !== undefined) text(selected.artifactRevisionId);
    // Creation already has an explicit kind and anchor. This captured selection
    // is context for the user, never a source of a newer request on retry.
  }
  const pins = validateArtifactReferencePins(request.artifactReferences);
  if (!equal(pins, validateArtifactReferencePins(draft.artifactReferences))) throw new Error("原作品引用与保留的输入不一致。");
  const originals = request.referenceImages ?? [], references = request.imageReferences ?? [];
  if (!Array.isArray(originals) || originals.length > 4 || !equal(originals, draft.images) || !equal(references, generationImageReferences(draft.images))) throw new Error("原图片与已上传引用不一致，没有重新上传。");
  let total = 0;
  for (const image of draft.images) {
    if (!image.base64 || btoa(atob(image.base64)) !== image.base64) throw new Error("原图片编码无效。");
    const bytes = generationImageBytes(image); total += bytes;
    if (bytes > 2 * 1024 * 1024 || total > 6 * 1024 * 1024) throw new Error("原图片超过保留限制。");
  }
  return JSON.parse(JSON.stringify(request)) as RetainedGenerationRequest;
}

export async function prepareGenerationSubmission(store: SubmissionRecoveryStore, scope: SubmissionRecoveryScope, request: RetainedGenerationRequest, draft: SubmissionRecoveryDraft) {
  const frozen = requestInput(scope, request, draft);
  return store.prepare({ id: frozen.placeholderId, scope, entry: "generation", request: { generation: frozen }, draft });
}
export function readGenerationSubmissionRequest(record: SubmissionRecoveryRecord): RetainedGenerationRequest {
  if (record.entry !== "generation" || Object.keys(record.request).some(key => key !== "generation")) throw new Error("这不是原画布生成请求。");
  const request = requestInput(record.scope, record.request.generation, record.draft);
  if (record.id !== request.placeholderId) throw new Error("原生成请求身份不一致。");
  return request;
}
export interface GenerationSubmissionOutcome {
  record: SubmissionRecoveryRecord;
  result?: PrototypeGenerationResult;
  /** An admitted run is opened through the existing saved-generation controls. */
  snapshot?: WorkspaceSnapshot;
  error?: string;
}
export interface GenerationSubmissionPorts {
  authorize(scope: SubmissionRecoveryScope): void;
  /** Wait after committing the receipt, before rechecking access to present it. */
  waitForDelivery?(): Promise<void>;
  loadWorkspace(scope: SubmissionRecoveryScope): Promise<WorkspaceSnapshot>;
  generate(scope: SubmissionRecoveryScope, request: RetainedGenerationRequest): Promise<PrototypeGenerationResult>;
}

/** An uncertain create may replay its frozen request. A known run only reads. */
export function createGenerationSubmissionRecovery(store: SubmissionRecoveryStore, ports: GenerationSubmissionPorts) {
  const running = new Map<string, Promise<GenerationSubmissionOutcome>>();
  const run = async (scope: SubmissionRecoveryScope, id: string): Promise<GenerationSubmissionOutcome> => {
    ports.authorize(scope);
    let record = await store.read(scope, id);
    if (record === undefined) throw new Error("找不到此账户与画布的原生成请求。");
    const request = readGenerationSubmissionRequest(record);
    if (record.checkpoint.phase !== "prepared") {
      // Read before replay: a lost receipt may hide a running, failed or already
      // completed server run. Opening it must not start another inference.
      ports.authorize(scope);
      const snapshot = await ports.loadWorkspace(scope);
      ports.authorize(scope);
      if (snapshot.projectId !== scope.projectId || snapshot.boardId !== scope.boardId) throw new Error("恢复的生成结果属于另一画布。");
      const confirmedId = record.checkpoint.generationId;
      const matches = snapshot.prototypes.filter(prototype => prototype.generationPlaceholderId === id || prototype.id === id && prototype.generationId !== undefined || confirmedId !== undefined && prototype.generationId === confirmedId);
      if (matches.length > 1) throw new Error("原生成对应多个结果，请在原画布中检查，未重新生成。");
      const prototype = matches[0];
      if (prototype !== undefined) {
        const generationId = text(prototype.generationId);
        if (record.checkpoint.generationId !== undefined && generationId !== record.checkpoint.generationId) throw new Error("原生成回执身份发生变化，未重新生成。");
        if (record.checkpoint.phase !== "completed") record = await store.advance(scope, id, record.revision, { phase: prototype.generationRecovery === undefined ? "completed" : "observing", generationId });
        return { record, snapshot };
      }
      if (record.checkpoint.generationId !== undefined || record.checkpoint.phase === "completed") throw new Error("原生成已接收，但暂时找不到已保存的进度或结果。请重新读取原画布，未重新生成。");
    }
    ports.authorize(scope);
    record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "sending", message: undefined });
    let result: PrototypeGenerationResult;
    try {
      ports.authorize(scope);
      result = await ports.generate(scope, structuredClone(request));
      if (result.boardId !== scope.boardId || result.contextRevisionId !== request.contextRevisionId || !Number.isSafeInteger(result.boardRevision)) throw new Error("生成回执与原画布或上下文不一致。");
      text(result.prototype.generationId);
    } catch (error) {
      const message = localizeSubmissionError(error, "尚未确认原生成的接收结果。");
      record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "unconfirmed", message });
      return { record, error: message };
    }
    record = await store.advance(scope, id, record.revision, { phase: "completed", generationId: result.prototype.generationId });
    await ports.waitForDelivery?.();
    ports.authorize(scope);
    return { record, result };
  };
  return {
    resume(scope: SubmissionRecoveryScope, id: string): Promise<GenerationSubmissionOutcome> {
      try { ports.authorize(scope); } catch (error) { return Promise.reject(error); }
      const key = JSON.stringify([submissionRecoveryScopeKey(scope), text(id)]), existing = running.get(key);
      if (existing !== undefined) return existing;
      const operation = run({ ...scope }, id); running.set(key, operation);
      void operation.finally(() => { if (running.get(key) === operation) running.delete(key); }).catch(() => undefined);
      return operation;
    },
  };
}
