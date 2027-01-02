import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { GenerationProgressUpdate, WorkspaceSnapshot } from "./model";
import { createCanvasSessionsClient, type CanvasSession } from "./canvas-sessions";
import { createHttpProductAdapter, type PrototypeGenerationResult } from "./product-adapter";
import { localizeSubmissionError } from "./submission-error-locale";
import { createHomeSubmissionRecovery, prepareHomeSubmission, readHomeSubmissionRequest, type HomeSubmissionRecoveryOutcome, type HomeSubmissionRequest } from "./home-submission-recovery";
import { useSubmissionActivity } from "./use-submission-activity";
import { createSubmissionRecoveryStore, sameSubmissionDraft, submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope } from "./submission-recovery-store";

class HomeReadOnlyError extends Error {}

export interface HomeRecoveryCallbacks {
  retained(record: SubmissionRecoveryRecord): void;
  prepared(record: SubmissionRecoveryRecord, request: HomeSubmissionRequest): void;
  canvasReady(canvasId: string, record: SubmissionRecoveryRecord): void;
  generating(request: HomeSubmissionRequest): void;
  progress(phase: GenerationProgressUpdate): void;
  interaction(value: GenerationInteraction): void;
  completed(outcome: HomeSubmissionRecoveryOutcome, request: HomeSubmissionRequest): void;
  unconfirmed(record: SubmissionRecoveryRecord, message: string, options?: { dismissed?: boolean; accessChanged?: boolean }): void;
}

interface RunningHomeSubmission {
  record: SubmissionRecoveryRecord;
  request: HomeSubmissionRequest;
  observer: HomeRecoveryCallbacks;
  initialPauses: number;
  missedUpdate?: boolean;
  result?: PrototypeGenerationResult;
  snapshot?: WorkspaceSnapshot;
  progress?: GenerationProgressUpdate;
  interactions: Map<string, GenerationInteraction>;
}

const deliveryKey = (record: SubmissionRecoveryRecord) => JSON.stringify([submissionRecoveryScopeKey(record.scope), record.id]);

function replayUpdates(active: RunningHomeSubmission) {
  active.missedUpdate = false;
  if (active.progress !== undefined) active.observer.progress(active.progress);
  for (const interaction of active.interactions.values()) active.observer.interaction(interaction);
}

