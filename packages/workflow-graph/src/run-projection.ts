import type { WorkflowGraphDocument } from "./contracts.js";
import type {
  WorkflowBlockAttemptSnapshot,
  WorkflowBlockRunSnapshot,
  WorkflowPortOutput,
  WorkflowRun,
  WorkflowRunEvent,
  WorkflowRunSnapshot,
} from "./run-contracts.js";
import {
  validateWorkflowRun,
  validateWorkflowRunEvent,
  validateWorkflowPortOutputs,
} from "./run-validation.js";
import { validateWorkflowGraphDocument } from "./validation.js";

export type WorkflowRunProjectionErrorCode =
  | "identity_mismatch"
  | "sequence_mismatch"
  | "invalid_transition"
  | "unknown_block"
  | "invalid_attempt"
  | "dependency_incomplete"
  | "invalid_branch"
  | "invalid_output";

export class WorkflowRunProjectionError extends Error {
  constructor(
    readonly code: WorkflowRunProjectionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkflowRunProjectionError";
  }
}

function reject(code: WorkflowRunProjectionErrorCode, message: string): never {
  throw new WorkflowRunProjectionError(code, message);
}

function assertPins(run: WorkflowRun, graph: WorkflowGraphDocument): void {
  if (
    run.projectId !== graph.projectId
    || run.graphId !== graph.graphId
    || run.graphVersion !== graph.version
  ) {
    reject("identity_mismatch", "workflow run does not pin the supplied graph revision");
  }
}

export function initialWorkflowRunSnapshot(
  run: WorkflowRun,
  graph: WorkflowGraphDocument,
): WorkflowRunSnapshot {
  validateWorkflowRun(run);
  validateWorkflowGraphDocument(graph);
  assertPins(run, graph);
  const reused = new Map(run.branch?.reusedBlocks.map((block) => [block.blockId, block]) ?? []);
  for (const block of reused.values()) {
    assertOutputs(graph, block.blockId, block.outputs);
    if (!graph.blocks.some((candidate) => candidate.blockId === block.blockId)) {
      reject("unknown_block", `workflow branch reuses unknown block ${block.blockId}`);
    }
  }
  if (run.branch !== undefined && !graph.blocks.some((block) => block.blockId === run.branch!.rootBlockId)) {
    reject("unknown_block", `workflow branch rerun root ${run.branch.rootBlockId} is unknown`);
  }
  if (run.branch !== undefined) {
    const invalidated = new Set([run.branch.rootBlockId]);
    if (run.branch.rerunMode === "downstream") {
      let advanced = true;
      while (advanced) {
        advanced = false;
        for (const edge of graph.edges) {
          if (invalidated.has(edge.sourceBlockId) && !invalidated.has(edge.targetBlockId)) {
            invalidated.add(edge.targetBlockId);
            advanced = true;
          }
        }
      }
    }
    for (const block of graph.blocks) {
      if (invalidated.has(block.blockId) === reused.has(block.blockId)) {
        reject(
          "invalid_branch",
          `workflow branch ${run.branch.branchId} must execute exactly its ${run.branch.rerunMode} invalidation set`,
        );
      }
    }
  }
  return {
    run: structuredClone(run),
    status: "queued",
    highWaterSequence: 0,
    blocks: graph.blocks
      .map((block): WorkflowBlockRunSnapshot => {
        const source = reused.get(block.blockId);
        return source === undefined
          ? { blockId: block.blockId, status: "pending", attempts: [] }
          : {
              blockId: block.blockId,
              status: "succeeded",
              attempts: [],
              reusedFrom: {
                sourceRunId: source.sourceRunId,
                ...(source.sourceAttemptNumber === undefined ? {} : { sourceAttemptNumber: source.sourceAttemptNumber }),
                outputs: structuredClone(source.outputs),
              },
            };
      })
      .sort((left, right) => left.blockId.localeCompare(right.blockId)),
  };
}

