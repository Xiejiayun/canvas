// Worker orchestration for the Agent lifecycle. The service coordinates exactly three
// boundaries per attempt run:
//
//   1. claim transaction  — atomically claim/reclaim a durable attempt (lifecycle port)
//   2. provider execution — runs OUTSIDE any lifecycle transaction (may be slow/remote)
//   3. finalize transaction — complete OR fail the attempt (lifecycle port)
//
// The service NEVER allocates attempt numbers or provider ids and never fabricates
// lease tokens; those are storage-owned and injected via the ports. The provider is
// handed an already-claimed durable attempt and only proposes content.

import type { ID } from "@societas/board-schema";
import type {
  AgentLifecyclePort,
  AgentProviderPort,
  AttemptTerminalOutcome,
  ClaimInput,
  DurableTaskAttempt,
} from "./types.js";

export interface RunOutcome {
  ran: boolean;
  taskAttempt?: DurableTaskAttempt;
}

// Maps a thrown provider error to a closed terminal outcome. Distinguishes timeout
// from generic failure so the lifecycle records the right terminal task status.
function providerErrorToOutcome(error: unknown): AttemptTerminalOutcome {
  const reason = error instanceof Error ? error.message : String(error);
  const timedOut =
    error instanceof Error && error.name === "ProviderTimeoutError";
  return {
    kind: timedOut ? "timed_out" : "failed",
    reason,
  };
}

export class AgentLifecycleService {
  readonly #lifecycle: AgentLifecyclePort;
  readonly #provider: AgentProviderPort;

  constructor(lifecycle: AgentLifecyclePort, provider: AgentProviderPort) {
    this.#lifecycle = lifecycle;
    this.#provider = provider;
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
        now: claim.now,
        outcome: providerErrorToOutcome(error),
      });
      return { ran: true, taskAttempt: failed };
    }

    const completed = await this.#lifecycle.completeAttempt(
      attemptId,
      {
        leaseToken: lease.leaseToken,
        leaseVersion: lease.leaseVersion,
        now: claim.now,
        outputManifestHash: result.outputManifestHash,
        finalRequestHash: result.finalRequestHash,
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
    throw new Error("claimed attempt is missing its lease");
  }
  return { leaseToken: lease.leaseToken, leaseVersion: lease.leaseVersion };
}
