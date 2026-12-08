// The supervised worker runtime for the Agent lifecycle (task #112 / A21).
//
// The runtime is the ONLY orchestration layer that repeatedly drives the fenced service:
// it polls for eligible attempts, mints lease tokens, heartbeats the fenced lease while
// the (slow, remote) provider runs, and drains bounded on shutdown. It re-implements
// NONE of the lifecycle transitions — claim/complete/fail live in the service+persistence
// UoW — and it emits NO presence/outbox events (those are persistence-owned, atomic with
// each transition).
//
// Crash semantics: if the process crashes after the provider runs but before the finalize
// transaction commits, no completion is persisted; the lease simply expires and another
// worker reclaims the attempt (the original completing fence is stale -> lease_fenced for
// any late finalize). The runtime therefore keeps NO in-memory queue — all eligible work
// is re-derived from durable state via claim/reclaim.
//
// Shutdown is bounded: `stop()` stops acquiring new claims immediately, then waits ONLY
// for the single in-flight attempt (if any) to finish its finalize transaction. It never
// starts new provider work and never flushes an unbounded backlog.
//
// Heartbeats are serialized: at most one heartbeat transaction is in flight at a time.
// A cadence tick that fires while a beat is still running is SKIPPED (never queued
// unboundedly), and when the provider settles the cadence is cancelled and the in-flight
// beat is awaited BEFORE finalization runs — so a slow heartbeat can never race the
// completion/fail transaction.

import type { ID } from "@societas/board-schema";
import type { ISODateTime } from "@societas/board-schema";
import type {
  AgentLifecycleService,
  ClaimInput,
  ClaimedAttempt,
  DurableTaskAttempt,
  ProviderSupervisor,
} from "@societas/agent-lifecycle";
import { AgentLifecycleRejected } from "@societas/agent-lifecycle";
import type { AgentLifecycleHeartbeatPort } from "./heartbeat-port.js";

// A cancelable timer handle. Injected so the runtime has no ambient clock/timers and is
// exercised deterministically in tests.
export interface TimerHandle {
  cancel(): void;
}

export interface WorkerClock {
  now(): ISODateTime;
  // Schedules `callback` to run every `ms`; returns a handle that stops the cadence.
  everyMs(callback: () => void, ms: number): TimerHandle;
  // Resolves after `ms` (used for idle backoff between empty polls).
  sleep(ms: number): Promise<void>;
}

export interface WorkerDeps {
  clock: WorkerClock;
  heartbeat: AgentLifecycleHeartbeatPort;
  // Server-owned lease token minted fresh per claim attempt. Never provider-derived.
  mintLeaseToken(): ID;
  // Lease owner identity for this worker (e.g. host/pid).
  owner: string;
  // How long a freshly claimed/heartbeated lease is valid, in milliseconds.
  leaseMs: number;
  // Heartbeat cadence while a provider runs, in milliseconds. Must be < leaseMs.
  heartbeatMs: number;
  // Idle backoff between empty polls, in milliseconds.
  idleBackoffMs: number;
  // Maximum idle/error backoff cap when resilient polling is enabled.
  maxBackoffMs?: number;
  // Bounded timeout for draining an in-flight attempt during `stop()`.
  stopDrainTimeoutMs?: number;
  // Optional callback invoked when `stop()` requests aborting in-flight work.
  onStopAbort?(signal: AbortSignal): void;
  // Optional sink for heartbeat failures (e.g. lease_fenced): the provider keeps running
  // but a fenced heartbeat means the lease was lost; surfaced for observability only.
  onHeartbeatError?(error: unknown, attempt: ClaimedAttempt): void;
  // Optional sink for transient loop/poll errors. When provided, transient errors are
  // logged/reported and retried with capped exponential backoff instead of terminating run().
  onPollError?(error: unknown, backoffMs: number): void;
  // A user cancellation can win while the provider is finishing. Verify that durable
  // outcome before treating its rejected late finalization as a drained attempt.
  getCurrentTaskAttempt?(taskId: ID): Promise<DurableTaskAttempt | undefined>;
}

function addMs(iso: ISODateTime, ms: number): ISODateTime {
  return new Date(new Date(iso).getTime() + ms).toISOString() as ISODateTime;
}

function requirePositiveInt(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`AgentLifecycleWorker: ${field} must be a finite positive number`);
  }
}

