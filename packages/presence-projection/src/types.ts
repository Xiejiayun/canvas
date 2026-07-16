import type { OutboxEvent } from "@societas/persistence-ports";

export const AGENT_JOB_PRESENCE_CHANGED = "agent.job.presence.changed";

export type JobPresenceStatus = "queued" | "running" | "done" | "failed";

export interface JobPresence {
  readonly jobId: string;
  readonly memberId: string;
  readonly type: string;
  readonly status: JobPresenceStatus;
  readonly updatedAt: string;
}

export interface PresenceReadModel {
  getJobPresence(jobId: string): JobPresence | undefined;
  listActiveJobs(): readonly JobPresence[];
  listJobsForMember(memberId: string): readonly JobPresence[];
}

export interface PresenceProjectionResult {
  readonly readModel: PresenceReadModel;
  readonly projectedEventIds: readonly string[];
}

export interface ProjectPresenceOptions {
  readonly previous?: PresenceProjectionResult;
}

export type { OutboxEvent };
