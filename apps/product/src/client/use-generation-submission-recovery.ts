import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { GenerationProgressUpdate } from "./model";
import { createHttpProductAdapter } from "./product-adapter";
import { localizeSubmissionError } from "./submission-error-locale";
import { createGenerationSubmissionRecovery, prepareGenerationSubmission, readGenerationSubmissionRequest, type GenerationSubmissionOutcome, type RetainedGenerationRequest } from "./generation-submission-recovery";
import { createSubmissionRecoveryStore, submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope } from "./submission-recovery-store";

export interface GenerationRecoveryCallbacks {
  sending(record: SubmissionRecoveryRecord, request: RetainedGenerationRequest): void;
  progress(record: SubmissionRecoveryRecord, update: GenerationProgressUpdate): void;
  interaction(record: SubmissionRecoveryRecord, value: GenerationInteraction): void;
  completed(outcome: GenerationSubmissionOutcome): void;
  failed(record: SubmissionRecoveryRecord, message: string): void;
}
interface RunningSubmission {
  record: SubmissionRecoveryRecord;
  request: RetainedGenerationRequest;
  observer: GenerationRecoveryCallbacks;
  sending: boolean;
  progress?: GenerationProgressUpdate;
  missedUpdate?: boolean;
  interactions: Map<string, GenerationInteraction>;
}
const keyFor = (scope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(scope), id]);

function replayUpdates(running: RunningSubmission) {
  running.missedUpdate = false;
  if (running.progress !== undefined) running.observer.progress(running.record, running.progress);
  for (const interaction of running.interactions.values()) running.observer.interaction(running.record, interaction);
}

