/** Durable Agent receipt acquisition is separate from observation. */
import { decodeAgentLifecycleRequest } from "../../../../packages/agent-lifecycle-transport/src/decode.js";
import { validateSelectionProjection } from "../../../../packages/agent-contracts/src/validators.js";
import { validateArtifactReferencePins } from "@societas/project-context/pins";
import { generationImageReferences } from "./generation-image-attachments.js";
import type { CreateTaskInput, DurableTaskAttempt } from "./lifecycle-api.js";
import { submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store.js";

const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("本机提交记录无效，原记录仍保留。");
  return value as Record<string, unknown>;
};
const text = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error("本机提交身份无效，原记录仍保留。");
  return value;
};

function requestInput(scope: SubmissionRecoveryScope, raw: unknown): CreateTaskInput {
  submissionRecoveryScopeKey(scope);
  const boardId = text(scope.boardId);
  const decoded = decodeAgentLifecycleRequest({ method: "POST", path: `/api/boards/${encodeURIComponent(boardId)}/agent-tasks`, body: raw });
  if (decoded.kind !== "create") throw new Error("恢复请求不是任务创建请求。");
  const input = decoded.body;
  text(input.capability); text(input.idempotencyKey); text(input.contextRevisionId);
  object(input.structuredIntent); validateSelectionProjection(input.selectionProjection);
  if (input.visibility !== "private" && input.visibility !== "shared" || !Number.isSafeInteger(input.baseBoardRevision) || input.baseBoardRevision < 0 || input.selectionProjection.pinnedContextRevisionId !== input.contextRevisionId) throw new Error("恢复请求的原始版本或权限格式无效。");
  if (input.rawPromptRef !== undefined) text(input.rawPromptRef);
  if (input.designSystemRevisionId !== undefined) text(input.designSystemRevisionId);
  return structuredClone(input);
}

function assertDraftMatches(input: CreateTaskInput, draft: SubmissionRecoveryDraft) {
  if (input.structuredIntent.goal !== draft.prompt) throw new Error("恢复草稿与原任务要求不一致；输入未清空。");
  if (draft.target !== undefined && (input.selectionProjection.selectedElementIds.length !== 1
    || draft.target.boardElementId !== input.selectionProjection.selectedElementIds[0]
    || draft.target.artifactRevisionId !== (input.selectionProjection.selectedArtifactRevisionId ?? input.structuredIntent.artifactRevisionId)
    || draft.target.pageId !== (input.selectionProjection.selectedPageId ?? input.structuredIntent.pageId))) throw new Error("恢复目标与原任务范围不一致；输入未清空。");
  const requestPins = validateArtifactReferencePins(input.structuredIntent.artifactReferences), draftPins = validateArtifactReferencePins(draft.artifactReferences);
  const rawImages = input.structuredIntent.imageReferences ?? [];
  if (!Array.isArray(rawImages)) throw new Error("原任务图片引用无效；输入未清空。");
  const imageReferences = rawImages.map(raw => { const image = object(raw); return { revisionId: text(image.revisionId), name: text(image.name), role: image.role }; });
  if (JSON.stringify(requestPins) !== JSON.stringify(draftPins) || JSON.stringify(imageReferences) !== JSON.stringify(generationImageReferences(draft.images))) throw new Error("恢复草稿的图片或引用与原任务不一致；输入未清空。");
}

export async function prepareAgentSubmission(store: SubmissionRecoveryStore, scope: SubmissionRecoveryScope, input: CreateTaskInput, draft: SubmissionRecoveryDraft): Promise<SubmissionRecoveryRecord> {
  const frozen = requestInput(scope, input);
  assertDraftMatches(frozen, draft);
  return store.prepare({ id: frozen.idempotencyKey, scope, entry: "agent", request: { input: frozen }, draft });
}

export type AgentTaskObservation = "terminal" | "interrupted";

