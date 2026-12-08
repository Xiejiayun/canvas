import { WORKFLOW_BLOCK_PORTS, type WorkflowGraphDocument } from "./contracts.js";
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

export interface PreparedWorkflowGraphIndex {
  readonly graph: WorkflowGraphDocument;
  readonly blockById: ReadonlyMap<string, WorkflowGraphDocument["blocks"][number]>;
  readonly predecessorIdsByBlock: ReadonlyMap<string, readonly string[]>;
}

export function prepareWorkflowGraphIndex(graph: WorkflowGraphDocument): PreparedWorkflowGraphIndex {
  const blockById = new Map<string, WorkflowGraphDocument["blocks"][number]>();
  const predecessorSets = new Map<string, Set<string>>();
  for (let i = 0; i < graph.blocks.length; i++) {
    const block = graph.blocks[i]!;
    blockById.set(block.blockId, block);
    predecessorSets.set(block.blockId, new Set<string>());
  }
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    predecessorSets.get(edge.targetBlockId)?.add(edge.sourceBlockId);
  }
  const predecessorIdsByBlock = new Map<string, readonly string[]>();
  for (const [blockId, deps] of predecessorSets.entries()) {
    predecessorIdsByBlock.set(blockId, [...deps]);
  }
  return { graph, blockById, predecessorIdsByBlock };
}

function assertDependenciesSucceeded(
  snapshot: WorkflowRunSnapshot,
  graph: WorkflowGraphDocument,
  blockId: string,
  prepared?: PreparedWorkflowGraphIndex,
  blockIndexById?: ReadonlyMap<string, number>,
): void {
  const dependencies = prepared !== undefined
    ? (prepared.predecessorIdsByBlock.get(blockId) ?? [])
    : new Set(
        graph.edges
          .filter((edge) => edge.targetBlockId === blockId)
          .map((edge) => edge.sourceBlockId),
      );
  for (const dependencyId of dependencies) {
    const idx = blockIndexById?.get(dependencyId);
    const dep = idx !== undefined ? snapshot.blocks[idx] : blockById(snapshot, dependencyId);
    if (dep === undefined) reject("unknown_block", `workflow event references unknown block ${dependencyId}`);
    if (dep.status !== "succeeded") {
      reject("dependency_incomplete", `block ${blockId} depends on incomplete block ${dependencyId}`);
    }
  }
}

function assertOutputs(
  graph: WorkflowGraphDocument,
  blockId: string,
  outputs: readonly WorkflowPortOutput[],
  prepared?: PreparedWorkflowGraphIndex,
): void {
  const block = prepared !== undefined
    ? prepared.blockById.get(blockId)
    : graph.blocks.find((candidate) => candidate.blockId === blockId);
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

function assertOutputsShapeOnly(
  graph: WorkflowGraphDocument,
  blockId: string,
  outputs: readonly WorkflowPortOutput[],
  prepared?: PreparedWorkflowGraphIndex,
): void {
  const block = prepared !== undefined
    ? prepared.blockById.get(blockId)
    : graph.blocks.find((candidate) => candidate.blockId === blockId);
  if (block === undefined) reject("unknown_block", `unknown block ${blockId}`);
  const definitions = WORKFLOW_BLOCK_PORTS[block.kind].outputs;
  if (outputs.length !== definitions.length) {
    reject("invalid_output", `block ${blockId} produced invalid output: $.outputs must contain every declared output exactly once`);
  }
  for (let i = 0; i < definitions.length; i++) {
    const definition = definitions[i]!;
    const output = outputs.find((candidate) => candidate.portId === definition.portId);
    if (output === undefined || output.context.kind !== definition.provides) {
      reject("invalid_output", `block ${blockId} produced invalid output: $.outputs.${definition.portId} must provide ${definition.provides}`);
    }
  }
}

function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) out[i] = clonePlain(value[i]);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const key in src) {
    if (Object.hasOwn(src, key)) dst[key] = clonePlain(src[key]);
  }
  return dst as T;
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

function latestObservedMs(snapshot: WorkflowRunSnapshot): number {
  let latest = Date.parse(snapshot.run.createdAt);
  if (snapshot.startedAt !== undefined) {
    const ms = Date.parse(snapshot.startedAt);
    if (ms > latest) latest = ms;
  }
  if (snapshot.cancelRequestedAt !== undefined) {
    const ms = Date.parse(snapshot.cancelRequestedAt);
    if (ms > latest) latest = ms;
  }
  if (snapshot.finishedAt !== undefined) {
    const ms = Date.parse(snapshot.finishedAt);
    if (ms > latest) latest = ms;
  }
  const blocks = snapshot.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const attempts = blocks[i]!.attempts;
    for (let j = 0; j < attempts.length; j++) {
      const attempt = attempts[j]!;
      const startMs = Date.parse(attempt.startedAt);
      if (startMs > latest) latest = startMs;
      if (attempt.finishedAt !== undefined) {
        const endMs = Date.parse(attempt.finishedAt);
        if (endMs > latest) latest = endMs;
      }
    }
  }
  return latest;
}

