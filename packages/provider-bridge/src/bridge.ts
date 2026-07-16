// Server-side provider bridge (DESIGN.md §15.3 Copilot Agent Bridge).
//
// This is the trust boundary between an untrusted external provider (the private
// reverse-proxy to Copilot / any model) and the canonical Agent pipeline. It holds
// two invariants:
//
//   1. The provider is a deny-by-default, task-scoped executor. It only runs for a
//      capability the task is allowed to use, under a hard timeout, honouring
//      cancellation, and within a declared cost ceiling.
//   2. The provider's output is untrusted. It is closed-validated into a
//      ProposedRevision (the pipeline's ProviderResult shape) before it can travel
//      any further. Malformed output is rejected here, never smuggled downstream.
//
// The transport (the actual network call) is injected, so this package has no
// direct network/Azure coupling and is exercised deterministically in tests. A
// successful proposal is returned as a ready ProviderResult; the pipeline still
// re-validates and owns the candidate-set id and base pin, so the bridge cannot
// forge a canonical write.

import type { AgentTask } from "@societas/agent-contracts";
import { validateCandidateRevision } from "@societas/agent-contracts";
import type { ProposedRevision, ProviderResult } from "@societas/agent-pipeline";

import { ProviderBridgeRejected, reject } from "./errors.js";

// Sentinel used only to reuse the canonical CandidateRevision validator against a
// candidateSetId-less proposal. The bridge never returns this value; the pipeline
// owns the real candidate-set id and re-validates downstream.
const PROPOSAL_VALIDATION_SENTINEL = "provider-bridge:unbound-candidate-set";

// Closed validation of untrusted provider output as a ProposedRevision (a
// CandidateRevision minus the server-owned candidateSetId). A provider MUST NOT
// supply its own candidateSetId — that is the "smuggle a foreign set id" attack
// the pipeline also guards — so its presence is rejected here. The remaining
// fields are validated by the canonical validator with a sentinel set id.
function validateProposedRevision(
  input: unknown,
): asserts input is ProposedRevision {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    reject("invalid_provider_output", "provider output must be a proposal object");
  }
  const obj = input as Record<string, unknown>;
  if ("candidateSetId" in obj) {
    reject(
      "invalid_provider_output",
      "provider output must not carry a candidateSetId; the server owns it",
    );
  }
  validateCandidateRevision({ ...obj, candidateSetId: PROPOSAL_VALIDATION_SENTINEL });
}

// What the bridge sends to the transport. Derived entirely from the task; the
// transport never receives browser credentials or the canonical board — only the
// task-scoped projection the server already computed.
export interface ProviderRequest {
  taskId: string;
  capability: string;
  structuredIntent: Record<string, unknown>;
  selectionProjection: AgentTask["selectionProjection"];
  contextRevisionId: string;
  designSystemRevisionId?: string;
  baseBoardRevision: number;
}

// The untrusted transport result. `output` is unknown (closed-validated by the
// bridge). `costUnits` is optional self-reported accounting the bridge checks
// against the policy ceiling; a provider omitting it is treated as zero cost.
export interface ProviderTransportResult {
  output: unknown;
  costUnits?: number;
}

// Injected transport. Receives an AbortSignal it MUST honour for cancellation and
// timeout; the bridge aborts it when the deadline elapses or the caller cancels.
export type ProviderTransport = (
  request: ProviderRequest,
  signal: AbortSignal,
) => Promise<ProviderTransportResult>;

// Deny-by-default, task-scoped policy. A capability not in `allowedCapabilities`
// is refused before the transport is ever called.
export interface TaskPolicy {
  allowedCapabilities: readonly string[];
  timeoutMs: number;
  maxCostUnits?: number;
}

// Injected timer + cancellation so the bridge has no ambient clock. `schedule`
// defaults to setTimeout; tests inject a controllable fake. `cancellation` is an
// optional caller-owned signal (e.g. task cancelled by a human) raced against the
// timeout.
export interface ProposeOptions {
  policy: TaskPolicy;
  cancellation?: AbortSignal;
  schedule?: (callback: () => void, ms: number) => { cancel: () => void };
}

function defaultSchedule(
  callback: () => void,
  ms: number,
): { cancel: () => void } {
  const handle = setTimeout(callback, ms);
  return { cancel: () => clearTimeout(handle) };
}

function buildRequest(task: AgentTask): ProviderRequest {
  const request: ProviderRequest = {
    taskId: task.id,
    capability: task.capability,
    structuredIntent: task.structuredIntent,
    selectionProjection: task.selectionProjection,
    contextRevisionId: task.contextRevisionId,
    baseBoardRevision: task.baseBoardRevision,
  };
  if (task.designSystemRevisionId !== undefined) {
    request.designSystemRevisionId = task.designSystemRevisionId;
  }
  return request;
}

export class ProviderBridge {
  readonly #transport: ProviderTransport;

  constructor(transport: ProviderTransport) {
    this.#transport = transport;
  }

  async propose(task: AgentTask, options: ProposeOptions): Promise<ProviderResult> {
    const { policy } = options;
    if (!policy.allowedCapabilities.includes(task.capability)) {
      reject("capability_not_allowed", "task capability is not permitted by policy", {
        capability: task.capability,
      });
    }
    if (!Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs <= 0) {
      reject("provider_timed_out", "policy timeoutMs must be a positive safe integer", {
        timeoutMs: policy.timeoutMs,
      });
    }

    const transportResult = await this.#runWithGuards(task, options);

    if (
      policy.maxCostUnits !== undefined &&
      (transportResult.costUnits ?? 0) > policy.maxCostUnits
    ) {
      reject("cost_limit_exceeded", "provider cost exceeded the task ceiling", {
        costUnits: transportResult.costUnits ?? 0,
        maxCostUnits: policy.maxCostUnits,
      });
    }

    let revision: ProposedRevision;
    const output = transportResult.output;
    try {
      validateProposedRevision(output);
      revision = output;
    } catch (error: unknown) {
      if (error instanceof ProviderBridgeRejected) throw error;
      reject("invalid_provider_output", "provider output failed contract validation", {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    return { revision };
  }

  async #runWithGuards(
    task: AgentTask,
    options: ProposeOptions,
  ): Promise<ProviderTransportResult> {
    const { policy, cancellation } = options;
    const schedule = options.schedule ?? defaultSchedule;
    const controller = new AbortController();

    if (cancellation?.aborted === true) {
      reject("provider_cancelled", "task was cancelled before provider dispatch");
    }
    const onCancel = (): void => controller.abort();
    cancellation?.addEventListener("abort", onCancel, { once: true });

    let timedOut = false;
    const timer = schedule(() => {
      timedOut = true;
      controller.abort();
    }, policy.timeoutMs);

    try {
      return await this.#transport(buildRequest(task), controller.signal);
    } catch (error: unknown) {
      if (error instanceof ProviderBridgeRejected) throw error;
      if (timedOut) {
        reject("provider_timed_out", "provider did not respond within the task timeout", {
          timeoutMs: policy.timeoutMs,
        });
      }
      if (controller.signal.aborted) {
        reject("provider_cancelled", "task was cancelled during provider dispatch");
      }
      throw new ProviderBridgeRejected({
        code: "provider_transport_failed",
        message: "provider transport raised an error",
        detail: { cause: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      timer.cancel();
      cancellation?.removeEventListener("abort", onCancel);
    }
  }
}
