// Durable lifecycle metadata for the Agent task/attempt/attempt flow (task #97 Slice 1).
//
// The existing `AgentTask` / `AgentAttempt` in @societas/agent-contracts remain the
// closed domain payload AND the single authority for the lifecycle fields they already
// carry: `AgentTask.status`; `AgentAttempt.status`, `outputManifestHash`, `startedAt`,
// `finishedAt`. This package does NOT widen those validators and does NOT duplicate
// those fields — the durable records *wrap* the domain payload with ONLY the new
// storage-owned metadata (versions, lease fencing, queue timing, terminal outcome, the
// server-owned request hash) that the persistence facade will own.
//
// Everything here is pure data + port signatures. No clock, randomness, or DB access
// lives in this package; callers inject `now`, ids, and lease tokens.

import type { ID, ISODateTime } from "@societas/board-schema";
import type {
  AgentAttempt,
  AgentAttemptStatus,
  AgentTask,
  AgentTaskStatus,
} from "@societas/agent-contracts";

// Re-export the closed domain statuses so downstream code has a single import site.
export type { AgentTaskStatus, AgentAttemptStatus };

// Terminal attempt outcomes carry the reason an attempt left `running`. The set is
// closed; `succeeded` is represented by the attempt status, not an outcome kind.
export type AttemptTerminalKind = "failed" | "timed_out" | "cancelled";

export interface AttemptTerminalOutcome {
  kind: AttemptTerminalKind;
  reason: string;
  detail?: Record<string, unknown>;
}

// A storage-owned lease fences a single running attempt. `leaseVersion` monotonically
// increments on every claim/reclaim so a stale token from an older lease is rejected.
// The lease is present exactly while the attempt is `running`.
export interface AttemptLease {
  leaseToken: ID;
  leaseVersion: number;
  leaseOwner: string;
  leaseExpiresAt: ISODateTime;
  heartbeatAt: ISODateTime;
}

// The token + version that finalized an attempt. It is preserved after terminal
// completion/failure so exact completion replay can distinguish the finalizing fence
// from a stale pre-reclaim token; the live `lease` is cleared on finalization but this
// evidence survives.
export interface CompletingFence {
  leaseToken: ID;
  leaseVersion: number;
}

// The durable task wraps the pinned domain payload with storage-owned lifecycle
// metadata. `task.status` is authoritative for lifecycle state; this wrapper adds only
// storage concerns. `version` guards optimistic transitions; `currentAttemptNumber`
// points at the attempt the task is currently bound to.
export interface DurableAgentTask {
  task: AgentTask;
  version: number;
  currentAttemptNumber: number;
  queuedAt: ISODateTime;
  updatedAt: ISODateTime;
}

// The durable attempt wraps the domain attempt (authoritative for status, hashes, and
// start/finish timing) with storage-owned fencing and finalization metadata.
//   - `leaseVersion` is monotonic and always present: 0 while queued, incremented on
//     each claim/reclaim, and preserved through terminal states.
//   - `lease` is present exactly while (and only while) the attempt is `running`.
//   - `completingFence` records the finalizing token/version and survives completion.
//   - `finalRequestHash` is the server-owned replay identity (NOT provider-owned).
export interface DurableAgentAttempt {
  attempt: AgentAttempt;
  leaseVersion: number;
  queuedAt: ISODateTime;
  lease?: AttemptLease;
  completingFence?: CompletingFence;
  finalRequestHash?: string;
  terminalOutcome?: AttemptTerminalOutcome;
}

export interface DurableTaskAttempt {
  task: DurableAgentTask;
  attempt: DurableAgentAttempt;
}

// ---------------------------------------------------------------------------
// Command inputs. These are the pure inputs each transition constructor consumes.
// Storage-owned values (ids, tokens, `now`) are always injected, never derived here.
// ---------------------------------------------------------------------------

export interface ClaimInput {
  owner: string;
  now: ISODateTime;
  leaseToken: ID;
  leaseUntil: ISODateTime;
}

export interface HeartbeatInput {
  leaseToken: ID;
  leaseVersion: number;
  now: ISODateTime;
  leaseUntil: ISODateTime;
}

export interface CompleteInput {
  leaseToken: ID;
  leaseVersion: number;
  now: ISODateTime;
  outputManifestHash: string;
  // Server-owned replay identity, computed at the lifecycle boundary before provider
  // execution — never returned by the provider.
  finalRequestHash: string;
  // Whether every proposed candidate was produced; drives ready vs partial.
  completeness: "complete" | "partial";
}

export interface FailInput {
  leaseToken: ID;
  leaseVersion: number;
  now: ISODateTime;
  outcome: AttemptTerminalOutcome;
}

export interface RetryInput {
  now: ISODateTime;
  // The storage-allocated next attempt number (currentAttemptNumber + 1).
  nextAttemptNumber: number;
}

export interface CancelInput {
  now: ISODateTime;
}

// ---------------------------------------------------------------------------
// Ports. The lifecycle port is the atomic persistence boundary (implemented later
// by the PostgreSQL facade). The provider port runs OUTSIDE that boundary.
// ---------------------------------------------------------------------------

// The provider proposes candidate content for a claimed attempt. It never allocates
// attempt numbers or provider ids, never owns the replay identity (`finalRequestHash`),
// and never touches the lifecycle store; the service hands it an already-claimed
// durable attempt.
export interface AgentProviderResult {
  outputManifestHash: string;
  completeness: "complete" | "partial";
  generated: unknown;
}

export interface AgentProviderPort {
  generate(context: {
    task: DurableAgentTask;
    attempt: DurableAgentAttempt;
  }): Promise<AgentProviderResult>;
}

// Claim result: either a durable attempt was claimed/reclaimed, or nothing eligible.
export type ClaimOutcome =
  | { claimed: true; taskAttempt: DurableTaskAttempt }
  | { claimed: false };

// The atomic lifecycle port. Each method is one transaction in the persistence
// implementation; provider execution is never inside these calls.
export interface AgentLifecyclePort {
  claimOrReclaim(input: ClaimInput): Promise<ClaimOutcome>;
  completeAttempt(
    attemptId: ID,
    input: CompleteInput,
    generated: unknown,
  ): Promise<DurableTaskAttempt>;
  failAttempt(attemptId: ID, input: FailInput): Promise<DurableTaskAttempt>;
}