export interface ProjectWorkflowRunEventInternalOptions {
  preparedGraph?: PreparedWorkflowGraphIndex;
  eventValidated?: boolean;
  /** When true, block outputs in `block_succeeded` were already validated against block port definitions. */
  outputsValidated?: boolean;
  latestObservedAtMs?: number;
  blockIndexById?: ReadonlyMap<string, number>;
  /** When true, applies the transition with structural sharing instead of deep-cloning all untouched blocks. */
  structuralShare?: boolean;
}

export function projectWorkflowRunEventInternal(
  current: WorkflowRunSnapshot,
  rawEvent: WorkflowRunEvent,
  graph: WorkflowGraphDocument,
  options?: ProjectWorkflowRunEventInternalOptions,
): WorkflowRunSnapshot {
  const prepared = options?.preparedGraph;
  if (options?.eventValidated !== true) {
    validateWorkflowRunEvent(rawEvent);
  }
  if (prepared === undefined) {
    validateWorkflowGraphDocument(graph);
  }
  assertPins(current.run, graph);
  if (rawEvent.runId !== current.run.runId) reject("identity_mismatch", "event belongs to another workflow run");
  if (rawEvent.sequence !== current.highWaterSequence + 1) {
    reject("sequence_mismatch", "workflow event sequence is not the exact next value");
  }
  const observedMs = Date.parse(rawEvent.observedAt);
  const prevLatestMs = options?.latestObservedAtMs ?? latestObservedMs(current);
  if (observedMs < prevLatestMs) {
    reject("invalid_transition", "workflow event time moved backwards");
  }

  const blockIndexById = options?.blockIndexById;
  const share = options?.structuralShare === true;
  const next: WorkflowRunSnapshot = share
    ? { ...current, blocks: current.blocks.slice() }
    : structuredClone(current);

  const mutableBlock = (blockId: string): WorkflowBlockRunSnapshot => {
    const idx = blockIndexById?.get(blockId);
    if (idx !== undefined) {
      const found = next.blocks[idx];
      if (found === undefined || found.blockId !== blockId) {
        reject("unknown_block", `workflow event references unknown block ${blockId}`);
      }
      if (share) {
        const cloned: WorkflowBlockRunSnapshot = {
          ...found,
          attempts: found.attempts.map((a) => ({ ...a })),
        };
        next.blocks[idx] = cloned;
        return cloned;
      }
      return found;
    }
    const foundIdx = next.blocks.findIndex((candidate) => candidate.blockId === blockId);
    if (foundIdx < 0) reject("unknown_block", `workflow event references unknown block ${blockId}`);
    const found = next.blocks[foundIdx]!;
    if (share) {
      const cloned: WorkflowBlockRunSnapshot = {
        ...found,
        attempts: found.attempts.map((a) => ({ ...a })),
      };
      next.blocks[foundIdx] = cloned;
      return cloned;
    }
    return found;
  };

  if (rawEvent.type === "run_started") {
    if (next.status !== "queued" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "only an uncancelled queued run may start");
    }
    next.status = "running";
    next.startedAt = rawEvent.observedAt;
  } else if (rawEvent.type === "run_cancel_requested") {
    if ((next.status !== "queued" && next.status !== "running") || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "only an active run may receive its first cancellation request");
    }
    next.cancelRequestedAt = rawEvent.observedAt;
  } else if (rawEvent.type === "block_started") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "blocks may start only while the run is active");
    }
    const block = mutableBlock(rawEvent.blockId);
    if (block.status !== "pending" && !canRetry(block, next.run)) {
      reject("invalid_transition", `block ${block.blockId} is not eligible to start`);
    }
    if (rawEvent.attemptNumber !== block.attempts.length + 1) {
      reject("invalid_attempt", `block ${block.blockId} attempt number is not monotonic`);
    }
    assertDependenciesSucceeded(next, graph, block.blockId, prepared, blockIndexById);
    block.status = "running";
    block.attempts.push({
      attemptNumber: rawEvent.attemptNumber,
      status: "running",
      startedAt: rawEvent.observedAt,
    });
  } else if (rawEvent.type === "block_succeeded") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "a cancelled or terminal run cannot accept block output");
    }
    const block = mutableBlock(rawEvent.blockId);
    const attempt = assertCurrentAttempt(block, rawEvent.attemptNumber);
    if (options?.eventValidated === true) {
      assertOutputsShapeOnly(graph, block.blockId, rawEvent.outputs, prepared);
    } else {
      assertOutputs(graph, block.blockId, rawEvent.outputs, prepared);
    }
    attempt.status = "succeeded";
    attempt.finishedAt = rawEvent.observedAt;
    attempt.outputs = clonePlain(rawEvent.outputs);
    block.status = "succeeded";
  } else if (rawEvent.type === "block_failed") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined) {
      reject("invalid_transition", "a cancelled or terminal run cannot accept block failure");
    }
    const block = mutableBlock(rawEvent.blockId);
    const attempt = assertCurrentAttempt(block, rawEvent.attemptNumber);
    attempt.status = "failed";
    attempt.finishedAt = rawEvent.observedAt;
    attempt.error = clonePlain(rawEvent.error);
    block.status = "failed";
  } else if (rawEvent.type === "run_succeeded") {
    if (
      next.status !== "running"
      || next.cancelRequestedAt !== undefined
      || next.blocks.some((block) => block.status !== "succeeded")
    ) {
      reject("invalid_transition", "a run succeeds only after every block succeeds");
    }
    next.status = "succeeded";
    next.finishedAt = rawEvent.observedAt;
  } else if (rawEvent.type === "run_failed") {
    if (next.status !== "running" || next.cancelRequestedAt !== undefined || !canFailRun(next)) {
      reject("invalid_transition", "a run fails only after an unrecoverable block failure");
    }
    next.status = "failed";
    next.finishedAt = rawEvent.observedAt;
    next.failureReason = rawEvent.reason;
  } else {
    if (
      (next.status !== "queued" && next.status !== "running")
      || next.cancelRequestedAt === undefined
    ) {
      reject("invalid_transition", "a run may cancel only after a durable cancellation request");
    }
    for (let i = 0; i < next.blocks.length; i++) {
      const currentBlock = next.blocks[i]!;
      if (currentBlock.status === "pending" || currentBlock.status === "running") {
        const block = share
          ? (next.blocks[i] = { ...currentBlock, attempts: currentBlock.attempts.map((a) => ({ ...a })) })
          : currentBlock;
        block.status = "cancelled";
        const attempt = block.attempts.at(-1);
        if (attempt?.status === "running") {
          attempt.status = "cancelled";
          attempt.finishedAt = rawEvent.observedAt;
        }
      }
    }
    next.status = "cancelled";
    next.finishedAt = rawEvent.observedAt;
  }
  next.highWaterSequence = rawEvent.sequence;
  return next;
}

