import {
  WORKFLOW_BLOCK_PORTS,
  type WorkflowBlock,
  type WorkflowEdge,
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
import { computeTopologicalOrder } from "./validation.js";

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

interface CompiledExecutionGraph {
  readonly topologicalOrder: readonly string[];
  readonly topoRank: ReadonlyMap<string, number>;
  readonly blockById: ReadonlyMap<string, WorkflowBlock>;
  readonly predecessorIdsByBlock: ReadonlyMap<string, readonly string[]>;
  readonly successorIdsByBlock: ReadonlyMap<string, readonly string[]>;
  readonly incomingByBlockPort: ReadonlyMap<string, ReadonlyMap<string, readonly WorkflowEdge[]>>;
}

function compileExecutionGraph(graph: WorkflowGraphDocument): CompiledExecutionGraph {
  const topologicalOrder = computeTopologicalOrder(graph.blocks, graph.edges);
  const topoRank = new Map<string, number>();
  for (let i = 0; i < topologicalOrder.length; i++) {
    topoRank.set(topologicalOrder[i]!, i);
  }
  const blockById = new Map<string, WorkflowBlock>();
  const predSets = new Map<string, Set<string>>();
  const succSets = new Map<string, Set<string>>();
  const incomingByBlockPort = new Map<string, Map<string, WorkflowEdge[]>>();
  for (let i = 0; i < graph.blocks.length; i++) {
    const block = graph.blocks[i]!;
    blockById.set(block.blockId, block);
    predSets.set(block.blockId, new Set<string>());
    succSets.set(block.blockId, new Set<string>());
    incomingByBlockPort.set(block.blockId, new Map<string, WorkflowEdge[]>());
  }
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    predSets.get(edge.targetBlockId)!.add(edge.sourceBlockId);
    succSets.get(edge.sourceBlockId)!.add(edge.targetBlockId);
    const portMap = incomingByBlockPort.get(edge.targetBlockId)!;
    let list = portMap.get(edge.targetPortId);
    if (list === undefined) {
      list = [];
      portMap.set(edge.targetPortId, list);
    }
    list.push(edge);
  }
  const predecessorIdsByBlock = new Map<string, readonly string[]>();
  const successorIdsByBlock = new Map<string, readonly string[]>();
  for (const [blockId, preds] of predSets.entries()) {
    predecessorIdsByBlock.set(blockId, [...preds]);
  }
  for (const [blockId, succs] of succSets.entries()) {
    successorIdsByBlock.set(blockId, [...succs]);
  }
  for (const portMap of incomingByBlockPort.values()) {
    for (const list of portMap.values()) {
      if (list.length > 1) {
        list.sort((left, right) => left.edgeId.localeCompare(right.edgeId));
      }
    }
  }
  return {
    topologicalOrder,
    topoRank,
    blockById,
    predecessorIdsByBlock,
    successorIdsByBlock,
    incomingByBlockPort,
  };
}

function indexSnapshotBlocks(snapshot: WorkflowRunSnapshot): Map<string, WorkflowBlockRunSnapshot> {
  const map = new Map<string, WorkflowBlockRunSnapshot>();
  for (let i = 0; i < snapshot.blocks.length; i++) {
    const block = snapshot.blocks[i]!;
    map.set(block.blockId, block);
  }
  return map;
}

function requireBlockSnapshot(
  blocksById: ReadonlyMap<string, WorkflowBlockRunSnapshot>,
  blockId: string,
): WorkflowBlockRunSnapshot {
  const block = blocksById.get(blockId);
  if (block === undefined) throw new Error(`WorkflowRunEngine: missing block snapshot ${blockId}`);
  return block;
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

function latestOutput(
  blocksById: ReadonlyMap<string, WorkflowBlockRunSnapshot>,
  blockId: string,
  portId: string,
): WorkflowContextValue {
  const block = requireBlockSnapshot(blocksById, blockId);
  const outputs = block.reusedFrom?.outputs ?? block.attempts.at(-1)?.outputs;
  const output = outputs?.find((candidate) => candidate.portId === portId);
  if (block.status !== "succeeded" || output === undefined) {
    throw new Error(`WorkflowRunEngine: dependency ${blockId}.${portId} has no successful output`);
  }
  return clonePlain(output.context);
}

function blockInputs(
  blocksById: ReadonlyMap<string, WorkflowBlockRunSnapshot>,
  compiled: CompiledExecutionGraph,
  block: WorkflowBlock,
): WorkflowPortInput[] {
  const portMap = compiled.incomingByBlockPort.get(block.blockId);
  return WORKFLOW_BLOCK_PORTS[block.kind].inputs.map((port) => {
    const edges = portMap?.get(port.portId);
    if (edges === undefined || edges.length === 0) {
      return { portId: port.portId, values: [] };
    }
    const values = new Array<WorkflowContextValue>(edges.length);
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!;
      values[i] = latestOutput(blocksById, edge.sourceBlockId, edge.sourcePortId);
    }
    return { portId: port.portId, values };
  });
}

