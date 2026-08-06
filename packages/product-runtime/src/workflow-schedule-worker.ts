import { createHash, randomUUID } from "node:crypto";

import type {
  ClaimedWorkflowSchedule,
  CompleteWorkflowScheduleTriggerInput,
} from "@societas/persistence-postgres";
import {
  assertWorkflowGraphRunnable,
  type CreateWorkflowRunInput,
  type WorkflowGraphDocument,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph";

import type { RuntimeWorker } from "./runtime.js";
import { nextWorkflowScheduleOccurrence } from "./workflow-schedule-recurrence.js";

function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
  return `${prefix}:${digest}`;
}

export interface WorkflowScheduleWorkerOptions {
  schedules: {
    claimDueSchedule(input: {
      tenantId: string;
      projectId: string;
      now: string;
      leaseToken: string;
      leaseUntil: string;
    }): Promise<ClaimedWorkflowSchedule | undefined>;
    completeTrigger(input: CompleteWorkflowScheduleTriggerInput): Promise<unknown>;
  };
  graphs: {
    getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined>;
  };
  runs: {
    createRun(input: CreateWorkflowRunInput): Promise<WorkflowRunSnapshot>;
  };
  tenantId: string;
  projectId: string;
  actorId: string;
  owner: string;
  pollMs: number;
  leaseMs: number;
  now?: () => string;
  newId?: () => string;
}

export class WorkflowScheduleWorker implements RuntimeWorker {
  readonly #options: WorkflowScheduleWorkerOptions;
  readonly #now: () => string;
  readonly #newId: () => string;
  #stopRequested = false;
  #wake: (() => void) | undefined;

  constructor(options: WorkflowScheduleWorkerOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#newId = options.newId ?? randomUUID;
  }

  async run(): Promise<void> {
    while (!this.#stopRequested) {
      await this.runOnce();
      if (this.#stopRequested) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.#options.pollMs);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = undefined;
    }
  }

  async stop(): Promise<void> {
    this.#stopRequested = true;
    this.#wake?.();
  }

  async runOnce(): Promise<number> {
    let triggered = 0;
    while (triggered < 50 && !this.#stopRequested) {
      const claimAt = this.#now();
      const claimed = await this.#options.schedules.claimDueSchedule({
        tenantId: this.#options.tenantId,
        projectId: this.#options.projectId,
        now: claimAt,
        leaseToken: `${this.#options.owner}:${this.#newId()}`,
        leaseUntil: new Date(Date.parse(claimAt) + this.#options.leaseMs).toISOString(),
      });
      if (claimed === undefined) break;
      triggered += 1;
      await this.#trigger(claimed, this.#now());
    }
    return triggered;
  }

  async #trigger(schedule: ClaimedWorkflowSchedule, triggeredAt: string): Promise<void> {
    const scheduledFor = schedule.nextRunAt;
    const nextRunAt = nextWorkflowScheduleOccurrence(schedule.cadence, triggeredAt, scheduledFor);
    const triggerId = stableId("workflow-schedule-trigger", schedule.projectId, schedule.scheduleId, scheduledFor);
    let result: CompleteWorkflowScheduleTriggerInput["result"] | undefined;
    const graph = await this.#options.graphs.getCurrentGraph(schedule.projectId, schedule.graphId);
    if (graph === undefined) {
      result = { status: "failed", errorCode: "workflow_graph_not_found" };
    } else {
      try {
        assertWorkflowGraphRunnable(graph);
      } catch {
        result = { status: "failed", errorCode: "workflow_graph_not_runnable", graphVersion: graph.version };
      }
      if (result === undefined) {
        const idempotencyKey = `workflow-schedule:${schedule.scheduleId}:${scheduledFor}`;
        const runId = stableId("workflow-scheduled-run", schedule.projectId, schedule.scheduleId, scheduledFor);
        await this.#options.runs.createRun({
          idempotencyKey,
          run: {
            runId,
            projectId: schedule.projectId,
            graphId: schedule.graphId,
            graphVersion: graph.version,
            policy: structuredClone(schedule.policy),
            createdBy: schedule.createdBy,
            createdAt: scheduledFor,
          },
        });
        result = { status: "run_created", graphVersion: graph.version, runId };
      }
    }
    await this.#options.schedules.completeTrigger({
      tenantId: schedule.tenantId,
      projectId: schedule.projectId,
      scheduleId: schedule.scheduleId,
      leaseToken: schedule.leaseToken,
      triggerId,
      scheduledFor,
      triggeredAt,
      nextRunAt,
      actorId: this.#options.actorId,
      result,
    });
  }
}
