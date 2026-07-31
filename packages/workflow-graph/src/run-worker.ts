import type {
  ClaimedWorkflowRun,
  WorkflowRunExecutionStore,
} from "./run-contracts.js";
import {
  WorkflowRunEngine,
  WorkflowRunExecutionInterruptedError,
} from "./run-engine.js";

export interface WorkflowRunWorkerTimer {
  cancel(): void;
}

export interface WorkflowRunWorkerClock {
  now(): string;
  everyMs(callback: () => void, ms: number): WorkflowRunWorkerTimer;
  sleep(ms: number): Promise<void>;
}

export interface WorkflowRunWorkerDeps {
  projectId: string;
  owner: string;
  leaseMs: number;
  heartbeatMs: number;
  idleBackoffMs: number;
  clock: WorkflowRunWorkerClock;
  mintLeaseToken(): string;
  onHeartbeatError?(error: unknown, claimed: ClaimedWorkflowRun): void;
}

type WorkerState = "idle" | "running" | "stopping";

function addMs(timestamp: string, milliseconds: number): string {
  return new Date(Date.parse(timestamp) + milliseconds).toISOString();
}

function positive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`WorkflowRunWorker: ${field} must be a positive finite number`);
  }
}

function validateDeps(deps: WorkflowRunWorkerDeps): void {
  if (deps.projectId.length === 0 || deps.owner.length === 0) {
    throw new Error("WorkflowRunWorker: projectId and owner must be non-empty");
  }
  positive(deps.leaseMs, "leaseMs");
  positive(deps.heartbeatMs, "heartbeatMs");
  if (deps.heartbeatMs >= deps.leaseMs) {
    throw new Error("WorkflowRunWorker: heartbeatMs must be less than leaseMs");
  }
  if (!Number.isFinite(deps.idleBackoffMs) || deps.idleBackoffMs < 0) {
    throw new Error("WorkflowRunWorker: idleBackoffMs must be a non-negative finite number");
  }
}

export class WorkflowRunWorker {
  readonly #store: WorkflowRunExecutionStore;
  readonly #engine: WorkflowRunEngine;
  readonly #deps: WorkflowRunWorkerDeps;
  #state: WorkerState = "idle";
  #inFlight: Promise<void> | undefined;
  #activeRun: { projectId: string; runId: string } | undefined;

  constructor(
    store: WorkflowRunExecutionStore,
    engine: WorkflowRunEngine,
    deps: WorkflowRunWorkerDeps,
  ) {
    validateDeps(deps);
    this.#store = store;
    this.#engine = engine;
    this.#deps = deps;
  }

  async run(): Promise<void> {
    if (this.#state !== "idle") throw new Error("WorkflowRunWorker: run() is already active");
    this.#state = "running";
    try {
      while (this.#state === "running") {
        const handled = await this.#pollOnce();
        if (this.#state === "running" && !handled) {
          await this.#deps.clock.sleep(this.#deps.idleBackoffMs);
        }
      }
    } finally {
      if (this.#state === "running") this.#state = "idle";
    }
  }

  async #pollOnce(): Promise<boolean> {
    if (this.#state !== "running") return false;
    const now = this.#deps.clock.now();
    const claimed = await this.#store.claimRun({
      projectId: this.#deps.projectId,
      owner: this.#deps.owner,
      leaseToken: this.#deps.mintLeaseToken(),
      now,
      leaseUntil: addMs(now, this.#deps.leaseMs),
    });
    if (claimed === undefined) return false;
    if (this.#state !== "running") {
      await this.#store.releaseRun({
        projectId: claimed.snapshot.run.projectId,
        runId: claimed.snapshot.run.runId,
        leaseToken: claimed.lease.leaseToken,
        leaseVersion: claimed.lease.leaseVersion,
      });
      return true;
    }
    const work = this.#drive(claimed);
    this.#inFlight = work;
    try {
      await work;
    } finally {
      this.#inFlight = undefined;
    }
    return true;
  }

  async #drive(claimed: ClaimedWorkflowRun): Promise<void> {
    const run = claimed.snapshot.run;
    this.#activeRun = { projectId: run.projectId, runId: run.runId };
    try {
      let heartbeatInFlight: Promise<void> | undefined;
      let heartbeatError: unknown;
      const beat = async (): Promise<void> => {
        const now = this.#deps.clock.now();
        try {
          await this.#store.heartbeatRun({
            projectId: run.projectId,
            runId: run.runId,
            leaseToken: claimed.lease.leaseToken,
            leaseVersion: claimed.lease.leaseVersion,
            now,
            leaseUntil: addMs(now, this.#deps.leaseMs),
          });
        } catch (error) {
          heartbeatError ??= error;
          this.#engine.interrupt(run.projectId, run.runId);
          this.#deps.onHeartbeatError?.(error, claimed);
        }
      };
      const tick = (): void => {
        if (heartbeatInFlight !== undefined || heartbeatError !== undefined) return;
        const current = beat().finally(() => {
          if (heartbeatInFlight === current) heartbeatInFlight = undefined;
        });
        heartbeatInFlight = current;
      };
      const timer = this.#deps.clock.everyMs(tick, this.#deps.heartbeatMs);
      try {
        await this.#engine.execute(run.projectId, run.runId, {
          leaseToken: claimed.lease.leaseToken,
          leaseVersion: claimed.lease.leaseVersion,
        });
      } catch (error) {
        if (
          heartbeatError !== undefined
          && error instanceof WorkflowRunExecutionInterruptedError
        ) throw heartbeatError;
        if (
          this.#state !== "stopping"
          || !(error instanceof WorkflowRunExecutionInterruptedError)
        ) throw error;
      } finally {
        timer.cancel();
        if (heartbeatInFlight !== undefined) await heartbeatInFlight;
      }
      if (heartbeatError !== undefined) throw heartbeatError;
      await this.#store.releaseRun({
        projectId: run.projectId,
        runId: run.runId,
        leaseToken: claimed.lease.leaseToken,
        leaseVersion: claimed.lease.leaseVersion,
      });
    } finally {
      if (
        this.#activeRun?.projectId === run.projectId
        && this.#activeRun.runId === run.runId
      ) this.#activeRun = undefined;
    }
  }

  async stop(): Promise<void> {
    this.#state = "stopping";
    const active = this.#activeRun;
    if (active !== undefined) this.#engine.interrupt(active.projectId, active.runId);
    if (this.#inFlight !== undefined) await this.#inFlight;
  }
}
