import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createAgentSubmissionRecovery, prepareAgentSubmission, type AgentTaskObservation } from "./agent-submission-recovery";
import { useSubmissionActivity } from "./use-submission-activity";
import { createSubmissionRecoveryStore, submissionRecoveryScopeKey, type SubmissionRecoveryDraft, type SubmissionRecoveryRecord, type SubmissionRecoveryScope } from "./submission-recovery-store";
import type { CreateTaskInput, DurableTaskAttempt } from "./lifecycle-api";

interface AgentRecoveryOptions {
  enabled: boolean;
  scope?: SubmissionRecoveryScope;
  canEdit: boolean;
  createTask(boardId: string, input: CreateTaskInput): Promise<DurableTaskAttempt>;
  observeTask(boardId: string, taskId: string): Promise<AgentTaskObservation>;
  started(record: SubmissionRecoveryRecord): void;
  retainedFailure(taskId?: string): void;
  rejected(error: Error): void;
}

/** Retain admission separately from task observation, scoped to the open canvas. */
export function useAgentSubmissionRecovery(options: AgentRecoveryOptions) {
  const store = useMemo(() => createSubmissionRecoveryStore(), []);
  const { current, pauses, waitUntilActive } = useSubmissionActivity(options, store);
  const scopeKey = options.scope === undefined ? undefined : submissionRecoveryScopeKey(options.scope);
  const visible = useCallback((scope: SubmissionRecoveryScope) => {
    const active = current.current;
    return active.mounted && active.enabled && active.scope !== undefined && submissionRecoveryScopeKey(active.scope) === submissionRecoveryScopeKey(scope);
  }, [current]);
  const authorize = useCallback((scope: SubmissionRecoveryScope) => {
    if (!visible(scope) || !current.current.canEdit) throw new Error("请返回原账户与画布，并确认仍有编辑权限。原任务请求保留在本机。");
  }, [current, visible]);
  const [listing, setListing] = useState<{ key?: string; records: SubmissionRecoveryRecord[]; message?: string }>({ records: [] });
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [deliveryErrors, setDeliveryErrors] = useState<Record<string, { revision: number; message: string }>>({});
  const activeRuns = useRef(new Set<string>());
  const preparation = useRef(false);
  const reads = useRef(0);
  const refresh = useCallback(async () => {
    const active = current.current, scope = active.scope, read = ++reads.current;
    if (!active.mounted || !active.enabled || scope === undefined) return;
    const key = submissionRecoveryScopeKey(scope);
    try {
      const result = await store.list(scope);
      if (!visible(scope) || read !== reads.current) return;
      setListing({ key, records: result.records.filter(record => record.entry === "agent"), ...(result.unreadable === 0 ? {} : { message: `${result.unreadable} 条本机提交暂时无法读取，原记录仍保留。` }) });
    } catch (error) {
      if (visible(scope) && read === reads.current) setListing(previous => ({ key, records: previous.key === key ? previous.records : [], message: error instanceof Error ? error.message : "无法读取本机原任务。" }));
    }
  }, [current, store, visible]);
  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { window.removeEventListener("focus", onFocus); };
  }, [options.enabled, scopeKey, refresh]);
  const runner = useMemo(() => createAgentSubmissionRecovery(store, {
    authorize,
    waitForObservation: waitUntilActive,
    createTask: (boardId, input) => current.current.createTask(boardId, input),
    async observeTask(boardId, taskId) {
      const scope = current.current.scope;
      for (;;) {
        const before = pauses.current;
        const status = await current.current.observeTask(boardId, taskId);
        // The App aborts its task monitors on suspension. Only resume that
        // read, never a superseded monitor, a failed request or a task write.
        if (status !== "interrupted" || pauses.current === before || scope === undefined) return status;
        await waitUntilActive();
        authorize(scope);
      }
    },
  }), [authorize, current, pauses, store, waitUntilActive]);
  const resume = async (record: SubmissionRecoveryRecord) => {
    authorize(record.scope);
    const key = JSON.stringify([submissionRecoveryScopeKey(record.scope), record.id]);
    if (activeRuns.current.has(key)) return;
    activeRuns.current.add(key); setRunningIds(ids => [...ids, record.id]);
    setDeliveryErrors(previous => { const next = { ...previous }; delete next[key]; return next; });
    try {
      current.current.started(record);
      const outcome = await runner.resume(record.scope, record.id);
      if (!current.current.mounted) await waitUntilActive();
      if (outcome.error !== undefined && visible(record.scope)) {
        const failure = { revision: outcome.record.revision, message: outcome.error };
        setDeliveryErrors(previous => ({ ...previous, [key]: failure }));
        current.current.retainedFailure(outcome.record.checkpoint.taskId);
      }
    } catch (error) {
      if (!current.current.mounted) await waitUntilActive();
      if (visible(record.scope)) {
        const failure = error instanceof Error ? error : new Error("无法确认原任务结果，原请求仍保留。");
        current.current.rejected(failure);
      }
    } finally {
      // Refresh before unlocking the card so the previous failure isn't
      // announced again while the new checkpoint is being read.
      await refresh();
      activeRuns.current.delete(key);
      setRunningIds(ids => ids.filter(id => id !== record.id));
    }
  };
  return {
    records: options.enabled && listing.key === scopeKey ? listing.records.map(record => {
      const failure = deliveryErrors[JSON.stringify([scopeKey, record.id])];
      // Result delivery can fail after completion. Keep the durable completed
      // receipt intact, while offering another read on its original card.
      return failure?.revision !== record.revision ? record : { ...record, checkpoint: { ...record.checkpoint, message: failure.message } };
    }) : [],
    message: options.enabled && listing.key === scopeKey ? listing.message : undefined,
    runningIds,
    refresh,
    resume,
    async dismiss(record: SubmissionRecoveryRecord) {
      authorize(record.scope);
      const key = JSON.stringify([submissionRecoveryScopeKey(record.scope), record.id]);
      if (activeRuns.current.has(key)) return;
      setDeliveryErrors(previous => { const next = { ...previous }; delete next[key]; return next; });
      try { await store.dismiss?.(record.scope, record.id, record.revision); }
      finally { if (current.current.mounted) await refresh(); }
    },
    async start(input: CreateTaskInput, draft: SubmissionRecoveryDraft, expectedScope?: SubmissionRecoveryScope) {
      // Callers that save/read a native source first must not adopt an account
      // or canvas selected while that asynchronous preparation was in flight.
      const scope = expectedScope ?? current.current.scope;
      if (scope === undefined || preparation.current) return;
      authorize(scope);
      preparation.current = true;
      try {
        const record = await prepareAgentSubmission(store, scope, input, draft);
        // A paused chat can resume this local record explicitly. Native editor
        // callers supply their own scope and still require the full check.
        if (!current.current.mounted && expectedScope === undefined) return;
        authorize(scope);
        // Only local durable preparation acknowledges the captured composer.
        // Any later network/observation failure belongs to this retained record.
        void resume(record);
        return { retained: true } as const;
      } finally { preparation.current = false; void refresh(); }
    },
  };
}
