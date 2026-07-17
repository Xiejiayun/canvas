// Durable lifecycle metadata for the Agent task/attempt flow (task #95 Slice 1).
//
// The existing `AgentTask` / `AgentAttempt` in @societas/agent-contracts remain the
// closed domain payload. This package does NOT widen their validators; instead the
// durable records *wrap* those payloads with the storage-owned lifecycle metadata
// (versions, lease fencing, terminal outcome) that the persistence facade will own.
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
export interface AttemptLease {
  leaseToken: ID;
  leaseVersion: number;
  leaseOwner: string;
  leaseExpiresAt: ISODateTime;
  heartbeatAt: ISODateTime;
}

// The durable task wraps the pinned domain payload with storage-owned lifecycle
// metadata. `version` guards optimistic transitions; `currentAttemptNumber` points at
// the attempt the task is currently bound to.
export interface DurableAgentTask {
  task: AgentTask;
  status: AgentTaskStatus;
  version: number;
  currentAttemptNumber: number;
  queuedAt: ISODateTime;
  updatedAt: ISODateTime;
}

// The durable attempt wraps the domain attempt with lease fencing and finalization
// hashes. `lease` is present exactly while (and only while) the attempt is `running`.
export interface DurableAgentAttempt {
  attempt: AgentAttempt;
  status: AgentAttemptStatus;
  lease?: AttemptLease;
  finalRequestHash?: string;
  outputManifestHash?: string;
  terminalOutcome?: AttemptTerminalOutcome;
  startedAt?: ISODateTime;
  finishedAt?: ISODateTime;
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
// attempt numbers or provider ids and never touches the lifecycle store; the service
// hands it an already-claimed durable attempt.
export interface AgentProviderResult {
  outputManifestHash: string;
  finalRequestHash: string;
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
