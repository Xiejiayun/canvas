import { useMemo, useReducer, useState, type FormEvent } from "react";

import {
  createLifecycleApi,
  LifecycleApiError,
  type CreateTaskInput,
  type LifecycleApi,
} from "./lifecycle-api";
import {
  initialOperatorState,
  operatorReducer,
  type BusyAction,
  type OperatorState,
} from "./operator-state";

interface DashboardActions {
  setBoardId(value: string): void;
  setTaskId(value: string): void;
  selectTask(): void;
  refreshTask(): void;
  refreshEvents(): void;
  refreshCandidates(): void;
  previewCandidate(candidateSetId: string): void;
  applyCandidate(candidateSetId: string): void;
  retryTask(): void;
  cancelTask(): void;
}

interface CreateFormState {
  capability: string;
  goal: string;
  contextRevisionId: string;
  designSystemRevisionId: string;
  selectedElementIds: string;
  allowedOperationTypes: string;
  baseBoardRevision: string;
  visibility: "private" | "shared";
  idempotencyKey: string;
}

const initialForm: CreateFormState = {
  capability: "layout",
  goal: "Create a clear visual hierarchy for the selected canvas content",
  contextRevisionId: "context-demo",
  designSystemRevisionId: "",
  selectedElementIds: "",
  allowedOperationTypes: "createElement,updateElement,transformElement",
  baseBoardRevision: "0",
  visibility: "private",
  idempotencyKey: `demo-${Date.now()}`,
};

