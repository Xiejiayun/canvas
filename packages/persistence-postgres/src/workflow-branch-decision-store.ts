import {
  canonicalWorkflowValue,
  hashWorkflowValue,
  type DecideWorkflowBranchInput,
  type WorkflowBranchDecision,
  type WorkflowBranchDecisionStore,
} from "@societas/workflow-graph";

import { PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type WorkflowBranchDecisionStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record";

export class WorkflowBranchDecisionStoreError extends Error {
  constructor(
    readonly code: WorkflowBranchDecisionStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkflowBranchDecisionStoreError";
  }
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", `${path} must be non-empty`);
  }
  return value;
}

function timestamp(value: unknown, path: string): string {
  const item = text(value, path);
  const parsed = new Date(item);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== item) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", `${path} must be a canonical UTC timestamp`);
  }
  return item;
}

function validateInput(input: DecideWorkflowBranchInput): DecideWorkflowBranchInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", "branch decision input must be an object");
  }
  if (Reflect.ownKeys(input).some((field) => field !== "decision" && field !== "idempotencyKey")) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", "branch decision input is not closed");
  }
  const decision = input.decision;
  if (typeof decision !== "object" || decision === null || Array.isArray(decision)) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", "branch decision must be an object");
  }
  const fields = new Set(["decisionId", "projectId", "branchId", "runId", "decision", "decidedBy", "decidedAt"]);
  if (Reflect.ownKeys(decision).some((field) => typeof field !== "string" || !fields.has(field))) {
    throw new WorkflowBranchDecisionStoreError("invalid_record", "branch decision is not closed");
  }
  text(decision.decisionId, "decision.decisionId");
  text(decision.projectId, "decision.projectId");
  text(decision.branchId, "decision.branchId");
  text(decision.runId, "decision.runId");
  if (decision.decision !== "promoted" && decision.decision !== "discarded") {
    throw new WorkflowBranchDecisionStoreError("invalid_record", "decision.decision is unsupported");
  }
  text(decision.decidedBy, "decision.decidedBy");
  timestamp(decision.decidedAt, "decision.decidedAt");
  text(input.idempotencyKey, "idempotencyKey");
  return structuredClone(input);
}

function iso(value: unknown, path: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new PostgresCodecError(`${path} is invalid`, path);
  return date.toISOString();
}

function fromRow(row: SqlRow): WorkflowBranchDecision {
  const decision = {
    decisionId: text(row["decision_id"], "workflow_branch_decision.decision_id"),
    projectId: text(row["project_id"], "workflow_branch_decision.project_id"),
    branchId: text(row["branch_id"], "workflow_branch_decision.branch_id"),
    runId: text(row["run_id"], "workflow_branch_decision.run_id"),
    decision: text(row["decision"], "workflow_branch_decision.decision"),
    decidedBy: text(row["decided_by"], "workflow_branch_decision.decided_by"),
    decidedAt: iso(row["decided_at"], "workflow_branch_decision.decided_at"),
  } as WorkflowBranchDecision;
  if (decision.decision !== "promoted" && decision.decision !== "discarded") {
    throw new PostgresCodecError("workflow branch decision is unsupported", "workflow_branch_decision.decision");
  }
  return decision;
}

async function decisionByBranch(
  sql: SqlExecutor,
  projectId: string,
  branchId: string,
): Promise<WorkflowBranchDecision | undefined> {
  const result = await sql.query(
    `SELECT project_id, branch_id, run_id, decision_id, decision, decided_by, decided_at
     FROM workflow_branch_decision
     WHERE project_id = $1 AND branch_id = $2`,
    [projectId, branchId],
  );
  return result.rows[0] === undefined ? undefined : fromRow(result.rows[0]);
}

export class PostgresWorkflowBranchDecisionStore implements WorkflowBranchDecisionStore {
  constructor(private readonly client: SqlClient) {}

  getDecision(projectId: string, branchId: string): Promise<WorkflowBranchDecision | undefined> {
    text(projectId, "projectId");
    text(branchId, "branchId");
    return decisionByBranch(this.client, projectId, branchId);
  }

  async decide(raw: DecideWorkflowBranchInput): Promise<WorkflowBranchDecision> {
    const input = validateInput(raw);
    const requestHash = hashWorkflowValue(input.decision);
    return this.client.transaction(async (tx) => {
      const replay = await tx.query(
        `SELECT branch_id, request_hash
         FROM workflow_branch_decision
         WHERE project_id = $1 AND decided_by = $2 AND idempotency_key = $3`,
        [input.decision.projectId, input.decision.decidedBy, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0]["request_hash"] !== requestHash) {
          throw new WorkflowBranchDecisionStoreError("conflicting_record", "branch decision idempotency key was reused");
        }
        return (await decisionByBranch(tx, input.decision.projectId, String(replay.rows[0]["branch_id"])))!;
      }
      const run = await tx.query(
        `SELECT document
         FROM workflow_run
         WHERE project_id = $1 AND run_id = $2
         FOR UPDATE`,
        [input.decision.projectId, input.decision.runId],
      );
      const document = run.rows[0]?.["document"] as Record<string, unknown> | undefined;
      const branch = document?.["branch"] as Record<string, unknown> | undefined;
      if (branch?.["branchId"] !== input.decision.branchId) {
        throw new WorkflowBranchDecisionStoreError("missing_record", "workflow branch run was not found");
      }
      const existing = await decisionByBranch(tx, input.decision.projectId, input.decision.branchId);
      if (existing !== undefined) {
        if (canonicalWorkflowValue(existing) === canonicalWorkflowValue(input.decision)) return existing;
        throw new WorkflowBranchDecisionStoreError("conflicting_record", "workflow branch already has a terminal decision");
      }
      await tx.query(
        `INSERT INTO workflow_branch_decision
           (project_id, branch_id, run_id, decision_id, decision, decided_by, decided_at, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          input.decision.projectId,
          input.decision.branchId,
          input.decision.runId,
          input.decision.decisionId,
          input.decision.decision,
          input.decision.decidedBy,
          input.decision.decidedAt,
          input.idempotencyKey,
          requestHash,
        ],
      );
      return structuredClone(input.decision);
    });
  }
}
