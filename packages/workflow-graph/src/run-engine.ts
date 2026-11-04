import {
  WORKFLOW_BLOCK_PORTS,
  type WorkflowBlock,
  type WorkflowGraphDocument,
} from "./contracts.js";
import type {
  WorkflowBlockRunError,
  WorkflowBlockRunSnapshot,
  WorkflowContextValue,
  WorkflowGraphReader,
  WorkflowPortOutput,
  WorkflowRunEventInput,
  WorkflowRunExecutionFence,
  WorkflowRunExecutionStore,
  WorkflowRunSnapshot,
  WorkflowRunStore,
} from "./run-contracts.js";
import { workflowBlockCanRetry } from "./run-projection.js";
import {
  assertWorkflowGraphRunnable,
  validateWorkflowPortOutputs,
} from "./run-validation.js";
import { topologicalWorkflowBlockIds } from "./validation.js";

export interface WorkflowPortInput {
  portId: string;
  values: WorkflowContextValue[];
}

export interface WorkflowBlockExecutionInput {
  runId: string;
  maxParallelism: number;
  fanoutItemId?: string;
  modelRoute?: import("./run-contracts.js").WorkflowModelRoute;
  graph: WorkflowGraphDocument;
  block: WorkflowBlock;
  attemptNumber: number;
  inputs: WorkflowPortInput[];
  signal: AbortSignal;
  /** Trusted worker authority for atomic domain side effects; never supplied by graph JSON. */
  executionFence?: WorkflowRunExecutionFence;
}

export interface WorkflowBlockExecutor {
  executeBlock(input: WorkflowBlockExecutionInput): Promise<WorkflowPortOutput[]>;
}

export class WorkflowBlockExecutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "WorkflowBlockExecutionError";
  }
}

export class WorkflowRunExecutionInterruptedError extends Error {
  constructor(message = "Workflow run execution was interrupted") {
    super(message);
    this.name = "WorkflowRunExecutionInterruptedError";
  }
}

export interface WorkflowRunEngineClock {
  now(): string;
}

export interface WorkflowRunEngineDeps {
  graphReader: WorkflowGraphReader;
  runStore: WorkflowRunStore;
  executor: WorkflowBlockExecutor;
  clock: WorkflowRunEngineClock;
  mintEventId(): string;
}

export interface RequestWorkflowRunCancellationInput {
  projectId: string;
  runId: string;
  requestedBy: string;
  requestId: string;
  requestedAt: string;
}

type SettledBlock =
  | { blockId: string; attemptNumber: number; succeeded: true; outputs: WorkflowPortOutput[] }
  | { blockId: string; attemptNumber: number; succeeded: false; error: WorkflowBlockRunError };

interface ActiveRun {
  controller: AbortController;
}

function executionStore(store: WorkflowRunStore): WorkflowRunExecutionStore | undefined {
  const candidate = store as Partial<WorkflowRunExecutionStore>;
  return typeof candidate.appendClaimedEvent === "function"
    ? candidate as WorkflowRunExecutionStore
    : undefined;
}

type EngineEventInput<T> = T extends WorkflowRunEventInput
  ? Omit<T, "eventId" | "observedAt">
  : never;

function activeKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`;
}

function executionError(error: unknown): WorkflowBlockRunError {
  if (error instanceof WorkflowBlockExecutionError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  return {
    code: "block_execution_failed",
    message: error instanceof Error && error.message.length > 0
      ? error.message
      : "Workflow block execution failed",
    retryable: false,
  };
}

function blockSnapshot(snapshot: WorkflowRunSnapshot, blockId: string): WorkflowBlockRunSnapshot {
  const block = snapshot.blocks.find((candidate) => candidate.blockId === blockId);
  if (block === undefined) throw new Error(`WorkflowRunEngine: missing block snapshot ${blockId}`);
  return block;
}

function latestOutput(
  snapshot: WorkflowRunSnapshot,
  blockId: string,
  portId: string,
): WorkflowContextValue {
  const block = blockSnapshot(snapshot, blockId);
  const output = (block.reusedFrom?.outputs ?? block.attempts.at(-1)?.outputs)
    ?.find((candidate) => candidate.portId === portId);
  if (block.status !== "succeeded" || output === undefined) {
    throw new Error(`WorkflowRunEngine: dependency ${blockId}.${portId} has no successful output`);
  }
  return structuredClone(output.context);
}

function blockInputs(
  snapshot: WorkflowRunSnapshot,
  graph: WorkflowGraphDocument,
  block: WorkflowBlock,
): WorkflowPortInput[] {
  return WORKFLOW_BLOCK_PORTS[block.kind].inputs.map((port) => ({
    portId: port.portId,
    values: graph.edges
      .filter((edge) => edge.targetBlockId === block.blockId && edge.targetPortId === port.portId)
      .sort((left, right) => left.edgeId.localeCompare(right.edgeId))
      .map((edge) => latestOutput(snapshot, edge.sourceBlockId, edge.sourcePortId)),
  }));
}

function runnableBlockIds(
  snapshot: WorkflowRunSnapshot,
  graph: WorkflowGraphDocument,
): string[] {
  const order = topologicalWorkflowBlockIds(graph);
  return order.filter((blockId) => {
    const block = blockSnapshot(snapshot, blockId);
    if (block.status !== "pending" && !workflowBlockCanRetry(block, snapshot.run)) return false;
    return graph.edges
      .filter((edge) => edge.targetBlockId === blockId)
      .every((edge) => blockSnapshot(snapshot, edge.sourceBlockId).status === "succeeded");
  });
}

function hasUnrecoverableFailure(snapshot: WorkflowRunSnapshot): boolean {
  return snapshot.blocks.some(
    (block) => block.status === "failed" && !workflowBlockCanRetry(block, snapshot.run),
  );
}

function aborted(signal: AbortSignal): Promise<{ cancelled: true }> {
  if (signal.aborted) return Promise.resolve({ cancelled: true });
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ cancelled: true }), { once: true });
  });
}

export class WorkflowRunEngine {
  readonly #deps: WorkflowRunEngineDeps;
  readonly #active = new Map<string, ActiveRun>();
  readonly #writes = new Map<string, Promise<void>>();

  constructor(deps: WorkflowRunEngineDeps) {
    this.#deps = deps;
  }

  async #append(
    projectId: string,
    runId: string,
    event: WorkflowRunEventInput,
    fence?: WorkflowRunExecutionFence,
  ): Promise<WorkflowRunSnapshot> {
    const key = activeKey(projectId, runId);
    const previous = this.#writes.get(key) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(() => {
      if (fence === undefined) return this.#deps.runStore.appendEvent({ projectId, runId, event });
      const store = executionStore(this.#deps.runStore);
      if (store === undefined) {
        throw new Error("WorkflowRunEngine: execution store does not support fenced appends");
      }
      return store.appendClaimedEvent({ projectId, runId, event, ...fence });
    });
    const tail = write.then(() => undefined, () => undefined);
    this.#writes.set(key, tail);
    try {
      return await write;
    } finally {
      if (this.#writes.get(key) === tail) this.#writes.delete(key);
    }
  }

  #event(input: EngineEventInput<WorkflowRunEventInput>): WorkflowRunEventInput {
    return {
      ...input,
      eventId: this.#deps.mintEventId(),
      observedAt: this.#deps.clock.now(),
    } as WorkflowRunEventInput;
  }

  async requestCancellation(
    input: RequestWorkflowRunCancellationInput,
  ): Promise<WorkflowRunSnapshot> {
    let snapshot = await this.#deps.runStore.getRunSnapshot(input.projectId, input.runId);
    if (snapshot === undefined) throw new Error("WorkflowRunEngine: workflow run not found");
    if (snapshot.status === "succeeded" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      return snapshot;
    }
    if (snapshot.cancelRequestedAt === undefined) {
      snapshot = await this.#append(input.projectId, input.runId, {
        type: "run_cancel_requested",
        eventId: input.requestId,
        observedAt: input.requestedAt,
        requestedBy: input.requestedBy,
      });
    }
    const active = this.#active.get(activeKey(input.projectId, input.runId));
    active?.controller.abort();
    if (active === undefined && snapshot.status !== "cancelled") {
      snapshot = await this.#append(
        input.projectId,
        input.runId,
        this.#event({ type: "run_cancelled" }),
      );
    }
    return snapshot;
  }

  interrupt(projectId: string, runId: string): void {
    this.#active.get(activeKey(projectId, runId))?.controller.abort();
  }

  async execute(
    projectId: string,
    runId: string,
    fence?: WorkflowRunExecutionFence,
  ): Promise<WorkflowRunSnapshot> {
    const key = activeKey(projectId, runId);
    if (this.#active.has(key)) throw new Error("WorkflowRunEngine: workflow run is already executing");
    const initial = await this.#deps.runStore.getRunSnapshot(projectId, runId);
    if (initial === undefined) throw new Error("WorkflowRunEngine: workflow run not found");
    let snapshot = initial;
    const graph = await this.#deps.graphReader.getGraphRevision(
      projectId,
      snapshot.run.graphId,
      snapshot.run.graphVersion,
    );
    if (graph === undefined) throw new Error("WorkflowRunEngine: pinned workflow graph revision not found");
    assertWorkflowGraphRunnable(graph);
    if (snapshot.status === "succeeded" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      return snapshot;
    }
    const controller = new AbortController();
    this.#active.set(key, { controller });
    const activeBlocks = new Map<string, Promise<SettledBlock>>();
    const cancellation = aborted(controller.signal);
    try {
      if (snapshot.cancelRequestedAt !== undefined) {
        return await this.#append(projectId, runId, this.#event({ type: "run_cancelled" }), fence);
      }
      if (snapshot.status === "queued") {
        snapshot = await this.#append(projectId, runId, this.#event({ type: "run_started" }), fence);
      } else {
        for (const block of snapshot.blocks.filter((candidate) => candidate.status === "running")) {
          const attempt = block.attempts.at(-1);
          if (attempt === undefined) throw new Error("WorkflowRunEngine: running block has no attempt");
          snapshot = await this.#append(projectId, runId, this.#event({
            type: "block_failed",
            blockId: block.blockId,
            attemptNumber: attempt.attemptNumber,
            error: {
              code: "execution_interrupted",
              message: "The previous worker stopped before this block completed.",
              retryable: true,
            },
          }), fence);
        }
      }

      while (snapshot.status === "running") {
        if (controller.signal.aborted) {
          const current = await this.#deps.runStore.getRunSnapshot(projectId, runId);
          if (current?.cancelRequestedAt === undefined) {
            throw new WorkflowRunExecutionInterruptedError();
          }
          snapshot = current;
        }
        if (snapshot.cancelRequestedAt !== undefined) {
          return await this.#append(projectId, runId, this.#event({ type: "run_cancelled" }), fence);
        }

        const terminalFailure = hasUnrecoverableFailure(snapshot);
        if (!terminalFailure) {
          const runnable = runnableBlockIds(snapshot, graph);
          while (activeBlocks.size < snapshot.run.policy.maxParallelism && runnable.length > 0) {
            const blockId = runnable.shift()!;
            const state = blockSnapshot(snapshot, blockId);
            const attemptNumber = state.attempts.length + 1;
            snapshot = await this.#append(
              projectId,
              runId,
              this.#event({ type: "block_started", blockId, attemptNumber }),
              fence,
            );
            const block = graph.blocks.find((candidate) => candidate.blockId === blockId)!;
            const execution: Promise<SettledBlock> = this.#deps.executor.executeBlock({
              runId,
              maxParallelism: snapshot.run.policy.maxParallelism,
              ...(snapshot.run.branch?.modelRoute === undefined ? {} : {
                modelRoute: structuredClone(snapshot.run.branch.modelRoute),
              }),
              graph: structuredClone(graph),
              block: structuredClone(block),
              attemptNumber,
              inputs: blockInputs(snapshot, graph, block),
              signal: controller.signal,
              ...(fence === undefined ? {} : { executionFence: { leaseToken: fence.leaseToken, leaseVersion: fence.leaseVersion } }),
            }).then((outputs): SettledBlock => {
              try {
                validateWorkflowPortOutputs(block, outputs);
                return { blockId, attemptNumber, succeeded: true, outputs };
              } catch (error) {
                return {
                  blockId,
                  attemptNumber,
                  succeeded: false,
                  error: {
                    code: "invalid_block_output",
                    message: error instanceof Error ? error.message : String(error),
                    retryable: false,
                  },
                };
              }
            }).catch((error: unknown): SettledBlock => ({
                blockId,
                attemptNumber,
                succeeded: false,
                error: executionError(error),
              }));
            activeBlocks.set(blockId, execution);
          }
        }

        if (activeBlocks.size === 0) {
          if (snapshot.blocks.every((block) => block.status === "succeeded")) {
            return await this.#append(projectId, runId, this.#event({ type: "run_succeeded" }), fence);
          }
          if (hasUnrecoverableFailure(snapshot)) {
            const failed = snapshot.blocks.find(
              (block) => block.status === "failed" && !workflowBlockCanRetry(block, snapshot.run),
            )!;
            return await this.#append(projectId, runId, this.#event({
              type: "run_failed",
              reason: failed.attempts.at(-1)?.error?.message ?? `Block ${failed.blockId} failed`,
            }), fence);
          }
          throw new Error("WorkflowRunEngine: no runnable block can advance the workflow");
        }

        const settled = await Promise.race([
          ...activeBlocks.values(),
          cancellation,
        ]);
        if ("cancelled" in settled) continue;
        activeBlocks.delete(settled.blockId);
        if (controller.signal.aborted) continue;
        try {
          snapshot = settled.succeeded
            ? await this.#append(projectId, runId, this.#event({
                type: "block_succeeded",
                blockId: settled.blockId,
                attemptNumber: settled.attemptNumber,
                outputs: settled.outputs,
              }), fence)
            : await this.#append(projectId, runId, this.#event({
                type: "block_failed",
                blockId: settled.blockId,
                attemptNumber: settled.attemptNumber,
                error: settled.error,
              }), fence);
        } catch (error) {
          const current = await this.#deps.runStore.getRunSnapshot(projectId, runId);
          if (current?.cancelRequestedAt !== undefined) {
            snapshot = current;
            controller.abort();
            continue;
          }
          // A trusted store may reject an output when revocable authority changes
          // after execution. Record that explicit rejection without accepting the output.
          // Transport, lease and unknown store errors still stop execution for recovery.
          if (settled.succeeded && error instanceof WorkflowBlockExecutionError) {
            snapshot = await this.#append(projectId, runId, this.#event({
              type: "block_failed", blockId: settled.blockId, attemptNumber: settled.attemptNumber,
              error: executionError(error),
            }), fence);
            continue;
          }
          throw error;
        }
      }
      return snapshot;
    } finally {
      this.#active.delete(key);
    }
  }
}