function validateDeps(deps: WorkerDeps): void {
  if (typeof deps.owner !== "string" || deps.owner.length === 0) {
    throw new Error("AgentLifecycleWorker: owner must be a non-empty string");
  }
  requirePositiveInt(deps.leaseMs, "leaseMs");
  requirePositiveInt(deps.heartbeatMs, "heartbeatMs");
  if (deps.heartbeatMs >= deps.leaseMs) {
    throw new Error("AgentLifecycleWorker: heartbeatMs must be strictly less than leaseMs");
  }
  if (!Number.isFinite(deps.idleBackoffMs) || deps.idleBackoffMs < 0) {
    throw new Error("AgentLifecycleWorker: idleBackoffMs must be a finite non-negative number");
  }
  if (deps.maxBackoffMs !== undefined && (!Number.isFinite(deps.maxBackoffMs) || deps.maxBackoffMs < deps.idleBackoffMs)) {
    throw new Error("AgentLifecycleWorker: maxBackoffMs must be a finite number >= idleBackoffMs");
  }
  if (deps.stopDrainTimeoutMs !== undefined && (!Number.isFinite(deps.stopDrainTimeoutMs) || deps.stopDrainTimeoutMs <= 0)) {
    throw new Error("AgentLifecycleWorker: stopDrainTimeoutMs must be a finite positive number");
  }
}

type RunState = "idle" | "running" | "stopping";

export class AgentLifecycleWorker {
  readonly #service: AgentLifecycleService;
  readonly #deps: WorkerDeps;
  #state: RunState = "idle";
  #inFlight: Promise<void> | undefined;
  #stopController = new AbortController();

  constructor(service: AgentLifecycleService, deps: WorkerDeps) {
    validateDeps(deps);
    this.#service = service;
    this.#deps = deps;
  }

  get stopSignal(): AbortSignal {
    return this.#stopController.signal;
  }

