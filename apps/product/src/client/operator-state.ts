import type {
  AgentArtifactResult,
  AgentOrchestrationRun,
  CandidateConflictReport,
  CandidatePreviewResult,
  CandidateSet,
  DurableTaskAttempt,
  LifecycleEvent,
} from "./lifecycle-api";

export type BusyAction = "create" | "load" | "events" | "candidates" | "retry" | "cancel";

export interface CandidateActionState {
  busy?: "preview" | "apply";
  preview?: CandidatePreviewResult;
  applied?: { transactionId: string; appliedRevisionIds: string[] };
  conflict?: CandidateConflictReport;
  error?: { code: string; message: string };
}

export interface AgentArtifactState {
  busy?: boolean;
  result?: AgentArtifactResult;
  error?: { code: string; message: string };
}

export interface OperatorState {
  boardId: string;
  taskId: string;
  selected?: DurableTaskAttempt;
  events: LifecycleEvent[];
  candidateSets: CandidateSet[];
  candidateActions: Record<string, CandidateActionState>;
  orchestrationRuns: AgentOrchestrationRun[];
  orchestrationArtifacts: Record<string, AgentArtifactState>;
  afterSequence: number | null;
  busy?: BusyAction;
  rejection?: { code: string; message: string };
}

export type OperatorAction =
  | { type: "context"; boardId?: string; taskId?: string }
  | { type: "busy"; action: BusyAction }
  | { type: "taskLoaded"; taskAttempt: DurableTaskAttempt }
  | { type: "eventsLoaded"; events: LifecycleEvent[]; nextAfterSequence: number | null; append: boolean }
  | { type: "candidateSetsLoaded"; candidateSets: CandidateSet[] }
  | { type: "orchestrationRunsLoaded"; runs: AgentOrchestrationRun[] }
  | { type: "orchestrationArtifactBusy"; artifactRef: string }
  | { type: "orchestrationArtifactLoaded"; artifactRef: string; result: AgentArtifactResult }
  | { type: "orchestrationArtifactRejected"; artifactRef: string; code: string; message: string }
  | { type: "candidateActionBusy"; candidateSetId: string; action: "preview" | "apply" }
  | { type: "candidatePreviewLoaded"; candidateSetId: string; preview: CandidatePreviewResult }
  | { type: "candidateApplied"; candidateSetId: string; transactionId: string; appliedRevisionIds: string[] }
  | { type: "candidateConflict"; candidateSetId: string; report: CandidateConflictReport }
  | { type: "candidateActionRejected"; candidateSetId: string; code: string; message: string }
  | { type: "rejected"; code: string; message: string }
  | { type: "idle"; disconnectedTaskId?: string };

export const initialOperatorState: OperatorState = {
  boardId: "board-demo",
  taskId: "",
  events: [],
  candidateSets: [],
  candidateActions: {},
  orchestrationRuns: [],
  orchestrationArtifacts: {},
  afterSequence: null,
};

function mergeEvents(current: LifecycleEvent[], incoming: LifecycleEvent[]): LifecycleEvent[] {
  const byId = new Map(current.map((event) => [event.eventId, event]));
  for (const event of incoming) byId.set(event.eventId, event);
  return [...byId.values()].sort(
    (left, right) => left.sequence - right.sequence || left.eventId.localeCompare(right.eventId),
  );
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null || typeof left !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!deepEqualJson(left[i], right[i])) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false;
    if (!deepEqualJson(leftObj[key], rightObj[key])) return false;
  }
  return true;
}