export interface AgentSubmissionRecoveryPorts {
  /** Must check the current actor, canvas and editing permission every time called. */
  authorize(scope: SubmissionRecoveryScope): void;
  createTask(boardId: string, input: CreateTaskInput): Promise<DurableTaskAttempt>;
  /** Wait only for a read of an admitted task. Never defer a create past its authorization. */
  waitForObservation?(): Promise<void>;
  /** A superseded/aborted observer is not a terminal task. Never create/retry here. */
  observeTask(boardId: string, taskId: string): Promise<AgentTaskObservation>;
}
export interface AgentSubmissionRecoveryOutcome {
  record: SubmissionRecoveryRecord;
  error?: string;
}

export function createAgentSubmissionRecovery(store: SubmissionRecoveryStore, ports: AgentSubmissionRecoveryPorts) {
  const running = new Map<string, Promise<AgentSubmissionRecoveryOutcome>>();
  // If saving a received task ID fails, retain it for this process as well as
  // retaining the frozen request on disk. A later explicit call retries saving
  // that receipt before observation; it does not create the task again.
  const received = new Map<string, string>();
  const run = async (scope: SubmissionRecoveryScope, id: string, key: string): Promise<AgentSubmissionRecoveryOutcome> => {
    ports.authorize(scope);
    let record = await store.read(scope, id);
    if (record === undefined || record.entry !== "agent" || Object.keys(record.request).some(key => key !== "input")) throw new Error("找不到此账户和画布的原任务请求；没有发送新任务。");
    const input = requestInput(scope, record.request.input);
    if (record.id !== input.idempotencyKey || record.draft.prompt !== input.structuredIntent.goal) throw new Error("原任务请求身份不一致；记录仍保留。");
    assertDraftMatches(input, record.draft);
    const boardId = scope.boardId!;
    if (record.checkpoint.phase === "completed") {
      if (record.checkpoint.taskId === undefined) throw new Error("原任务缺少已确认编号；记录仍保留。");
      try {
        await ports.waitForObservation?.();
        ports.authorize(scope);
        const observation = await ports.observeTask(boardId, record.checkpoint.taskId);
        if (observation !== "terminal") throw new Error("原任务的结果尚未读取完成，请再次查看。");
        ports.authorize(scope);
        return { record };
      } catch (error) { return { record, error: error instanceof Error ? error.message : "原任务结果暂时无法读取。" }; }
    }
    let taskId = record.checkpoint.taskId ?? received.get(key);
    if (taskId === undefined) {
      ports.authorize(scope);
      record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "sending" });
      try {
        ports.authorize(scope);
        const created = await ports.createTask(boardId, input), task = created.task.task;
        if (task.projectId !== scope.projectId || task.boardId !== boardId || (task.requestedByActorId ?? task.actorId) !== scope.actorId) throw new Error("返回的任务属于另一账户或画布；原提交结果仍未确认。");
        taskId = text(task.id); received.set(key, taskId);
      } catch (error) {
        const message = error instanceof Error ? error.message : "无法确认任务是否已接收。";
        record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "unconfirmed", message });
        return { record, error: message };
      }
    }
    // This write must succeed before monitorTask. Even an immediate monitor
    // error must leave enough state to read the admitted task after a reload.
    record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "observing", taskId, message: undefined });
    received.delete(key);
    try {
      await ports.waitForObservation?.();
      ports.authorize(scope);
      const observation = await ports.observeTask(boardId, taskId);
      if (observation !== "terminal") throw new Error("任务已接收，但观察已中断；可以继续查看原任务的进度。");
      ports.authorize(scope);
    } catch (error) {
      const message = error instanceof Error ? error.message : "任务已接收，但暂时无法读取进度。";
      record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "observing", message });
      return { record, error: message };
    }
    record = await store.advance(scope, id, record.revision, { ...record.checkpoint, phase: "completed", message: undefined });
    return { record };
  };
  return {
    resume(scope: SubmissionRecoveryScope, id: string): Promise<AgentSubmissionRecoveryOutcome> {
      try { ports.authorize(scope); } catch (error) { return Promise.reject(error); }
      const key = JSON.stringify([submissionRecoveryScopeKey(scope), text(id)]);
      const existing = running.get(key);
      if (existing !== undefined) return existing;
      const operation = run({ ...scope }, id, key);
      running.set(key, operation);
      void operation.finally(() => { if (running.get(key) === operation) running.delete(key); }).catch(() => undefined);
      return operation;
    },
  };
}