function currentAttempt(block: WorkflowBlockRunSnapshot): WorkflowBlockAttemptSnapshot {
  const attempt = block.attempts.at(-1);
  if (attempt === undefined) reject("invalid_attempt", `block ${block.blockId} has no current attempt`);
  return attempt;
}

function blockById(snapshot: WorkflowRunSnapshot, blockId: string): WorkflowBlockRunSnapshot {
  const block = snapshot.blocks.find((candidate) => candidate.blockId === blockId);
  if (block === undefined) reject("unknown_block", `workflow event references unknown block ${blockId}`);
  return block;
}

function assertCurrentAttempt(
  block: WorkflowBlockRunSnapshot,
  attemptNumber: number,
): WorkflowBlockAttemptSnapshot {
  const attempt = currentAttempt(block);
  if (block.status !== "running" || attempt.status !== "running" || attempt.attemptNumber !== attemptNumber) {
    reject("invalid_attempt", `block ${block.blockId} attempt ${attemptNumber} is not running`);
  }
  return attempt;
}

function assertDependenciesSucceeded(
  snapshot: WorkflowRunSnapshot,
  graph: WorkflowGraphDocument,
  blockId: string,
): void {
  const dependencies = new Set(
    graph.edges
      .filter((edge) => edge.targetBlockId === blockId)
      .map((edge) => edge.sourceBlockId),
  );
  for (const dependencyId of dependencies) {
    if (blockById(snapshot, dependencyId).status !== "succeeded") {
      reject("dependency_incomplete", `block ${blockId} depends on incomplete block ${dependencyId}`);
    }
  }
}

