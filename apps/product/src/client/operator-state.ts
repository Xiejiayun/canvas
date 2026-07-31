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
  | { type: "idle" };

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
    case "eventsLoaded":
      return {
        ...state,
        events: action.append ? mergeEvents(state.events, action.events) : structuredClone(action.events),
        afterSequence: action.append && action.nextAfterSequence === null
          ? state.afterSequence
          : action.nextAfterSequence,
        busy: undefined,
        rejection: undefined,
      };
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
      return { ...state, busy: undefined };
  }
}