export function projectWorkflowRunEvent(
  current: WorkflowRunSnapshot,
  rawEvent: WorkflowRunEvent,
  graph: WorkflowGraphDocument,
): WorkflowRunSnapshot {
  return projectWorkflowRunEventInternal(current, rawEvent, graph);
}

export function reconstructWorkflowRunSnapshot(
  run: WorkflowRun,
  graph: WorkflowGraphDocument,
  events: readonly WorkflowRunEvent[],
): WorkflowRunSnapshot {
  const initial = initialWorkflowRunSnapshot(run, graph);
  if (events.length === 0) return initial;
  const prepared = prepareWorkflowGraphIndex(graph);
  const blockIndexById = new Map<string, number>();
  for (let i = 0; i < initial.blocks.length; i++) {
    blockIndexById.set(initial.blocks[i]!.blockId, i);
  }
  const sorted = [...events].sort((left, right) => left.sequence - right.sequence);
  let snapshot = initial;
  let latestMs = Date.parse(run.createdAt);
  for (let i = 0; i < sorted.length; i++) {
    const event = sorted[i]!;
    snapshot = projectWorkflowRunEventInternal(snapshot, event, graph, {
      preparedGraph: prepared,
      latestObservedAtMs: latestMs,
      blockIndexById,
      structuralShare: true,
    });
    const eventMs = Date.parse(event.observedAt);
    if (eventMs > latestMs) latestMs = eventMs;
  }
  return snapshot;
}

export function workflowBlockCanRetry(
  block: WorkflowBlockRunSnapshot,
  run: WorkflowRun,
): boolean {
  return canRetry(block, run);
}
