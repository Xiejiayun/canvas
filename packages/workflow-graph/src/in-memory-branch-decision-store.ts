import type {
  DecideWorkflowBranchInput,
  WorkflowBranchDecision,
  WorkflowBranchDecisionStore,
} from "./run-contracts.js";
import { canonicalWorkflowValue, hashWorkflowValue } from "./run-validation.js";

interface Replay {
  requestHash: string;
  branchKey: string;
}

function branchKey(projectId: string, branchId: string): string {
  return `${projectId}\u0000${branchId}`;
}

function replayKey(projectId: string, actorId: string, idempotencyKey: string): string {
  return `${projectId}\u0000${actorId}\u0000${idempotencyKey}`;
}

export class InMemoryWorkflowBranchDecisionStore implements WorkflowBranchDecisionStore {
  readonly #decisions = new Map<string, WorkflowBranchDecision>();
  readonly #replays = new Map<string, Replay>();

  async getDecision(projectId: string, branchId: string): Promise<WorkflowBranchDecision | undefined> {
    return structuredClone(this.#decisions.get(branchKey(projectId, branchId)));
  }

  async decide(input: DecideWorkflowBranchInput): Promise<WorkflowBranchDecision> {
    const requestHash = hashWorkflowValue(input.decision);
    const idempotency = replayKey(
      input.decision.projectId,
      input.decision.decidedBy,
      input.idempotencyKey,
    );
    const replay = this.#replays.get(idempotency);
    if (replay !== undefined) {
      if (replay.requestHash !== requestHash) throw new Error("workflow branch decision idempotency key was reused");
      return structuredClone(this.#decisions.get(replay.branchKey)!);
    }
    const key = branchKey(input.decision.projectId, input.decision.branchId);
    const existing = this.#decisions.get(key);
    if (existing !== undefined) {
      if (canonicalWorkflowValue(existing) === canonicalWorkflowValue(input.decision)) return structuredClone(existing);
      throw new Error("workflow branch already has a terminal decision");
    }
    this.#decisions.set(key, structuredClone(input.decision));
    this.#replays.set(idempotency, { requestHash, branchKey: key });
    return structuredClone(input.decision);
  }
}
