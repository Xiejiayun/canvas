// Worker orchestration for the Agent lifecycle. The service coordinates exactly three
// boundaries per attempt run:
//
//   1. claim transaction  — atomically claim/reclaim a durable attempt (lifecycle port)
//   2. provider execution — runs OUTSIDE any lifecycle transaction (may be slow/remote)
//   3. finalize transaction — complete OR fail the attempt (lifecycle port)
//
// The service NEVER allocates attempt numbers or provider ids and never fabricates
// lease tokens; those are storage-owned and injected via the ports. The replay identity
// (`finalRequestHash`) is server-owned: it is computed at this boundary BEFORE provider
// execution and passed into completion — the provider only returns generated content.
// Finalization time is read fresh from an injected clock, never reused from claim time.
//
// The service is split into two phases so an outer worker can heartbeat the fenced
// lease WHILE the (slow, remote) provider executes:
//
//   - `claim()`             returns the existing `ClaimOutcome` (including `{claimed:false}`)
//   - `executeAndFinalize()` runs the provider under a caller-supplied supervisor closure,
//                            then completes or fails the attempt.
//
// Heartbeat is NOT part of the pure `AgentLifecyclePort`; the worker supplies a supervisor
// that drives its own separate heartbeat port during the provider window.

import type { ID } from "@societas/board-schema";
import type { ISODateTime } from "@societas/board-schema";
import type {
  AgentLifecyclePort,
  AgentProviderPort,
  AttemptTerminalOutcome,
  ClaimInput,
  ClaimOutcome,
  DurableTaskAttempt,
} from "./types.js";
import { reject } from "./errors.js";

export interface RunOutcome {
  ran: boolean;
  taskAttempt?: DurableTaskAttempt;
}

// Server-owned dependencies injected into the service: a monotonic-ish clock read at
// finalization time, and a request-hash factory computed from the claimed attempt
// before the provider runs.
export interface AgentLifecycleServiceDeps {
  now(): ISODateTime;
  computeFinalRequestHash(taskAttempt: DurableTaskAttempt): string;
}

// The claimed attempt plus the fenced lease exposed to the caller during phase 2. The
// worker uses `lease` to heartbeat the running attempt via its own separate port.
export interface ClaimedAttempt {
  taskAttempt: DurableTaskAttempt;
  lease: { leaseToken: ID; leaseVersion: number };
}

// The caller-supplied supervisor runs the provider closure. It is handed the claimed
// attempt + lease so it can heartbeat the fenced lease (through its own heartbeat port)
// concurrently with provider execution. Whatever the provider closure resolves/throws is
// returned/propagated unchanged — the supervisor never fabricates a provider result.
export type ProviderSupervisor = <T>(
  claimed: ClaimedAttempt,
  runProvider: () => Promise<T>,
) => Promise<T>;

function providerErrorToOutcome(error: unknown): AttemptTerminalOutcome {
  const reason = error instanceof Error ? error.message : String(error);
  const timedOut = error instanceof Error && error.name === "ProviderTimeoutError";
  return { kind: timedOut ? "timed_out" : "failed", reason };
}

export class AgentLifecycleService {
  readonly #lifecycle: AgentLifecyclePort;
  readonly #provider: AgentProviderPort;
  readonly #deps: AgentLifecycleServiceDeps;

  constructor(
    lifecycle: AgentLifecyclePort,
    provider: AgentProviderPort,
    deps: AgentLifecycleServiceDeps,
  ) {
    this.#lifecycle = lifecycle;
    this.#provider = provider;
    this.#deps = deps;
  }

  // Phase 1: claim/reclaim one eligible attempt. Returns the existing `ClaimOutcome`
  // (`{claimed:false}` when nothing was eligible). No provider work happens here.
  async claim(claim: ClaimInput): Promise<ClaimOutcome> {
    return this.#lifecycle.claimOrReclaim(claim);
  }

  // Phase 2+3: compute the server-owned replay identity BEFORE provider execution, run
  // the provider under the caller's supervisor (which heartbeats the fenced lease), then
  // finalize (complete on success, fail on provider error). Finalization time is read
  // fresh at finalization, never reused from claim.
  async executeAndFinalize(
    claimed: DurableTaskAttempt,
    supervise: ProviderSupervisor,
  ): Promise<DurableTaskAttempt> {
    const attemptId = claimed.attempt.attempt.id;
    const lease = requireLease(claimed);
    // Server-owned replay identity, fixed BEFORE provider execution.
    const finalRequestHash = this.#deps.computeFinalRequestHash(claimed);

    let result;
    try {
      // Provider execution is deliberately OUTSIDE the lifecycle port boundary and runs
      // under the caller's supervisor so the lease is heartbeated while it executes.
      result = await supervise({ taskAttempt: claimed, lease }, () =>
        this.#provider.generate({
          task: claimed.task,
          attempt: claimed.attempt,
        }),
      );
    } catch (error) {
      return this.#lifecycle.failAttempt(attemptId, {
        leaseToken: lease.leaseToken,
        leaseVersion: lease.leaseVersion,
        now: this.#deps.now(),
        outcome: providerErrorToOutcome(error),
      });
    }

    return this.#lifecycle.completeAttempt(
      attemptId,
      {
        leaseToken: lease.leaseToken,
        leaseVersion: lease.leaseVersion,
        now: this.#deps.now(),
        outputManifestHash: result.outputManifestHash,
        finalRequestHash,
        completeness: result.completeness,
      },
      result.generated,
    );
  }

  // Convenience composition of claim + executeAndFinalize with a no-op supervisor (no
  // heartbeat). Returns `{ ran: false }` when nothing was eligible to claim. The worker
  // runtime uses the two phases directly so it can heartbeat the provider window.
  async runOnce(
    claim: ClaimInput,
    supervise: ProviderSupervisor = defaultSupervisor,
  ): Promise<RunOutcome> {
    const outcome = await this.claim(claim);
    if (!outcome.claimed) {
      return { ran: false };
    }
    const taskAttempt = await this.executeAndFinalize(outcome.taskAttempt, supervise);
    return { ran: true, taskAttempt };
  }
}

const defaultSupervisor: ProviderSupervisor = (_claimed, runProvider) => runProvider();

function requireLease(taskAttempt: DurableTaskAttempt): {
  leaseToken: ID;
  leaseVersion: number;
} {
  const lease = taskAttempt.attempt.lease;
  if (lease === undefined) {
    reject("corrupt_record", "claimed attempt is missing its lease");
  }
  return { leaseToken: lease.leaseToken, leaseVersion: lease.leaseVersion };
}