function hasUnrecoverableFailure(snapshot: WorkflowRunSnapshot): boolean {
  for (let i = 0; i < snapshot.blocks.length; i++) {
    const block = snapshot.blocks[i]!;
    if (block.status === "failed" && !workflowBlockCanRetry(block, snapshot.run)) return true;
  }
  return false;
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
    const previous = this.#writes.get(key);
    const runWrite = (): Promise<WorkflowRunSnapshot> => {
      if (fence === undefined) return this.#deps.runStore.appendEvent({ projectId, runId, event });
      const store = executionStore(this.#deps.runStore);
      if (store === undefined) {
        throw new Error("WorkflowRunEngine: execution store does not support fenced appends");
      }
      return store.appendClaimedEvent({ projectId, runId, event, ...fence });
    };
    const write = previous === undefined
      ? runWrite()
      : previous.catch(() => undefined).then(runWrite);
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
    // Precompute topological order, adjacency maps, and a read-only graph copy ONCE per run.
    const compiled = compileExecutionGraph(graph);
    const readonlyGraph = clonePlain(graph);
    const controller = new AbortController();
    this.#active.set(key, { controller });
    const activeBlocks = new Set<string>();
    const settledQueue: SettledBlock[] = [];
    let notifySettled: (() => void) | undefined;
    const onCancel = (): void => {
      if (notifySettled !== undefined) {
        const wake = notifySettled;
        notifySettled = undefined;
        wake();
      }
    };
    controller.signal.addEventListener("abort", onCancel, { once: true });
    const waitForNextSettled = (): Promise<SettledBlock | { cancelled: true }> => {
      if (controller.signal.aborted) return Promise.resolve({ cancelled: true });
      if (settledQueue.length > 0) return Promise.resolve(settledQueue.shift()!);
      return new Promise((resolve) => {
        notifySettled = () => {
          if (controller.signal.aborted) resolve({ cancelled: true });
          else resolve(settledQueue.shift()!);
        };
      });
    };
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

      const maxParallelism = snapshot.run.policy.maxParallelism;
      const branchModelRoute = snapshot.run.branch?.modelRoute;

      // Incremental readiness scheduler: compute initial ready queue once, then
      // maintain a min-heap (ordered by topological index) as blocks finish.
      // Preserves exact topological selection order in O((V + E) log V) instead of
      // O(V * (V + E)) re-indexing & full-graph rescanning on every block completion.
      const totalBlocks = compiled.topologicalOrder.length;
      const blocksById = indexSnapshotBlocks(snapshot);
      const remainingDeps = new Map<string, number>();
      const readyHeap: number[] = [];
      const inReady = new Set<number>();

      const pushReady = (topoIdx: number): void => {
        if (inReady.has(topoIdx)) return;
        inReady.add(topoIdx);
        readyHeap.push(topoIdx);
        let i = readyHeap.length - 1;
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (readyHeap[parent]! <= topoIdx) break;
          readyHeap[i] = readyHeap[parent]!;
          i = parent;
        }
        readyHeap[i] = topoIdx;
      };

      const popReady = (): number => {
        const min = readyHeap[0]!;
        const last = readyHeap.pop()!;
        const len = readyHeap.length;
        if (len > 0) {
          let i = 0;
          while (true) {
            const left = (i << 1) + 1;
            if (left >= len) break;
            const right = left + 1;
            const smaller = right < len && readyHeap[right]! < readyHeap[left]! ? right : left;
            if (last <= readyHeap[smaller]!) break;
            readyHeap[i] = readyHeap[smaller]!;
            i = smaller;
          }
          readyHeap[i] = last;
        }
        inReady.delete(min);
        return min;
      };

      let succeededCount = 0;
      let terminalFailureBlock: WorkflowBlockRunSnapshot | undefined;
      for (let i = 0; i < totalBlocks; i++) {
        const blockId = compiled.topologicalOrder[i]!;
        const state = requireBlockSnapshot(blocksById, blockId);
        if (state.status === "succeeded") {
          succeededCount += 1;
          continue;
        }
        if (state.status === "failed" && !workflowBlockCanRetry(state, snapshot.run)) {
          if (terminalFailureBlock === undefined) terminalFailureBlock = state;
        }
        const preds = compiled.predecessorIdsByBlock.get(blockId)!;
        let unmet = 0;
        for (let j = 0; j < preds.length; j++) {
          if (requireBlockSnapshot(blocksById, preds[j]!).status !== "succeeded") unmet += 1;
        }
        remainingDeps.set(blockId, unmet);
        if (unmet === 0 && (state.status === "pending" || workflowBlockCanRetry(state, snapshot.run))) {
          pushReady(i);
        }
      }

      const updateTrackedBlock = (nextSnapshot: WorkflowRunSnapshot, blockId: string): WorkflowBlockRunSnapshot => {
        const updated = nextSnapshot.blocks.find((candidate) => candidate.blockId === blockId);
        if (updated === undefined) throw new Error(`WorkflowRunEngine: missing block snapshot ${blockId}`);
        blocksById.set(blockId, updated);
        return updated;
      };

      // Map blockId -> snapshot.blocks array index for O(1) incremental sync.
      const snapshotBlockIndex = new Map<string, number>();
      for (let i = 0; i < snapshot.blocks.length; i++) {
        snapshotBlockIndex.set(snapshot.blocks[i]!.blockId, i);
      }
      const syncTrackedBlock = (nextSnapshot: WorkflowRunSnapshot, blockId: string): WorkflowBlockRunSnapshot => {
        const idx = snapshotBlockIndex.get(blockId);
        const candidate = idx !== undefined ? nextSnapshot.blocks[idx] : undefined;
        if (candidate !== undefined && candidate.blockId === blockId) {
          blocksById.set(blockId, candidate);
          return candidate;
        }
        return updateTrackedBlock(nextSnapshot, blockId);
      };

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

        if (terminalFailureBlock === undefined) {
          while (activeBlocks.size < maxParallelism && readyHeap.length > 0) {
            const topoIdx = popReady();
            const blockId = compiled.topologicalOrder[topoIdx]!;
            const state = requireBlockSnapshot(blocksById, blockId);
            if (state.status !== "pending" && !workflowBlockCanRetry(state, snapshot.run)) continue;
            const attemptNumber = state.attempts.length + 1;
            snapshot = await this.#append(
              projectId,
              runId,
              this.#event({ type: "block_started", blockId, attemptNumber }),
              fence,
            );
            syncTrackedBlock(snapshot, blockId);
            const block = compiled.blockById.get(blockId)!;
            const onBlockSettled = (result: SettledBlock): void => {
              settledQueue.push(result);
              if (notifySettled !== undefined) {
                const wake = notifySettled;
                notifySettled = undefined;
                wake();
              }
            };
            activeBlocks.add(blockId);
            void this.#deps.executor.executeBlock({
              runId,
              maxParallelism,
              ...(branchModelRoute === undefined ? {} : {
                modelRoute: { ...branchModelRoute },
              }),
              graph: readonlyGraph,
              block: clonePlain(block),
              attemptNumber,
              inputs: blockInputs(blocksById, compiled, block),
              signal: controller.signal,
              ...(fence === undefined ? {} : { executionFence: { leaseToken: fence.leaseToken, leaseVersion: fence.leaseVersion } }),
            }).then((outputs): void => {
              try {
                validateWorkflowPortOutputs(block, outputs);
                onBlockSettled({ blockId, attemptNumber, succeeded: true, outputs });
              } catch (error) {
                onBlockSettled({
                  blockId,
                  attemptNumber,
                  succeeded: false,
                  error: {
                    code: "invalid_block_output",
                    message: error instanceof Error ? error.message : String(error),
                    retryable: false,
                  },
                });
              }
            }).catch((error: unknown): void => {
              onBlockSettled({
                blockId,
                attemptNumber,
                succeeded: false,
                error: executionError(error),
              });
            });
          }
        }

        if (activeBlocks.size === 0) {
          if (succeededCount === totalBlocks && snapshot.blocks.every((block) => block.status === "succeeded")) {
            return await this.#append(projectId, runId, this.#event({ type: "run_succeeded" }), fence);
          }
          if (terminalFailureBlock !== undefined || hasUnrecoverableFailure(snapshot)) {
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

        const settled = await waitForNextSettled();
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
            const updated = syncTrackedBlock(snapshot, settled.blockId);
            if (updated.status === "failed") {
              if (workflowBlockCanRetry(updated, snapshot.run)) {
                pushReady(compiled.topoRank.get(settled.blockId)!);
              } else if (terminalFailureBlock === undefined) {
                terminalFailureBlock = updated;
              }
            }
            continue;
          }
          throw error;
        }
        const updated = syncTrackedBlock(snapshot, settled.blockId);
        if (updated.status === "succeeded") {
          succeededCount += 1;
          const succs = compiled.successorIdsByBlock.get(settled.blockId)!;
          for (let i = 0; i < succs.length; i++) {
            const succId = succs[i]!;
            const nextUnmet = (remainingDeps.get(succId) ?? 0) - 1;
            remainingDeps.set(succId, nextUnmet);
            if (nextUnmet === 0) {
              const succState = requireBlockSnapshot(blocksById, succId);
              if (succState.status === "pending" || workflowBlockCanRetry(succState, snapshot.run)) {
                pushReady(compiled.topoRank.get(succId)!);
              }
            }
          }
        } else if (updated.status === "failed") {
          if (workflowBlockCanRetry(updated, snapshot.run)) {
            pushReady(compiled.topoRank.get(settled.blockId)!);
          } else if (terminalFailureBlock === undefined) {
            terminalFailureBlock = updated;
          }
        }
      }
      return snapshot;
    } finally {
      controller.signal.removeEventListener("abort", onCancel);
      this.#active.delete(key);
    }
  }
}