export function useGenerationSubmissionRecovery(options: {
  enabled: boolean;
  scope?: SubmissionRecoveryScope;
  canEdit: boolean;
  reconcileUnconfirmed(ids: string[]): void;
}) {
  const store = useMemo(() => createSubmissionRecoveryStore(), []);
  const current = useRef({ ...options, mounted: true });
  useLayoutEffect(() => { current.current = { ...options, mounted: true }; });
  // Activity disconnects effects while the account and membership are rechecked.
  // Only the original component can wake its callbacks. Each still checks scope.
  const deliveries = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    for (const resume of deliveries.current) resume();
    deliveries.current.clear();
    return () => { current.current.mounted = false; store.close(); };
  }, [store]);
  const waitForDelivery = useCallback(async () => {
    while (!current.current.mounted) await new Promise<void>(resume => deliveries.current.add(resume));
  }, []);
  const visible = useCallback((scope: SubmissionRecoveryScope) => {
    const active = current.current;
    return active.mounted && active.enabled && active.scope !== undefined && submissionRecoveryScopeKey(active.scope) === submissionRecoveryScopeKey(scope);
  }, []);
  const authorize = useCallback((scope: SubmissionRecoveryScope) => {
    if (!visible(scope) || !current.current.canEdit) throw new Error("请返回原账户和画布，并确认仍有编辑权限。原生成请求保留在本机。");
  }, [visible]);
  const scopeKey = options.scope === undefined ? undefined : submissionRecoveryScopeKey(options.scope);
  const [listing, setListing] = useState<{ key?: string; records: SubmissionRecoveryRecord[]; message?: string }>({ records: [] });
  const [runningIds, setRunningIds] = useState<string[]>([]), [waitingIds, setWaitingIds] = useState<string[]>([]);
  const failures = useRef(new Map<string, { revision: number; message: string }>()), active = useRef(new Map<string, RunningSubmission>());
  const reads = useRef(0), preparing = useRef(false);
  const refresh = useCallback(async () => {
    const { scope, reconcileUnconfirmed } = current.current, read = ++reads.current;
    if (scope === undefined || !visible(scope)) return;
    const key = submissionRecoveryScopeKey(scope);
    try {
      const result = await store.list(scope);
      if (!visible(scope) || read !== reads.current) return;
      const records = result.records.filter(record => record.entry === "generation").map(record => {
        const failure = failures.current.get(keyFor(scope, record.id));
        return failure?.revision !== record.revision ? record : { ...record, checkpoint: { ...record.checkpoint, message: failure.message } };
      });
      setListing({ key, records, ...(result.unreadable === 0 ? {} : { message: `${result.unreadable} 条本机提交暂时无法读取，原记录仍保留。` }) });
      if (result.unreadable === 0) reconcileUnconfirmed(records.filter(record => record.checkpoint.generationId === undefined).map(record => record.id));
    } catch (error) {
      if (visible(scope) && read === reads.current) setListing(previous => ({ key, records: previous.key === key ? previous.records : [], message: error instanceof Error ? error.message : "无法读取本机原生成请求。" }));
    }
  }, [store, visible]);
  useEffect(() => {
    void refresh(); const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus); return () => window.removeEventListener("focus", onFocus);
  }, [options.enabled, scopeKey, refresh]);
  useLayoutEffect(() => {
    for (const running of active.current.values()) {
      if (running.missedUpdate && current.current.canEdit && visible(running.record.scope)) replayUpdates(running);
    }
  }, [options.canEdit, options.enabled, scopeKey, visible]);
  const runner = useMemo(() => createGenerationSubmissionRecovery(store, {
    authorize, waitForDelivery,
    loadWorkspace: scope => createHttpProductAdapter({ projectId: scope.projectId, boardId: scope.boardId }).loadWorkspace(),
    generate: (scope, request) => {
      const running = active.current.get(keyFor(scope, request.placeholderId));
      if (running === undefined) throw new Error("找不到原生成的运行状态，未发送请求。");
      running.sending = true;
      if (visible(scope)) running.observer.sending(running.record, request);
      return createHttpProductAdapter({ projectId: scope.projectId, boardId: scope.boardId }).generate({
        ...request,
        onProgress(update) {
          running.progress = update;
          if (visible(scope)) running.observer.progress(running.record, update);
          else running.missedUpdate = true;
        },
        onInteraction(value) {
          running.interactions.set(value.id, value);
          setWaitingIds(ids => ids.includes(running.record.id) ? ids : [...ids, running.record.id]);
          if (visible(scope) && current.current.canEdit) running.observer.interaction(running.record, value);
          else running.missedUpdate = true;
        },
      }).finally(() => { running.missedUpdate = false; });
    },
  }), [authorize, store, visible, waitForDelivery]);
  const attach = (running: RunningSubmission, observer: GenerationRecoveryCallbacks) => {
    running.observer = observer;
    if (running.sending) observer.sending(running.record, running.request);
    replayUpdates(running);
  };
  const resume = async (record: SubmissionRecoveryRecord, observer: GenerationRecoveryCallbacks) => {
    authorize(record.scope);
    const key = keyFor(record.scope, record.id), existing = active.current.get(key);
    if (existing !== undefined) { attach(existing, observer); return; }
    const running: RunningSubmission = { record, request: readGenerationSubmissionRequest(record), observer, sending: false, interactions: new Map() };
    active.current.set(key, running); failures.current.delete(key);
    setRunningIds(ids => [...ids, record.id]);
    try {
      const outcome = await runner.resume(record.scope, record.id);
      running.record = outcome.record;
      if (outcome.error !== undefined) throw new Error(outcome.error);
      if (!current.current.mounted) await waitForDelivery();
      authorize(record.scope);
      running.observer.completed(outcome);
    } catch (error) {
      if (!current.current.mounted) await waitForDelivery();
      const message = localizeSubmissionError(error, "原生成暂时无法读取，原请求仍保留。");
      failures.current.set(key, { revision: running.record.revision, message });
      if (visible(record.scope)) running.observer.failed(running.record, message);
    } finally {
      active.current.delete(key);
      setRunningIds(ids => ids.filter(id => id !== record.id));
      setWaitingIds(ids => ids.filter(id => id !== record.id));
      await refresh();
    }
  };
  return {
    records: options.enabled && listing.key === scopeKey ? listing.records : [],
    message: options.enabled && listing.key === scopeKey ? listing.message : undefined,
    runningIds, waitingIds, refresh, resume,
    async dismiss(record: SubmissionRecoveryRecord) {
      authorize(record.scope);
      const key = keyFor(record.scope, record.id);
      if (active.current.has(key)) return;
      failures.current.delete(key);
      try { await store.dismiss?.(record.scope, record.id, record.revision); }
      finally { if (current.current.mounted) await refresh(); }
    },
    attachCurrent(observer: GenerationRecoveryCallbacks) {
      if (current.current.scope === undefined || !current.current.canEdit) return;
      for (const running of active.current.values()) if (visible(running.record.scope)) attach(running, observer);
    },
    interactionAnswered(id: string) {
      for (const running of active.current.values()) if (running.interactions.delete(id) && running.interactions.size === 0) setWaitingIds(ids => ids.filter(value => value !== running.record.id));
    },
    async start(request: RetainedGenerationRequest, draft: SubmissionRecoveryDraft, observer: GenerationRecoveryCallbacks) {
      const scope = current.current.scope;
      if (scope === undefined || preparing.current) return;
      authorize(scope); preparing.current = true;
      try {
        const record = await prepareGenerationSubmission(store, scope, request, draft);
        // A suspended composer keeps its draft. Show the prepared record on
        // reconnect and wait for an explicit continuation before sending.
        if (!current.current.mounted) return;
        authorize(scope);
        void resume(record, observer);
        return { retained: true } as const;
      } finally { preparing.current = false; void refresh(); }
    },
  };
}