function assertOutputs(
  graph: WorkflowGraphDocument,
  blockId: string,
  outputs: readonly WorkflowPortOutput[],
): void {
  const block = graph.blocks.find((candidate) => candidate.blockId === blockId);
  if (block === undefined) reject("unknown_block", `unknown block ${blockId}`);
  try {
    validateWorkflowPortOutputs(block, outputs);
  } catch (error) {
    reject(
      "invalid_output",
      `block ${blockId} produced invalid output: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function canRetry(block: WorkflowBlockRunSnapshot, run: WorkflowRun): boolean {
  const attempt = block.attempts.at(-1);
  return block.status === "failed"
    && attempt?.status === "failed"
    && attempt.error?.retryable === true
    && attempt.attemptNumber < run.policy.maxAttemptsPerBlock;
}

function canFailRun(snapshot: WorkflowRunSnapshot): boolean {
  return snapshot.blocks.some((block) => block.status === "failed" && !canRetry(block, snapshot.run))
    && snapshot.blocks.every((block) => block.status !== "running");
}

function latestObservedAt(snapshot: WorkflowRunSnapshot): string {
  const timestamps = [
    snapshot.run.createdAt,
    snapshot.startedAt,
    snapshot.cancelRequestedAt,
    snapshot.finishedAt,
    ...snapshot.blocks.flatMap((block) => block.attempts.flatMap((attempt) => [
      attempt.startedAt,
      attempt.finishedAt,
    ])),
  ].filter((value): value is string => value !== undefined);
  return timestamps.reduce(
    (latest, value) => Date.parse(value) > Date.parse(latest) ? value : latest,
    snapshot.run.createdAt,
  );
}

export function projectWorkflowRunEvent(
  current: WorkflowRunSnapshot,
  rawEvent: WorkflowRunEvent,
  graph: WorkflowGraphDocument,
): WorkflowRunSnapshot {
  validateWorkflowRunEvent(rawEvent);
  validateWorkflowGraphDocument(graph);
  assertPins(current.run, graph);
  if (rawEvent.runId !== current.run.runId) reject("identity_mismatch", "event belongs to another workflow run");
  if (rawEvent.sequence !== current.highWaterSequence + 1) {
    reject("sequence_mismatch", "workflow event sequence is not the exact next value");
  }
  if (Date.parse(rawEvent.observedAt) < Date.parse(latestObservedAt(current))) {
    reject("invalid_transition", "workflow event time moved backwards");
  }
  const event = structuredClone(rawEvent);
  const next = structuredClone(current);

  if (event.type === "run_started") {
    if (next.status !== "queued" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "only an uncancelled queued run may start");
    }
    next.status = "running";
    next.startedAt = event.observedAt;
  } else if (event.type === "run_cancel_requested") {
    if ((next.status !== "queued" && next.status !== "running") || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "only an active run may receive its first cancellation request");
    }
    next.cancelRequestedAt = event.observedAt;
  } else if (event.type === "block_started") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "blocks may start only while the run is active");
    }
    const block = blockById(next, event.blockId);
    if (block.status !== "pending" && !canRetry(block, next.run)) {
      reject("invalid_transition", `block ${block.blockId} is not eligible to start`);
    }
    if (event.attemptNumber !== block.attempts.length + 1) {
      reject("invalid_attempt", `block ${block.blockId} attempt number is not monotonic`);
    }
    assertDependenciesSucceeded(next, graph, block.blockId);
    block.status = "running";
    block.attempts.push({
      attemptNumber: event.attemptNumber,
      status: "running",
      startedAt: event.observedAt,
    });
  } else if (event.type === "block_succeeded") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "a cancelled or terminal run cannot accept block output");
    }
    const block = blockById(next, event.blockId);
    const attempt = assertCurrentAttempt(block, event.attemptNumber);
    assertOutputs(graph, block.blockId, event.outputs);
    attempt.status = "succeeded";
    attempt.finishedAt = event.observedAt;
    attempt.outputs = structuredClone(event.outputs);
    block.status = "succeeded";
  } else if (event.type === "block_failed") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "a cancelled or terminal run cannot accept block failure");
    }
    const block = blockById(next, event.blockId);
    const attempt = assertCurrentAttempt(block, event.attemptNumber);
    attempt.status = "failed";
    attempt.finishedAt = event.observedAt;
    attempt.error = structuredClone(event.error);
    block.status = "failed";
  } else if (event.type === "run_succeeded") {
    if (
      next.status !== "running"
      || next.cancelRequestedAt !== undefined
      || next.blocks.some((block) => block.status !== "succeeded")
    ) {
      reject("invalid_transition", "a run succeeds only after every block succeeds");
    }
    next.status = "succeeded";
    next.finishedAt = event.observedAt;
  } else if (event.type === "run_failed") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined || !canFailRun(next)) {
      reject("invalid_transition", "a run fails only after an unrecoverable block failure");
    }
    next.status = "failed";
    next.finishedAt = event.observedAt;
    next.failureReason = event.reason;
  } else {
    if (
      (next.status !== "queued" && next.status !== "running")
      || next.cancelRequestedAt === undefined
    ) {
      reject("invalid_transition", "a run may cancel only after a durable cancellation request");
    }
    for (const block of next.blocks) {
      if (block.status === "pending" || block.status === "running") {
        block.status = "cancelled";
        const attempt = block.attempts.at(-1);
        if (attempt?.status === "running") {
          attempt.status = "cancelled";
          attempt.finishedAt = event.observedAt;
        }
      }
    }
    next.status = "cancelled";
    next.finishedAt = event.observedAt;
  }
  next.highWaterSequence = event.sequence;
  return next;
}

export function reconstructWorkflowRunSnapshot(
  run: WorkflowRun,
  graph: WorkflowGraphDocument,
  events: readonly WorkflowRunEvent[],
): WorkflowRunSnapshot {
  return [...events]
    .sort((left, right) => left.sequence - right.sequence)
    .reduce(
      (snapshot, event) => projectWorkflowRunEvent(snapshot, event, graph),
      initialWorkflowRunSnapshot(run, graph),
    );
}

export function workflowBlockCanRetry(
  block: WorkflowBlockRunSnapshot,
  run: WorkflowRun,
): boolean {
  return canRetry(block, run);
}
