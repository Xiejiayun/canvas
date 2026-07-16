import type { AgentAttempt, AgentTask } from "@societas/agent-contracts";
import type { OutboxEvent, OutboxRepository } from "@societas/persistence-ports";

export const AGENT_JOB_PRESENCE_CHANGED = "agent.job.presence.changed";

export type CoarseJobPresenceStatus = "queued" | "running" | "done" | "failed";

export interface JobPresenceEventContext {
  tenantId: string;
  eventId: string;
  sequence: number;
  correlationId: string;
  causationId: string;
  createdAt: string;
}

export type JobPresenceLifecycleSource =
  | { kind: "task"; task: AgentTask }
  | { kind: "attempt"; task: AgentTask; attempt: AgentAttempt };

export interface EmitJobPresenceEventInput {
  source: JobPresenceLifecycleSource;
  context: JobPresenceEventContext;
}

export type JobPresenceOutboxPort = Pick<OutboxRepository, "appendOutboxEvent">;

export type { AgentAttempt, AgentTask, OutboxEvent };
