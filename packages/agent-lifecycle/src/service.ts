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

import type { ID } from "@societas/board-schema";
import type { ISODateTime } from "@societas/board-schema";
import type {
  AgentLifecyclePort,
  AgentProviderPort,
  AttemptTerminalOutcome,
  ClaimInput,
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

  // Claim one eligible attempt, run the provider outside the lifecycle transaction,
  // then finalize. Returns `{ ran: false }` when nothing was eligible to claim.
  async runOnce(claim: ClaimInput): Promise<RunOutcome> {
    const outcome = await this.#lifecycle.claimOrReclaim(claim);
    if (!outcome.claimed) {
      return { ran: false };
    }

    const claimed = outcome.taskAttempt;
    const attemptId = claimed.attempt.attempt.id;
    const lease = requireLease(claimed);
    // Server-owned replay identity, fixed BEFORE provider execution.
    const finalRequestHash = this.#deps.computeFinalRequestHash(claimed);

    let result;
    try {
      // Provider execution is deliberately OUTSIDE the lifecycle port boundary.
      result = await this.#provider.generate({
        task: claimed.task,
        attempt: claimed.attempt,
      });
    } catch (error) {
      const failed = await this.#lifecycle.failAttempt(attemptId, {
        leaseToken: lease.leaseToken,
        leaseVersion: lease.leaseVersion,
        now: this.#deps.now(),
        outcome: providerErrorToOutcome(error),
      });
      return { ran: true, taskAttempt: failed };
    }

    const completed = await this.#lifecycle.completeAttempt(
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
    return { ran: true, taskAttempt: completed };
  }
}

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