function splitList(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function statusLabel(value: string): string {
  return value.replaceAll("_", " ");
}

function displayTime(value?: string): string {
  if (value === undefined) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function errorAction(error: unknown): { code: string; message: string } {
  if (error instanceof LifecycleApiError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: "client_error", message: error.message };
  return { code: "client_error", message: "An unexpected client error occurred." };
}

function BusyLabel({ action }: { action?: BusyAction }) {
  if (action === undefined) return <span className="live-indicator">Live controls ready</span>;
  return <span className="live-indicator busy">{statusLabel(action)} in progress…</span>;
}

export function OperatorDashboard({ state, actions }: { state: OperatorState; actions: DashboardActions }) {
  const selected = state.selected;
  const task = selected?.task.task;
  const attempt = selected?.attempt.attempt;
  const canRetry = task?.status === "failed" || task?.status === "timed_out";
  const canCancel = task?.status === "queued" || task?.status === "running";

  return (
    <>
      <header className="topbar">
        <div>
          <div className="brand-mark">S</div>
          <div>
            <strong>Societas Canvas</strong>
            <span>Agent operations console</span>
          </div>
        </div>
        <BusyLabel action={state.busy} />
      </header>

      {state.rejection !== undefined ? (
        <div className="alert" role="alert">
          <strong>{state.rejection.code}</strong>
          <span>{state.rejection.message}</span>
        </div>
      ) : null}

      <section className="context-strip" aria-label="Board and task context">
        <label>
          <span>Board</span>
          <input value={state.boardId} onChange={(event) => actions.setBoardId(event.target.value)} />
        </label>
        <label className="task-context">
          <span>Task ID</span>
          <input
            placeholder="Paste a task ID to inspect"
            value={state.taskId}
            onChange={(event) => actions.setTaskId(event.target.value)}
          />
        </label>
        <button className="button secondary" disabled={state.busy !== undefined} onClick={actions.selectTask}>
          Open task
        </button>
      </section>

      <main className="workspace">
        <section className="primary-column">
          <article className="panel task-overview">
            <div className="panel-heading">
              <div>
                <span className="section-kicker">Selected lifecycle</span>
                <h1>{task?.id ?? "No task selected"}</h1>
              </div>
              {task === undefined ? null : <span className={`status-badge ${task.status}`}>{statusLabel(task.status)}</span>}
            </div>

            {selected === undefined ? (
              <div className="empty-state">
                <span className="empty-icon">⌁</span>
                <h2>Open or create a task</h2>
                <p>The durable task, current attempt, events, and candidates will appear here.</p>
              </div>
            ) : (
              <>
                <div className="metric-grid">
                  <div><span>Task version</span><strong>{selected.task.version}</strong></div>
                  <div><span>Attempt</span><strong>#{attempt?.attemptNumber}</strong></div>
                  <div><span>Lease version</span><strong>{selected.attempt.leaseVersion}</strong></div>
                  <div><span>Visibility</span><strong>{task?.visibility}</strong></div>
                </div>
                <div className="detail-grid">
                  <dl>
                    <div><dt>Capability</dt><dd>{task?.capability}</dd></div>
                    <div><dt>Provider</dt><dd>{attempt?.providerId}</dd></div>
                    <div><dt>Model / Agent</dt><dd>{attempt?.modelOrAgentId}</dd></div>
                    <div><dt>Updated</dt><dd>{displayTime(selected.task.updatedAt)}</dd></div>
                  </dl>
                  <dl>
                    <div><dt>Lease owner</dt><dd>{selected.attempt.lease?.leaseOwner ?? "No live lease"}</dd></div>
                    <div><dt>Heartbeat</dt><dd>{displayTime(selected.attempt.lease?.heartbeatAt)}</dd></div>
                    <div><dt>Lease expires</dt><dd>{displayTime(selected.attempt.lease?.leaseExpiresAt)}</dd></div>
                    <div><dt>Outcome</dt><dd>{selected.attempt.terminalOutcome?.reason ?? "—"}</dd></div>
                  </dl>
                </div>
                <div className="action-row">
                  <button className="button secondary" onClick={actions.refreshTask} disabled={state.busy !== undefined}>Refresh status</button>
                  <button className="button retry" onClick={actions.retryTask} disabled={!canRetry || state.busy !== undefined}>Retry v{selected.task.version}</button>
                  <button className="button danger" onClick={actions.cancelTask} disabled={!canCancel || state.busy !== undefined}>Cancel v{selected.task.version}</button>
                </div>
              </>
            )}
          </article>

          <article className="panel timeline-panel">
            <div className="panel-heading compact">
              <div><span className="section-kicker">Durable history</span><h2>Event timeline</h2></div>
              <button className="text-button" onClick={actions.refreshEvents} disabled={selected === undefined || state.busy !== undefined}>
                Refresh after {state.afterSequence ?? "start"}
              </button>
            </div>
            {state.events.length === 0 ? (
              <p className="muted-empty">No lifecycle events loaded.</p>
            ) : (
              <ol className="timeline">
                {state.events.map((event) => (
                  <li key={event.eventId}>
                    <span className="sequence">{event.sequence}</span>
                    <div>
                      <strong>{event.eventType}</strong>
                      <span>{displayTime(event.createdAt)} · {event.publishedAt === undefined ? "pending relay" : "published"}</span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </article>
        </section>

        <aside className="secondary-column">
          <article className="panel candidate-panel">
            <div className="panel-heading compact">
              <div><span className="section-kicker">Agent proposals</span><h2>Candidate sets</h2></div>
              <button className="text-button" onClick={actions.refreshCandidates} disabled={selected === undefined || state.busy !== undefined}>Refresh</button>
            </div>
            {state.candidateSets.length === 0 ? (
              <p className="muted-empty">No visible candidates for this task.</p>
            ) : (
              <div className="candidate-list">
                {state.candidateSets.map((candidate) => (
                  <article className="candidate-card" key={candidate.id}>
                    {(() => {
                      const action = state.candidateActions[candidate.id];
                      const preview = action?.preview;
                      const operationCount = preview?.revisions.reduce((total, revision) => total + revision.proposedOperations.length, 0) ?? 0;
                      const canPreview = candidate.state === "ready" && action?.busy === undefined;
                      const canApply = candidate.state === "ready" && preview?.preview.verdict === "clean" && action?.busy === undefined;
                      return <>
                    <div>
                      <span className={`candidate-state ${candidate.state}`}>{candidate.state}</span>
                      <span className="candidate-completeness">{candidate.completeness}</span>
                    </div>
                    <h3>{candidate.id}</h3>
                    <p>Base sequence {candidate.baseBoardSequence} · {candidate.revisionIds.length} revision{candidate.revisionIds.length === 1 ? "" : "s"}</p>
                    {preview === undefined ? null : (
                      <div className={`candidate-preview ${preview.preview.verdict}`}>
                        <strong>{preview.preview.verdict} preview</strong>
                        <span>Board {preview.preview.baseBoardSequence} → {preview.preview.currentBoardSequence} · {operationCount} operation{operationCount === 1 ? "" : "s"}</span>
                        {preview.revisions.flatMap((revision) => revision.proposedOperations).map((operation) => (
                          <span key={operation.operationId}>{operation.type} · {operation.operationId}</span>
                        ))}
                        {preview.preview.drifts.map((drift, index) => (
                          <span key={`${drift.entityId}-${drift.kind}-${index}`}>{drift.kind}: {drift.entityId} ({String(drift.expected)} → {String(drift.current)})</span>
                        ))}
                      </div>
                    )}
                    {action?.applied === undefined ? null : <p className="candidate-result">Applied transaction {action.applied.transactionId}</p>}
                    {action?.conflict === undefined ? null : (
                      <div className="candidate-conflict" role="alert">
                        <strong>Apply conflict</strong>
                        {action.conflict.conflicts.map((conflict, index) => (
                          <span key={`${conflict.operationId}-${index}`}>{conflict.kind} · {conflict.operationId}{conflict.elementId === undefined ? "" : ` · ${conflict.elementId}`}</span>
                        ))}
                      </div>
                    )}
                    {action?.error === undefined ? null : <p className="candidate-error">{action.error.code}: {action.error.message}</p>}
                    <div className="candidate-actions">
                      <button className="button secondary" disabled={!canPreview} onClick={() => actions.previewCandidate(candidate.id)}>{action?.busy === "preview" ? "Previewing…" : "Preview"}</button>
                      <button className="button primary" disabled={!canApply} onClick={() => actions.applyCandidate(candidate.id)}>{action?.busy === "apply" ? "Applying…" : "Apply"}</button>
                      <button className="text-button destructive" disabled title="Dismiss endpoint is not available">Dismiss</button>
                    </div>
                      </>;
                    })()}
                  </article>
                ))}
              </div>
            )}
          </article>
        </aside>
      </main>
    </>
  );
}

export function App({ api: injectedApi }: { api?: LifecycleApi }) {
  const api = useMemo(() => injectedApi ?? createLifecycleApi(), [injectedApi]);
  const [state, dispatch] = useReducer(operatorReducer, initialOperatorState);
  const [form, setForm] = useState(initialForm);

  const fail = (error: unknown) => dispatch({ type: "rejected", ...errorAction(error) });
  const loadRelated = async (boardId: string, taskId: string) => {
    const [events, candidateSets] = await Promise.all([
      api.listEvents(boardId, taskId),
      api.listCandidateSets(boardId, taskId),
    ]);
    dispatch({ type: "eventsLoaded", events: events.events, nextAfterSequence: events.nextAfterSequence, append: false });
    dispatch({ type: "candidateSetsLoaded", candidateSets });
  };
  const selectTask = async () => {
    dispatch({ type: "busy", action: "load" });
    try {
      const taskAttempt = await api.getTask(state.boardId, state.taskId);
      dispatch({ type: "taskLoaded", taskAttempt });
      await loadRelated(state.boardId, taskAttempt.task.task.id);
    } catch (error) { fail(error); }
  };
  const refreshTask = async () => {
    if (state.selected === undefined) return;
    dispatch({ type: "busy", action: "load" });
    try {
      dispatch({ type: "taskLoaded", taskAttempt: await api.getTask(state.boardId, state.selected.task.task.id) });
    } catch (error) { fail(error); }
  };
  const refreshEvents = async () => {
    if (state.selected === undefined) return;
    dispatch({ type: "busy", action: "events" });
    try {
      const result = await api.listEvents(
        state.boardId,
        state.selected.task.task.id,
        state.afterSequence ?? undefined,
      );
      dispatch({ type: "eventsLoaded", events: result.events, nextAfterSequence: result.nextAfterSequence, append: state.afterSequence !== null });
    } catch (error) { fail(error); }
  };
  const refreshCandidates = async () => {
    if (state.selected === undefined) return;
    dispatch({ type: "busy", action: "candidates" });
    try {
      dispatch({ type: "candidateSetsLoaded", candidateSets: await api.listCandidateSets(state.boardId, state.selected.task.task.id) });
    } catch (error) { fail(error); }
  };
  const previewCandidate = async (candidateSetId: string) => {
    dispatch({ type: "candidateActionBusy", candidateSetId, action: "preview" });
    try {
      dispatch({
        type: "candidatePreviewLoaded",
        candidateSetId,
        preview: await api.previewCandidate(state.boardId, candidateSetId),
      });
    } catch (error) {
      dispatch({ type: "candidateActionRejected", candidateSetId, ...errorAction(error) });
    }
  };
  const applyCandidate = async (candidateSetId: string) => {
    const candidate = state.candidateSets.find((item) => item.id === candidateSetId);
    const preview = state.candidateActions[candidateSetId]?.preview;
    if (candidate === undefined || candidate.state !== "ready" || preview?.preview.verdict !== "clean") return;
    dispatch({ type: "candidateActionBusy", candidateSetId, action: "apply" });
    try {
      const result = await api.applyCandidate(state.boardId, candidateSetId, {
        idempotencyKey: `candidate-apply:${candidateSetId}:${candidate.baseBoardSequence}`,
        expectedBaseBoardSequence: candidate.baseBoardSequence,
      });
      if (result.status === "conflict") {
        dispatch({ type: "candidateConflict", candidateSetId, report: result.report });
        return;
      }
      dispatch({
        type: "candidateApplied",
        candidateSetId,
        transactionId: result.transactionId,
        appliedRevisionIds: result.appliedRevisionIds,
      });
      if (state.selected !== undefined) {
        dispatch({
          type: "candidateSetsLoaded",
          candidateSets: await api.listCandidateSets(state.boardId, state.selected.task.task.id),
        });
      }
    } catch (error) {
      dispatch({ type: "candidateActionRejected", candidateSetId, ...errorAction(error) });
    }
  };
  const mutateTask = async (kind: "retry" | "cancel") => {
    if (state.selected === undefined) return;
    dispatch({ type: "busy", action: kind });
    try {
      const taskId = state.selected.task.task.id;
      const expectedVersion = state.selected.task.version;
      const taskAttempt = kind === "retry"
        ? await api.retryTask(state.boardId, taskId, expectedVersion)
        : await api.cancelTask(state.boardId, taskId, expectedVersion);
      dispatch({ type: "taskLoaded", taskAttempt });
      await loadRelated(state.boardId, taskId);
    } catch (error) { fail(error); }
  };
  const createTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    dispatch({ type: "busy", action: "create" });
    const input: CreateTaskInput = {
      capability: form.capability.trim(),
      structuredIntent: { goal: form.goal.trim() },
      selectionProjection: {
        selectedElementIds: splitList(form.selectedElementIds),
        pinnedContextRevisionId: form.contextRevisionId.trim(),
        allowedOperationTypes: splitList(form.allowedOperationTypes),
      },
      contextRevisionId: form.contextRevisionId.trim(),
      ...(form.designSystemRevisionId.trim() === "" ? {} : { designSystemRevisionId: form.designSystemRevisionId.trim() }),
      baseBoardRevision: Number(form.baseBoardRevision),
      visibility: form.visibility,
      idempotencyKey: form.idempotencyKey.trim(),
    };
    try {
      const taskAttempt = await api.createTask(state.boardId, input);
      dispatch({ type: "taskLoaded", taskAttempt });
      await loadRelated(state.boardId, taskAttempt.task.task.id);
      setForm((current) => ({ ...current, idempotencyKey: `demo-${Date.now()}` }));
    } catch (error) { fail(error); }
  };

  const actions: DashboardActions = {
    setBoardId: (boardId) => dispatch({ type: "context", boardId }),
    setTaskId: (taskId) => dispatch({ type: "context", taskId }),
    selectTask: () => { void selectTask(); },
    refreshTask: () => { void refreshTask(); },
    refreshEvents: () => { void refreshEvents(); },
    refreshCandidates: () => { void refreshCandidates(); },
    previewCandidate: (candidateSetId) => { void previewCandidate(candidateSetId); },
    applyCandidate: (candidateSetId) => { void applyCandidate(candidateSetId); },
    retryTask: () => { void mutateTask("retry"); },
    cancelTask: () => { void mutateTask("cancel"); },
  };

  return (
    <div className="product-shell">
      <OperatorDashboard state={state} actions={actions} />
      <section className="create-drawer" aria-labelledby="create-task-title">
        <div className="drawer-heading">
          <span className="section-kicker">New agent work</span>
          <h2 id="create-task-title">Create a task</h2>
          <p>Server-owned identity, provider, attempt, timestamps, and hashes remain outside this form.</p>
        </div>
        <form className="create-form" onSubmit={(event) => { void createTask(event); }}>
          <label><span>Capability</span><input required value={form.capability} onChange={(event) => setForm({ ...form, capability: event.target.value })} /></label>
          <label className="wide"><span>Goal</span><textarea required rows={3} value={form.goal} onChange={(event) => setForm({ ...form, goal: event.target.value })} /></label>
          <label><span>Context revision</span><input required value={form.contextRevisionId} onChange={(event) => setForm({ ...form, contextRevisionId: event.target.value })} /></label>
          <label><span>Design system revision</span><input placeholder="Optional" value={form.designSystemRevisionId} onChange={(event) => setForm({ ...form, designSystemRevisionId: event.target.value })} /></label>
          <label className="wide"><span>Selected element IDs</span><input placeholder="element-1, element-2" value={form.selectedElementIds} onChange={(event) => setForm({ ...form, selectedElementIds: event.target.value })} /></label>
          <label className="wide"><span>Allowed operations</span><input required value={form.allowedOperationTypes} onChange={(event) => setForm({ ...form, allowedOperationTypes: event.target.value })} /></label>
          <label><span>Base board revision</span><input type="number" min="0" required value={form.baseBoardRevision} onChange={(event) => setForm({ ...form, baseBoardRevision: event.target.value })} /></label>
          <label><span>Visibility</span><select value={form.visibility} onChange={(event) => setForm({ ...form, visibility: event.target.value as "private" | "shared" })}><option value="private">Private</option><option value="shared">Shared</option></select></label>
          <label className="wide"><span>Idempotency key</span><input required value={form.idempotencyKey} onChange={(event) => setForm({ ...form, idempotencyKey: event.target.value })} /></label>
          <button className="button primary submit-task" disabled={state.busy !== undefined} type="submit">Create and select task</button>
        </form>
      </section>
    </div>
  );
}
