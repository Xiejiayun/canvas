import type {
  CandidateSet,
  DurableTaskAttempt,
  LifecycleEvent,
} from "./lifecycle-api";

export type BusyAction = "create" | "load" | "events" | "candidates" | "retry" | "cancel";

export interface OperatorState {
  boardId: string;
  taskId: string;
  selected?: DurableTaskAttempt;
  events: LifecycleEvent[];
  candidateSets: CandidateSet[];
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
  | { type: "rejected"; code: string; message: string }
  | { type: "idle" };

export const initialOperatorState: OperatorState = {
  boardId: "board-demo",
  taskId: "",
  events: [],
  candidateSets: [],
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
          afterSequence: null,
        };
      }
      return {
        ...state,
        ...(action.boardId === undefined ? {} : { boardId: action.boardId }),
        ...(action.taskId === undefined ? {} : { taskId: action.taskId }),
        rejection: undefined,
      };
    }
    case "busy":
      return { ...state, busy: action.action, rejection: undefined };
    case "taskLoaded":
      return {
        ...state,
        taskId: action.taskAttempt.task.task.id,
        selected: structuredClone(action.taskAttempt),
        busy: undefined,
        rejection: undefined,
      };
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
        busy: undefined,
        rejection: undefined,
      };
    case "rejected":
      return { ...state, busy: undefined, rejection: { code: action.code, message: action.message } };
    case "idle":
      return { ...state, busy: undefined };
  }
}
