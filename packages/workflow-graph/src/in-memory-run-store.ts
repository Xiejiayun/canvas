import type {
  AppendWorkflowRunEventInput,
  CreateWorkflowRunInput,
  WorkflowGraphReader,
  WorkflowRunEvent,
  WorkflowRunSnapshot,
  WorkflowRunStore,
} from "./run-contracts.js";
import type { WorkflowGraphDocument } from "./contracts.js";
import {
  initialWorkflowRunSnapshot,
  projectWorkflowRunEvent,
} from "./run-projection.js";
import {
  canonicalWorkflowValue,
  createWorkflowRunEvent,
  hashWorkflowValue,
  validateWorkflowRun,
} from "./run-validation.js";

interface StoredRun {
  graph: WorkflowGraphDocument;
  snapshot: WorkflowRunSnapshot;
  events: WorkflowRunEvent[];
}

interface StartReplay {
  requestHash: string;
  projectId: string;
  runId: string;
}

function runKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`;
}

function startKey(projectId: string, actorId: string, idempotencyKey: string): string {
  return `${projectId}\u0000${actorId}\u0000${idempotencyKey}`;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryWorkflowRunStore implements WorkflowRunStore {
  readonly #graphReader: WorkflowGraphReader;
  readonly #runs = new Map<string, StoredRun>();
  readonly #starts = new Map<string, StartReplay>();

  constructor(graphReader: WorkflowGraphReader) {
    this.#graphReader = graphReader;
  }

  async createRun(input: CreateWorkflowRunInput): Promise<WorkflowRunSnapshot> {
    validateWorkflowRun(input.run);
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length === 0) {
      throw new Error("InMemoryWorkflowRunStore: idempotencyKey must be non-empty");
    }
    const requestHash = hashWorkflowValue(input.run);
    const replayKey = startKey(input.run.projectId, input.run.createdBy, input.idempotencyKey);
    const replay = this.#starts.get(replayKey);
    if (replay !== undefined) {
      if (replay.requestHash !== requestHash) {
        throw new Error("InMemoryWorkflowRunStore: idempotency key was reused");
      }
      return clone(this.#runs.get(runKey(replay.projectId, replay.runId))!.snapshot);
    }
    const key = runKey(input.run.projectId, input.run.runId);
    if (this.#runs.has(key)) throw new Error("InMemoryWorkflowRunStore: workflow run already exists");
    const graph = await this.#graphReader.getGraphRevision(
      input.run.projectId,
      input.run.graphId,
      input.run.graphVersion,
    );
    if (graph === undefined) throw new Error("InMemoryWorkflowRunStore: graph revision not found");
    const snapshot = initialWorkflowRunSnapshot(input.run, graph);
    this.#runs.set(key, { graph: clone(graph), snapshot, events: [] });
    this.#starts.set(replayKey, {
      requestHash,
      projectId: input.run.projectId,
      runId: input.run.runId,
    });
    return clone(snapshot);
  }

  async getRunSnapshot(projectId: string, runId: string): Promise<WorkflowRunSnapshot | undefined> {
    return clone(this.#runs.get(runKey(projectId, runId))?.snapshot);
  }

  async listBranchRuns(projectId: string, baseRunId: string): Promise<WorkflowRunSnapshot[]> {
    return clone([...this.#runs.values()]
      .map((stored) => stored.snapshot)
      .filter((snapshot) => snapshot.run.projectId === projectId && snapshot.run.branch?.baseRunId === baseRunId)
      .sort((left, right) => left.run.createdAt.localeCompare(right.run.createdAt)
        || left.run.runId.localeCompare(right.run.runId)));
  }

  async listRunEvents(projectId: string, runId: string, afterSequence = 0): Promise<WorkflowRunEvent[]> {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      throw new Error("InMemoryWorkflowRunStore: afterSequence must be a non-negative safe integer");
    }
    return clone(
      (this.#runs.get(runKey(projectId, runId))?.events ?? [])
        .filter((event) => event.sequence > afterSequence),
    );
  }

  async appendEvent(input: AppendWorkflowRunEventInput): Promise<WorkflowRunSnapshot> {
    const stored = this.#runs.get(runKey(input.projectId, input.runId));
    if (stored === undefined) throw new Error("InMemoryWorkflowRunStore: workflow run not found");
    const replay = stored.events.find((event) => event.eventId === input.event.eventId);
    if (replay !== undefined) {
      const proposed = createWorkflowRunEvent(input.runId, replay.sequence, input.event);
      if (canonicalWorkflowValue(proposed) !== canonicalWorkflowValue(replay)) {
        throw new Error("InMemoryWorkflowRunStore: event id was reused");
      }
      return clone(stored.snapshot);
    }
    const event = createWorkflowRunEvent(
      input.runId,
      stored.snapshot.highWaterSequence + 1,
      input.event,
    );
    const snapshot = projectWorkflowRunEvent(stored.snapshot, event, stored.graph);
    stored.events.push(event);
    stored.snapshot = snapshot;
    return clone(snapshot);
  }
}
