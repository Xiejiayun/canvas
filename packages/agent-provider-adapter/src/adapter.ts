// Provider adapter: the bridge between the untrusted provider-bridge and the fenced
// AgentLifecycleService. It implements the lifecycle `AgentProviderPort` so the service
// can run it OUTSIDE the lifecycle transaction, and it enforces two contract rules from
// task #112:
//
//   1. Fail-closed validation. The bridge already closed-validates provider output into a
//      ProposedRevision; the adapter treats anything that is not a valid proposal as a
//      terminal provider failure and NEVER returns a partial/garbage candidate to the
//      service (which would otherwise reach completeAttempt).
//   2. Closed error mapping. Provider timeout maps to a `timed_out` terminal outcome;
//      cancellation, transport failure, invalid output, and cost-limit all map to
//      `failed`. The adapter throws a closed error whose `name` the service uses to pick
//      the outcome kind (`ProviderTimeoutError` -> timed_out; everything else -> failed).
//
// Server-owned candidateSet id / revision number / provenance linkage is NOT set here;
// that stays persistence-owned inside the completion transaction. The adapter passes only
// the validated `ProposedRevision` through as the opaque `generated` payload.

import type { AgentTask } from "@societas/agent-contracts";
import type {
  AgentProviderPort,
  AgentProviderResult,
  DurableAgentAttempt,
  DurableAgentTask,
} from "@societas/agent-lifecycle";
import type { ProposedRevision } from "@societas/agent-pipeline";
import {
  ProviderBridge,
  ProviderBridgeRejected,
  type ProposeOptions,
  type TaskPolicy,
} from "@societas/provider-bridge";

// Closed terminal outcome kinds the adapter can surface. The service inspects the thrown
// error's `name` and maps `ProviderTimeoutError` -> timed_out, all others -> failed.
export type ProviderAdapterErrorName =
  | "ProviderTimeoutError"
  | "ProviderFailedError";

export interface ProviderAdapterFailure {
  name: ProviderAdapterErrorName;
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

// A closed adapter error. `name` is the sole signal the service uses to choose the
// terminal outcome kind, so it is set explicitly (never left as the default "Error").
export class ProviderAdapterError extends Error {
  override readonly name: ProviderAdapterErrorName;
  readonly code: string;
  readonly detail?: Record<string, unknown>;

  constructor(failure: ProviderAdapterFailure) {
    super(`${failure.code}: ${failure.message}`);
    this.name = failure.name;
    this.code = failure.code;
    if (failure.detail !== undefined) {
      this.detail = failure.detail;
    }
  }
}

// The bridge only reports timeout as a distinct terminal kind; every other closed bridge
// code (cancelled, transport failure, invalid output, cost limit) is a `failed` outcome.
function nameForBridgeCode(code: string): ProviderAdapterErrorName {
  return code === "provider_timed_out" ? "ProviderTimeoutError" : "ProviderFailedError";
}

// Injected, task-scoped dependencies. The adapter has no ambient policy, hashing, or
// clock; the worker/runtime supplies them so the adapter stays deterministic in tests.
export interface ProviderAdapterDeps {
  // Resolves the deny-by-default policy (allowed capabilities, timeout, cost ceiling)
  // for a given task. A capability the task cannot use is refused inside the bridge.
  resolvePolicy(task: AgentTask): TaskPolicy;
  // Server-owned manifest hash of the validated proposal. Never provider-supplied.
  outputManifestHash(revision: ProposedRevision, task: AgentTask): string;
  // Whether every proposed candidate was produced. Drives ready vs partial completion.
  deriveCompleteness(revision: ProposedRevision): "complete" | "partial";
  // Optional per-attempt cancellation signal (e.g. a human cancelled the task) and a
  // controllable scheduler for the bridge timeout, both forwarded to the bridge.
  cancellationFor?(attempt: DurableAgentAttempt): AbortSignal | undefined;
  schedule?: ProposeOptions["schedule"];
}

export class AgentProviderAdapter implements AgentProviderPort {
  readonly #bridge: ProviderBridge;
  readonly #deps: ProviderAdapterDeps;

  constructor(bridge: ProviderBridge, deps: ProviderAdapterDeps) {
    this.#bridge = bridge;
    this.#deps = deps;
  }

  async generate(context: {
    task: DurableAgentTask;
    attempt: DurableAgentAttempt;
  }): Promise<AgentProviderResult> {
    const task = context.task.task;
    const policy = this.#deps.resolvePolicy(task);
    const options: ProposeOptions = { policy };
    const cancellation = this.#deps.cancellationFor?.(context.attempt);
    if (cancellation !== undefined) {
      options.cancellation = cancellation;
    }
    if (this.#deps.schedule !== undefined) {
      options.schedule = this.#deps.schedule;
    }

    let revision: ProposedRevision;
    try {
      const result = await this.#bridge.propose(task, options);
      revision = result.revision;
    } catch (error: unknown) {
      if (error instanceof ProviderBridgeRejected) {
        throw new ProviderAdapterError({
          name: nameForBridgeCode(error.rejection.code),
          code: error.rejection.code,
          message: error.rejection.message,
          ...(error.rejection.detail !== undefined
            ? { detail: error.rejection.detail }
            : {}),
        });
      }
      // Any non-bridge throw is an unexpected provider failure: fail closed, never leak.
      throw new ProviderAdapterError({
        name: "ProviderFailedError",
        code: "provider_adapter_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }

    // Defence in depth: the bridge already closed-validated the proposal, but the adapter
    // re-asserts a non-null proposal object before it can reach completeAttempt. A
    // malformed proposal is a terminal `failed` outcome, never a partial candidate.
    if (typeof revision !== "object" || revision === null || Array.isArray(revision)) {
      throw new ProviderAdapterError({
        name: "ProviderFailedError",
        code: "invalid_provider_output",
        message: "provider bridge returned a non-object proposal",
      });
    }

    return {
      outputManifestHash: this.#deps.outputManifestHash(revision, task),
      completeness: this.#deps.deriveCompleteness(revision),
      generated: revision,
    };
  }
}