/** The full original request is committed locally before the UI leaves Home. */
export function useHomeSubmissionRecovery({ enabled, actorId, projectId, canEdit }: { enabled: boolean; actorId?: string; projectId: string; canEdit: boolean }) {
  const store = useMemo(() => createSubmissionRecoveryStore(), []);
  const { current, pauses, waitUntilActive } = useSubmissionActivity({ enabled, actorId, projectId, canEdit }, store);
  const authorize = useCallback((scope: SubmissionRecoveryScope) => {
    const active = current.current;
    if (!active.mounted || !active.enabled || active.actorId !== scope.actorId || active.projectId !== scope.projectId || scope.boardId !== undefined) throw new Error("请返回原账户与项目，并确认仍有编辑权限后重试。");
    if (!active.canEdit) throw new HomeReadOnlyError("编辑权限发生变化，请核对本次提交的状态。");
  }, [current]);
  const scope = useMemo<SubmissionRecoveryScope | undefined>(() => enabled && actorId !== undefined ? { actorId, projectId } : undefined, [enabled, actorId, projectId]);
  const scopeKey = scope === undefined ? undefined : submissionRecoveryScopeKey(scope);
  const [listState, setListState] = useState<{ key?: string; records: SubmissionRecoveryRecord[]; message?: string; unreadable?: number }>({ records: [] });
  const [preparing, setPreparing] = useState(false);
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [waitingIds, setWaitingIds] = useState<string[]>([]);
  const preparation = useRef(false);
  const listRead = useRef(0);
  const running = useRef(new Map<string, RunningHomeSubmission>());
  const failedDeliveries = useRef(new Map<string, string>());
  const visible = useCallback((record: SubmissionRecoveryRecord) => {
    const active = current.current;
    return active.mounted && active.enabled && active.actorId === record.scope.actorId && active.projectId === record.scope.projectId;
  }, [current]);
  const refresh = useCallback(async () => {
    const read = ++listRead.current;
    if (scope === undefined || !current.current.mounted) return;
    try {
      const result = await store.list(scope);
      if (!current.current.mounted || read !== listRead.current) return;
      setListState({ key: scopeKey, unreadable: result.unreadable, records: result.records.flatMap(record => {
        const message = failedDeliveries.current.get(deliveryKey(record));
        if (record.entry !== "home" || record.checkpoint.phase === "completed" && message === undefined) return [];
        return [{ ...record, checkpoint: { ...record.checkpoint, ...(message === undefined ? {} : { message }) } }];
      }),
        ...(result.unreadable === 0 ? {} : { message: `${result.unreadable} 条本机提交记录暂时无法读取，原记录仍保留。` }) });
    } catch (error) {
      if (current.current.mounted && read === listRead.current) setListState(previous => ({ key: scopeKey, records: previous.key === scopeKey ? previous.records : [], message: error instanceof Error ? error.message : "本机提交恢复暂时不可用。" }));
    }
  }, [current, scope, scopeKey, store]);
  const refreshCurrent = useRef(refresh);
  useLayoutEffect(() => { refreshCurrent.current = refresh; }, [refresh]);
  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { window.removeEventListener("focus", onFocus); };
  }, [refresh]);

  useLayoutEffect(() => {
    for (const active of running.current.values()) {
      if (active.missedUpdate && canEdit && visible(active.record)) replayUpdates(active);
    }
  }, [canEdit, scopeKey, visible]);

  const runner = useMemo(() => createHomeSubmissionRecovery(store, {
    authorize,
    canSubmit: id => running.current.get(id)?.initialPauses === pauses.current,
    waitForDelivery: waitUntilActive,
    createCanvas: request => createCanvasSessionsClient(current.current.projectId).create(request),
    loadWorkspace: canvasId => createHttpProductAdapter({ projectId: current.current.projectId, boardId: canvasId }).loadWorkspace(),
    canvasReady: (canvasId, record) => {
      const active = running.current.get(record.id);
      if (active !== undefined) {
        active.record = record;
        if (visible(record)) active.observer.canvasReady(canvasId, record);
      }
      void refreshCurrent.current();
    },
    generate: (canvasId, frozen) => {
      const active = running.current.get(frozen.placeholderId);
      if (active === undefined) throw new Error("找不到原提交的运行记录，原请求仍保留。");
      active.observer.generating(active.request);
      return createHttpProductAdapter({ projectId: active.record.scope.projectId, boardId: canvasId }).generate({
        ...frozen,
        onProgress(phase) {
          active.progress = phase;
          if (visible(active.record) && current.current.canEdit) active.observer.progress(phase);
          else active.missedUpdate = true;
        },
        onInteraction(value) {
          active.interactions.set(value.id, value);
          setWaitingIds(ids => ids.includes(active.record.id) ? ids : [...ids, active.record.id]);
          if (visible(active.record) && current.current.canEdit) active.observer.interaction(value);
          else active.missedUpdate = true;
        },
      }).finally(() => { active.missedUpdate = false; });
    },
  }), [authorize, current, pauses, store, visible, waitUntilActive]);

  const reconcileSessions = useCallback(async (sessions: readonly CanvasSession[]) => {
    if (scopeKey === undefined || listState.key !== scopeKey || !current.current.mounted || !current.current.canEdit || listState.records.length === 0) return;
    const byCanvasId = new Map(sessions.map(session => [session.canvasId, session]));
    let changed = false;
    for (const record of listState.records) {
      const canvasId = record.checkpoint.canvasId;
      if (canvasId === undefined || running.current.has(record.id)) continue;
      const session = byCanvasId.get(canvasId);
      if (session === undefined) continue;
      try {
        if (!await runner.reconcile(record, session)) continue;
        failedDeliveries.current.delete(deliveryKey(record));
        changed = true;
      } catch (error) {
        if (visible(record) && !(error instanceof HomeReadOnlyError)) setListState(previous => {
          if (previous.key !== scopeKey || !previous.records.some(item => item.id === record.id && item.revision === record.revision)) return previous;
          return { ...previous, message: previous.message ?? localizeSubmissionError(error, "暂时无法确认原生成，原提交仍保留。") };
        });
      }
    }
    if (changed && current.current.mounted) await refreshCurrent.current();
  }, [current, listState.key, listState.records, runner, scopeKey, visible]);

  const deliver = async (active: RunningHomeSubmission, observer: HomeRecoveryCallbacks) => {
    try {
      observer.completed(active, active.request);
      failedDeliveries.current.delete(deliveryKey(active.record));
    } catch (error) {
      // Server completion is already durable. A view/load failure must expose a
      // read-only retry rather than disappear or issue another generation.
      const message = `结果已保存，但暂时未能打开画布。${localizeSubmissionError(error, "请重新打开原结果。")}`;
      failedDeliveries.current.set(deliveryKey(active.record), message);
      if (visible(active.record)) observer.unconfirmed(active.record, message);
    } finally {
      await refreshCurrent.current();
    }
  };

  const run = async (record: SubmissionRecoveryRecord, observer: HomeRecoveryCallbacks) => {
    authorize(record.scope);
    const existing = running.current.get(record.id);
    if (existing !== undefined) {
      // Reattach the view to the existing stream. Replaying UI state must never
      // replay the HTTP generation request or resurrect an answered question.
      existing.observer = observer;
      observer.prepared(existing.record, existing.request);
      if (existing.record.checkpoint.canvasId !== undefined) observer.canvasReady(existing.record.checkpoint.canvasId, existing.record);
      replayUpdates(existing);
      if (existing.snapshot !== undefined || existing.result !== undefined) await deliver(existing, observer);
      return;
    }
    const request = readHomeSubmissionRequest(record);
    const active: RunningHomeSubmission = { record, request, observer, initialPauses: pauses.current, interactions: new Map() };
    failedDeliveries.current.delete(deliveryKey(record));
    running.current.set(record.id, active);
    setRunningIds(ids => [...ids, record.id]);
    try {
      observer.prepared(record, request);
      const outcome = await runner.resume(record.scope, record.id);
      active.record = outcome.record;
      active.result = outcome.result;
      active.snapshot = outcome.snapshot;
      if (!current.current.mounted) await waitUntilActive();
      authorize(record.scope);
      if (outcome.error !== undefined) active.observer.unconfirmed(outcome.record, outcome.error, outcome.dismissed ? { dismissed: true } : undefined);
      else if (outcome.record.checkpoint.phase === "completed") await deliver(active, active.observer);
    } catch (error) {
      // Even a checkpoint-write failure must leave the locally frozen request
      // available. Never replace it with a newly allocated canvas identity.
      if (!current.current.mounted) await waitUntilActive();
      if (visible(record)) {
        const message = localizeSubmissionError(error, "无法确认本次提交结果，原请求仍保留。");
        failedDeliveries.current.set(deliveryKey(record), message);
        active.observer.unconfirmed(active.record, message, { accessChanged: error instanceof HomeReadOnlyError });
      }
    } finally {
      running.current.delete(record.id);
      setRunningIds(ids => ids.filter(id => id !== record.id));
      setWaitingIds(ids => ids.filter(id => id !== record.id));
      await refreshCurrent.current();
    }
  };
  return {
    preparing,
    runningIds,
    waitingIds,
    runningRecordForCanvas(canvasId: string) {
      return [...running.current.values()].find(active => visible(active.record) && active.request.canvas.canvasId === canvasId)?.record;
    },
    interactionAnswered(id: string) {
      for (const active of running.current.values()) {
        if (active.interactions.delete(id) && active.interactions.size === 0) setWaitingIds(ids => ids.filter(value => value !== active.record.id));
      }
    },
    records: listState.key === scopeKey ? listState.records : [],
    message: listState.key === scopeKey ? listState.message : undefined,
    unreadable: listState.key === scopeKey ? listState.unreadable ?? 0 : 0,
    refresh,
    async start(draft: SubmissionRecoveryDraft, makeRequest: () => Promise<HomeSubmissionRequest>, observer: HomeRecoveryCallbacks, options?: { allowUnreadableHomeRecords?: boolean }) {
      if (scope === undefined || preparation.current || !current.current.canEdit) return;
      authorize(scope);
      const initialPauses = pauses.current;
      preparation.current = true; setPreparing(true);
      try {
        const stored = await store.list(scope);
        if (pauses.current !== initialPauses) throw new Error("准备过程已中断，请核对当前输入和保留的提交后再试。");
        authorize(scope);
        if (stored.unreadable > 0 && options?.allowUnreadableHomeRecords !== true) throw new Error("部分本机提交记录无法读取，暂时不能确认是否已提交。原输入与记录仍保留，请重试读取，或选择保留旧记录并继续创建。");
        // A second ordinary Create click with unchanged inputs is an exact retry.
        // Search durable records before reading a newer context or allocating IDs.
        const previous = stored.records.find(record => record.entry === "home" && record.checkpoint.phase !== "completed" && sameSubmissionDraft(record.draft, draft));
        const record = previous ?? await prepareHomeSubmission(store, scope, await makeRequest(), draft, options);
        observer.retained(record);
        // A context read or local save may finish after reconnection. Keep
        // the captured request for explicit continuation in either order.
        if (pauses.current !== initialPauses) return;
        authorize(scope);
        void run(record, observer);
      } catch (error) {
        // Home already describes the current permission. Do not leave a stale
        // preparation alert behind when editing becomes available again.
        if (!(error instanceof HomeReadOnlyError)) throw error;
      } finally {
        preparation.current = false;
        setPreparing(false);
        void refreshCurrent.current();
      }
    },
    async resume(record: SubmissionRecoveryRecord, observer: HomeRecoveryCallbacks) {
      if (scope === undefined) return;
      authorize(record.scope);
      observer.retained(record);
      await run(record, observer);
    },
    async dismiss(record: SubmissionRecoveryRecord) {
      if (scope === undefined) return;
      authorize(record.scope);
      if (running.current.has(record.id)) return;
      failedDeliveries.current.delete(deliveryKey(record));
      try { await store.dismiss?.(record.scope, record.id, record.revision); }
      finally { if (current.current.mounted) await refreshCurrent.current(); }
    },
    async dismissCanvas(canvasId: string) {
      if (scope === undefined || !current.current.mounted) return;
      try {
        const stored = await store.list(scope);
        let changed = false;
        for (const record of stored.records) {
          if (record.entry !== "home" || running.current.has(record.id)) continue;
          const recordCanvasId = record.checkpoint.canvasId ?? (typeof record.request.canvas === "object" && record.request.canvas !== null ? (record.request.canvas as Record<string, unknown>)["canvasId"] : undefined);
          if (recordCanvasId !== canvasId) continue;
          failedDeliveries.current.delete(deliveryKey(record));
          await store.dismiss?.(record.scope, record.id, record.revision);
          changed = true;
        }
        if (changed && current.current.mounted) await refreshCurrent.current();
      } catch {
        // Keep Home usable even if IndexedDB is temporarily unavailable.
      }
    },
    reconcileSessions,
  };
}