  // Run the poll loop until `stop()` is requested. Between empty polls it idles with
  // capped exponential backoff (`idleBackoffMs -> maxBackoffMs`); after a successful run
  // it resets backoff and polls again immediately. When `onPollError` is provided,
  // transient poll/finalize errors are caught, reported, and backed off rather than
  // crashing the worker loop.
  async run(): Promise<void> {
    if (this.#state !== "idle") {
      throw new Error("AgentLifecycleWorker: run() is already active");
    }
    this.#state = "running";
    const baseDelay = this.#deps.idleBackoffMs;
    const maxDelay = Math.max(baseDelay, this.#deps.maxBackoffMs ?? baseDelay);
    let idleDelay = baseDelay;
    let errorDelay = Math.max(baseDelay, 100);
    try {
      while (this.#state === "running") {
        let ran = false;
        try {
          ran = await this.#pollOnce();
          errorDelay = Math.max(baseDelay, 100);
        } catch (error: unknown) {
          if (this.#state !== "running") break;
          if (this.#deps.onPollError === undefined) throw error;
          const waitMs = Math.min(errorDelay, maxDelay);
          errorDelay = Math.min(Math.max(waitMs * 2, 100), maxDelay);
          try { this.#deps.onPollError(error, waitMs); } catch { /* Observer error cannot terminate the worker. */ }
          await this.#deps.clock.sleep(waitMs);
          continue;
        }
        if (this.#state !== "running") break;
        if (ran) {
          idleDelay = baseDelay;
        } else {
          const waitMs = idleDelay;
          idleDelay = maxDelay > baseDelay
            ? Math.min(Math.max(idleDelay * 2, baseDelay), maxDelay)
            : baseDelay;
          await this.#deps.clock.sleep(waitMs);
        }
      }
    } finally {
      // A loop that exits because it was stopped stays "stopping"; only a loop still in
      // the "running" state (never reached in practice — run() only ends via stop()) is
      // reset to idle so it could be run again.
      if (this.#state === "running") {
        this.#state = "idle";
      }
    }
  }

  // Claim one eligible attempt and, if claimed, run+finalize it under a heartbeat
  // supervisor. Returns true iff an attempt was claimed and driven to a terminal state.
  async #pollOnce(): Promise<boolean> {
    if (this.#state !== "running") return false;
    const claimInput = this.#claimInput();
    const outcome = await this.#service.claim(claimInput);
    if (!outcome.claimed) {
      return false;
    }
    const work = this.#service
      .executeAndFinalize(outcome.taskAttempt, this.#supervisor())
      .then(() => undefined)
      .catch(async (error: unknown) => {
        if (!await this.#wasDurablyCancelled(outcome.taskAttempt, error)) throw error;
      });
    this.#inFlight = work;
    try {
      await work;
    } finally {
      this.#inFlight = undefined;
    }
    return true;
  }

  async #wasDurablyCancelled(claimed: DurableTaskAttempt, error: unknown): Promise<boolean> {
    if (!(error instanceof AgentLifecycleRejected) ||
        !["completion_payload_conflict", "lease_fenced", "invalid_transition"].includes(error.rejection.code) ||
        this.#deps.getCurrentTaskAttempt === undefined) return false;
    const current = await this.#deps.getCurrentTaskAttempt(claimed.task.task.id);
    const lease = claimed.attempt.lease;
    return current?.task.task.id === claimed.task.task.id &&
      current.task.task.status === "cancelled" &&
      current.attempt.attempt.id === claimed.attempt.attempt.id &&
      current.attempt.attempt.status === "cancelled" &&
      lease !== undefined &&
      current.attempt.completingFence?.leaseToken === lease.leaseToken &&
      current.attempt.completingFence.leaseVersion === lease.leaseVersion;
  }

  #claimInput(): ClaimInput {
    const now = this.#deps.clock.now();
    return {
      owner: this.#deps.owner,
      now,
      leaseToken: this.#deps.mintLeaseToken(),
      leaseUntil: addMs(now, this.#deps.leaseMs),
    };
  }

  // Builds a supervisor that heartbeats the fenced lease on a cadence WHILE the provider
  // runs. Heartbeats are serialized (max one in flight; overlapping ticks are skipped),
  // and on provider settle the cadence is cancelled and the last beat is drained before
  // control returns to finalization. Heartbeat failure does not abort the provider — the
  // finalize will fence-fail if the lease was truly lost; errors go to `onHeartbeatError`.
  #supervisor(): ProviderSupervisor {
    const { clock, heartbeat, leaseMs, heartbeatMs, onHeartbeatError } = this.#deps;
    return async (claimed, runProvider) => {
      let beatInFlight: Promise<void> | undefined;

      const runBeat = async (): Promise<void> => {
        const now = clock.now();
        try {
          await heartbeat.heartbeatAttempt(claimed.taskAttempt.attempt.attempt.id, {
            leaseToken: claimed.lease.leaseToken,
            leaseVersion: claimed.lease.leaseVersion,
            now,
            leaseUntil: addMs(now, leaseMs),
          });
        } catch (error: unknown) {
          onHeartbeatError?.(error, claimed);
        }
      };

      const tick = (): void => {
        // Serialize: skip this tick if a beat is still in flight.
        if (beatInFlight !== undefined) return;
        const beat = runBeat().finally(() => {
          if (beatInFlight === beat) beatInFlight = undefined;
        });
        beatInFlight = beat;
      };

      const timer = clock.everyMs(tick, heartbeatMs);
      try {
        return await runProvider();
      } finally {
        // Stop the cadence and drain any in-flight beat BEFORE finalization runs, so a
        // slow heartbeat can never race the completion/fail transaction.
        timer.cancel();
        if (beatInFlight !== undefined) {
          await beatInFlight;
        }
      }
    };
  }

  // Request a bounded shutdown: stop acquiring new claims immediately, abort any in-flight
  // provider execution via the stop AbortController, and wait up to `stopDrainTimeoutMs`
  // (when configured) for the single in-flight attempt to finish its finalize transaction.
  // Idempotent: repeated calls simply await the same bounded drain.
  async stop(): Promise<void> {
    this.#state = "stopping";
    if (!this.#stopController.signal.aborted) {
      this.#stopController.abort(new Error("AgentLifecycleWorker is stopping"));
      try { this.#deps.onStopAbort?.(this.#stopController.signal); } catch { /* Best-effort abort callback. */ }
    }
    const inFlight = this.#inFlight;
    if (inFlight === undefined) return;
    const drainTimeoutMs = this.#deps.stopDrainTimeoutMs;
    if (drainTimeoutMs === undefined) {
      await inFlight;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        inFlight.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, drainTimeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  get stopping(): boolean {
    return this.#state === "stopping";
  }
}