export function operatorReducer(state: OperatorState, action: OperatorAction): OperatorState {
  switch (action.type) {
    case "context": {
      if (action.boardId !== undefined && action.boardId !== state.boardId) {
        return {
          boardId: action.boardId,
          taskId: "",
          events: [],
          candidateSets: [],
          candidateActions: {},
          orchestrationRuns: [],
          orchestrationArtifacts: {},
          afterSequence: null,
        };
      }
      return {
        ...state,
        ...(action.boardId === undefined ? {} : { boardId: action.boardId }),
        ...(action.taskId === undefined ? {} : { taskId: action.taskId }),
        ...(action.taskId !== undefined && action.taskId !== state.taskId ? {
          events: [],
          candidateSets: [],
          candidateActions: {},
          orchestrationRuns: [],
          orchestrationArtifacts: {},
          afterSequence: null,
        } : {}),
        rejection: undefined,
      };
    }
    case "busy":
      return { ...state, busy: action.action, rejection: undefined };
    case "taskLoaded": {
      const changedTask = action.taskAttempt.task.task.id !== state.taskId;
      if (!changedTask
        && state.busy === undefined
        && state.rejection === undefined
        && state.selected !== undefined
        && deepEqualJson(state.selected, action.taskAttempt)) {
        return state;
      }
      return {
        ...state,
        taskId: action.taskAttempt.task.task.id,
        selected: structuredClone(action.taskAttempt),
        ...(changedTask ? {
          events: [],
          candidateSets: [],
          candidateActions: {},
          orchestrationRuns: [],
          orchestrationArtifacts: {},
          afterSequence: null,
        } : {}),
        busy: undefined,
        rejection: undefined,
      };
    }
    case "eventsLoaded": {
      const nextAfterSequence = action.append && action.nextAfterSequence === null
        ? state.afterSequence
        : action.nextAfterSequence;
      if (action.append
        && action.events.length === 0
        && nextAfterSequence === state.afterSequence
        && state.busy === undefined
        && state.rejection === undefined) {
        return state;
      }
      return {
        ...state,
        events: action.append ? mergeEvents(state.events, action.events) : structuredClone(action.events),
        afterSequence: nextAfterSequence,
        busy: undefined,
        rejection: undefined,
      };
    }
    case "candidateSetsLoaded":
      return {
        ...state,
        candidateSets: structuredClone(action.candidateSets),
        candidateActions: Object.fromEntries(action.candidateSets.flatMap((candidate) => {
          const applied = state.candidateActions[candidate.id]?.applied;
          return candidate.state === "applied" && applied !== undefined
            ? [[candidate.id, { applied: structuredClone(applied) }]]
            : [];
        })),
        busy: undefined,
        rejection: undefined,
      };
    case "orchestrationRunsLoaded":
      if (state.rejection === undefined && deepEqualJson(state.orchestrationRuns, action.runs)) {
        return state;
      }
      return {
        ...state,
        orchestrationRuns: structuredClone(action.runs),
        rejection: undefined,
      };
    case "orchestrationArtifactBusy":
      return {
        ...state,
        orchestrationArtifacts: {
          ...state.orchestrationArtifacts,
          [action.artifactRef]: { busy: true },
        },
      };
    case "orchestrationArtifactLoaded":
      return {
        ...state,
        orchestrationArtifacts: {
          ...state.orchestrationArtifacts,
          [action.artifactRef]: { result: structuredClone(action.result) },
        },
      };
    case "orchestrationArtifactRejected":
      return {
        ...state,
        orchestrationArtifacts: {
          ...state.orchestrationArtifacts,
          [action.artifactRef]: { error: { code: action.code, message: action.message } },
        },
      };
    case "candidateActionBusy":
      return {
        ...state,
        candidateActions: {
          ...state.candidateActions,
          [action.candidateSetId]: {
            ...state.candidateActions[action.candidateSetId],
            busy: action.action,
            conflict: undefined,
            error: undefined,
          },
        },
      };
    case "candidatePreviewLoaded":
      return {
        ...state,
        candidateActions: {
          ...state.candidateActions,
          [action.candidateSetId]: {
            preview: structuredClone(action.preview),
          },
        },
      };
    case "candidateApplied":
      return {
        ...state,
        candidateActions: {
          ...state.candidateActions,
          [action.candidateSetId]: {
            ...state.candidateActions[action.candidateSetId],
            busy: undefined,
            conflict: undefined,
            error: undefined,
            applied: {
              transactionId: action.transactionId,
              appliedRevisionIds: [...action.appliedRevisionIds],
            },
          },
        },
      };
    case "candidateConflict":
      return {
        ...state,
        candidateActions: {
          ...state.candidateActions,
          [action.candidateSetId]: {
            ...state.candidateActions[action.candidateSetId],
            busy: undefined,
            applied: undefined,
            conflict: structuredClone(action.report),
          },
        },
      };
    case "candidateActionRejected":
      return {
        ...state,
        candidateActions: {
          ...state.candidateActions,
          [action.candidateSetId]: {
            ...state.candidateActions[action.candidateSetId],
            busy: undefined,
            error: { code: action.code, message: action.message },
          },
        },
      };
    case "rejected":
      return { ...state, busy: undefined, rejection: { code: action.code, message: action.message } };
    case "idle":
      // A disconnected monitor cannot refresh Working or Cancel. Keep the
      // receipt in recovery without claiming that the server task stopped.
      if (action.disconnectedTaskId !== undefined && state.selected?.task.task.id === action.disconnectedTaskId
        && ["created", "planning", "queued", "running"].includes(state.selected.task.task.status)) {
        return { ...initialOperatorState, boardId: state.boardId };
      }
      return { ...state, busy: undefined };
  }
}
