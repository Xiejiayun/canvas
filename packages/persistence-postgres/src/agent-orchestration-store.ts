import { createHash } from "node:crypto";

import {
  validateAgentRun,
  validateAgentRunObservation,
  validateAgentRunObservationTransition,
  type AgentPhase,
  type AgentRun,
  type AgentRunObservation,
} from "@societas/agent-lifecycle-contracts";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type AgentOrchestrationStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record";

export class AgentOrchestrationStoreError extends Error {
  constructor(
    readonly code: AgentOrchestrationStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AgentOrchestrationStoreError";
  }
}

export interface StoredAgentOrchestrationRun {
  projectId: string;
  boardId: string;
  taskId: string;
  authorizedPhases: AgentPhase[];
  run: AgentRun;
  observationVersion: number;
  observation: AgentRunObservation;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface CreateAgentOrchestrationRunInput {
  projectId: string;
  boardId: string;
  taskId: string;
  authorizedPhases: AgentPhase[];
  run: AgentRun;
  observation: AgentRunObservation;
  actorId: string;
  idempotencyKey: string;
}

export interface SaveAgentRunObservationInput {
  projectId: string;
  runId: string;
  expectedVersion: number;
  observation: AgentRunObservation;
  actorId: string;
  idempotencyKey: string;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AgentOrchestrationStoreError("invalid_record", `${path} must be a non-empty string`);
  }
  return value;
}

function iso(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  throw new PostgresCodecError(`${path} is not a valid timestamp`, path);
}

function phases(value: unknown, path: string): AgentPhase[] {
  const allowed = new Set<AgentPhase>([
    "interpret", "spec", "code", "build", "test", "render", "critique", "repair", "package",
  ]);
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || !allowed.has(item as AgentPhase))) {
    throw new AgentOrchestrationStoreError("invalid_record", `${path} must contain supported phases`);
  }
  if (new Set(value).size !== value.length) {
    throw new AgentOrchestrationStoreError("invalid_record", `${path} must not contain duplicates`);
  }
  return [...value] as AgentPhase[];
}

function validateRun(run: unknown, authorizedPhases: readonly AgentPhase[]): AgentRun {
  const candidate = structuredClone(run);
  try {
    validateAgentRun(candidate, authorizedPhases);
  } catch (error) {
    throw new AgentOrchestrationStoreError(
      "invalid_record",
      `AgentRun is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return candidate;
}

function validateObservation(observation: unknown, run: AgentRun): AgentRunObservation {
  const candidate = structuredClone(observation);
  try {
    validateAgentRunObservation(candidate, run);
  } catch (error) {
    throw new AgentOrchestrationStoreError(
      "invalid_record",
      `AgentRunObservation is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return candidate;
}

function validateObservationTransition(
  previous: AgentRunObservation,
  next: AgentRunObservation,
  run: AgentRun,
): void {
  try {
    validateAgentRunObservationTransition(previous, next, run);
  } catch (error) {
    throw new AgentOrchestrationStoreError(
      "invalid_record",
      `Agent observation transition is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function assertClosed(value: object, allowed: readonly string[], label: string): void {
  const keys = Reflect.ownKeys(value);
  const fields = new Set(allowed);
  if (keys.some((key) => typeof key !== "string" || !fields.has(key))) {
    throw new AgentOrchestrationStoreError("invalid_record", `${label} must be closed`);
  }
}

function validateCreateInput(raw: CreateAgentOrchestrationRunInput): CreateAgentOrchestrationRunInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AgentOrchestrationStoreError("invalid_record", "Agent orchestration create input must be an object");
  }
  assertClosed(raw, ["projectId", "boardId", "taskId", "authorizedPhases", "run", "observation", "actorId", "idempotencyKey"], "Agent orchestration create input");
  const authorizedPhases = phases(raw.authorizedPhases, "authorizedPhases");
  const run = validateRun(raw.run, authorizedPhases);
  const observation = validateObservation(raw.observation, run);
  requiredString(raw.projectId, "projectId");
  requiredString(raw.boardId, "boardId");
  requiredString(raw.taskId, "taskId");
  requiredString(raw.actorId, "actorId");
  requiredString(raw.idempotencyKey, "idempotencyKey");
  if (run.createdAt !== observation.updatedAt) {
    throw new AgentOrchestrationStoreError("invalid_record", "initial Run and observation must share one timestamp");
  }
  if (run.status !== "planned" || observation.status !== "planned") {
    throw new AgentOrchestrationStoreError("invalid_record", "a durable Agent orchestration Run must begin planned");
  }
  return structuredClone({ ...raw, authorizedPhases, run, observation });
}

function validateSaveInput(raw: SaveAgentRunObservationInput): SaveAgentRunObservationInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new AgentOrchestrationStoreError("invalid_record", "Agent observation save input must be an object");
  }
  assertClosed(raw, ["projectId", "runId", "expectedVersion", "observation", "actorId", "idempotencyKey"], "Agent observation save input");
  requiredString(raw.projectId, "projectId");
  requiredString(raw.runId, "runId");
  requiredString(raw.actorId, "actorId");
  requiredString(raw.idempotencyKey, "idempotencyKey");
  if (!Number.isSafeInteger(raw.expectedVersion) || raw.expectedVersion < 1) {
    throw new AgentOrchestrationStoreError("invalid_record", "expectedVersion must be a positive safe integer");
  }
  return structuredClone(raw);
}

const CURRENT_SELECT = `
  SELECT r.project_id, r.board_id, r.task_id, r.run_id, r.authorized_phases,
         r.document AS run_document, r.plan_hash, r.created_by, r.created_at,
         o.version AS observation_version, o.document AS observation_document,
         o.content_hash AS observation_hash, o.created_by AS observation_created_by,
         o.created_at AS observation_created_at
  FROM agent_orchestration_run r
  JOIN agent_orchestration_observation_revision o
    ON o.project_id = r.project_id AND o.run_id = r.run_id`;

function storedFromRow(row: SqlRow): StoredAgentOrchestrationRun {
  let authorizedPhases: AgentPhase[];
  let run: AgentRun;
  let observation: AgentRunObservation;
  try {
    authorizedPhases = phases(structuredClone(row.authorized_phases), "agent_orchestration_run.authorized_phases");
    run = validateRun(row.run_document, authorizedPhases);
    observation = validateObservation(row.observation_document, run);
  } catch (error) {
    throw new PostgresCodecError(
      `stored Agent orchestration document is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "agent_orchestration_run.document",
    );
  }
  const observationVersion = int8ToSafeNumber(row.observation_version, "agent_orchestration_observation_revision.version");
  const createdAt = iso(row.created_at, "agent_orchestration_run.created_at");
  const updatedAt = iso(row.observation_created_at, "agent_orchestration_observation_revision.created_at");
  if (
    run.runId !== row.run_id
    || run.createdAt !== createdAt
    || observation.runId !== row.run_id
    || observation.updatedAt !== updatedAt
    || digest(run) !== row.plan_hash
    || digest(observation) !== row.observation_hash
  ) {
    throw new PostgresCodecError(
      "stored Agent orchestration columns disagree with their documents",
      "agent_orchestration_run.document",
    );
  }
  return {
    projectId: requiredString(row.project_id, "agent_orchestration_run.project_id"),
    boardId: requiredString(row.board_id, "agent_orchestration_run.board_id"),
    taskId: requiredString(row.task_id, "agent_orchestration_run.task_id"),
    authorizedPhases,
    run,
    observationVersion,
    observation,
    createdBy: requiredString(row.created_by, "agent_orchestration_run.created_by"),
    createdAt,
    updatedBy: requiredString(row.observation_created_by, "agent_orchestration_observation_revision.created_by"),
    updatedAt,
  };
}

async function getStored(
  client: SqlExecutor,
  projectId: string,
  runId: string,
  version?: number,
): Promise<StoredAgentOrchestrationRun | undefined> {
  const result = await client.query(
    `${CURRENT_SELECT}
     WHERE r.project_id = $1 AND r.run_id = $2
       AND o.version = ${version === undefined ? "r.current_observation_version" : "$3"}`,
    version === undefined ? [projectId, runId] : [projectId, runId, version],
  );
  return result.rows[0] === undefined ? undefined : storedFromRow(result.rows[0]);
}

export class PostgresAgentOrchestrationStore {
  constructor(private readonly client: SqlClient) {}

  async getRun(projectId: string, runId: string): Promise<StoredAgentOrchestrationRun | undefined> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    return getStored(this.client, projectId, runId);
  }

  async getObservationRevision(
    projectId: string,
    runId: string,
    version: number,
  ): Promise<StoredAgentOrchestrationRun | undefined> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new AgentOrchestrationStoreError("invalid_record", "version must be a positive safe integer");
    }
    return getStored(this.client, projectId, runId, version);
  }

  async listTaskRuns(projectId: string, boardId: string, taskId: string): Promise<StoredAgentOrchestrationRun[]> {
    requiredString(projectId, "projectId");
    requiredString(boardId, "boardId");
    requiredString(taskId, "taskId");
    const result = await this.client.query(
      `${CURRENT_SELECT}
       WHERE r.project_id = $1 AND r.board_id = $2 AND r.task_id = $3
         AND o.version = r.current_observation_version
       ORDER BY r.created_at ASC, r.run_id ASC`,
      [projectId, boardId, taskId],
    );
    return result.rows.map(storedFromRow);
  }

  async createRun(rawInput: CreateAgentOrchestrationRunInput): Promise<StoredAgentOrchestrationRun> {
    const input = validateCreateInput(rawInput);
    const requestHash = digest(input);
    const planHash = digest(input.run);
    const observationHash = digest(input.observation);
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [digest([input.projectId, input.run.runId])]);
      const replay = await tx.query(
        `SELECT request_hash, observation_version
         FROM agent_orchestration_save_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND run_id = $3 AND idempotency_key = $4`,
        [input.projectId, input.actorId, input.run.runId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new AgentOrchestrationStoreError("conflicting_record", "Agent orchestration idempotency key was reused");
        }
        const version = int8ToSafeNumber(replay.rows[0].observation_version, "agent_orchestration_save_idempotency.observation_version");
        const durable = await getStored(tx, input.projectId, input.run.runId, version);
        if (durable === undefined || digest(durable.run) !== planHash || digest(durable.observation) !== observationHash) {
          throw new PostgresCodecError("Agent orchestration replay points to divergent state", "agent_orchestration_save_idempotency");
        }
        return structuredClone(durable);
      }

      const task = await tx.query(
        "SELECT project_id, board_id FROM agent_task WHERE task_id = $1 FOR SHARE",
        [input.taskId],
      );
      if (task.rows[0] === undefined) {
        throw new AgentOrchestrationStoreError("missing_record", "Agent task does not exist");
      }
      if (task.rows[0].project_id !== input.projectId || task.rows[0].board_id !== input.boardId) {
        throw new AgentOrchestrationStoreError("conflicting_record", "Agent task identity does not match the orchestration Run");
      }
      const existing = await tx.query(
        "SELECT 1 FROM agent_orchestration_run WHERE project_id = $1 AND run_id = $2",
        [input.projectId, input.run.runId],
      );
      if (existing.rows[0] !== undefined) {
        throw new AgentOrchestrationStoreError("conflicting_record", "Agent orchestration Run already exists");
      }
      await tx.query(
        `INSERT INTO agent_orchestration_run
         (project_id, run_id, board_id, task_id, authorized_phases, document, plan_hash,
          current_observation_version, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10)`,
        [
          input.projectId, input.run.runId, input.boardId, input.taskId,
          JSON.stringify(input.authorizedPhases), input.run, planHash, input.actorId,
          input.run.createdAt, input.observation.updatedAt,
        ],
      );
      await tx.query(
        `INSERT INTO agent_orchestration_observation_revision
         (project_id, run_id, version, document, content_hash, created_by, created_at)
         VALUES ($1,$2,1,$3,$4,$5,$6)`,
        [input.projectId, input.run.runId, input.observation, observationHash, input.actorId, input.observation.updatedAt],
      );
      await tx.query(
        `INSERT INTO agent_orchestration_save_idempotency
         (project_id, actor_id, run_id, idempotency_key, request_hash, observation_version, created_at)
         VALUES ($1,$2,$3,$4,$5,1,$6)`,
        [input.projectId, input.actorId, input.run.runId, input.idempotencyKey, requestHash, input.observation.updatedAt],
      );
      const stored = await getStored(tx, input.projectId, input.run.runId, 1);
      if (stored === undefined) throw new PostgresCodecError("new Agent orchestration Run disappeared", "agent_orchestration_run");
      return structuredClone(stored);
    });
  }

  async saveObservation(rawInput: SaveAgentRunObservationInput): Promise<StoredAgentOrchestrationRun> {
    const input = validateSaveInput(rawInput);
    const requestHash = digest(input);
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [digest([input.projectId, input.runId])]);
      const replay = await tx.query(
        `SELECT request_hash, observation_version
         FROM agent_orchestration_save_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND run_id = $3 AND idempotency_key = $4`,
        [input.projectId, input.actorId, input.runId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new AgentOrchestrationStoreError("conflicting_record", "Agent observation idempotency key was reused");
        }
        const version = int8ToSafeNumber(replay.rows[0].observation_version, "agent_orchestration_save_idempotency.observation_version");
        const durable = await getStored(tx, input.projectId, input.runId, version);
        if (durable === undefined || digest(durable.observation) !== digest(input.observation)) {
          throw new PostgresCodecError("Agent observation replay points to divergent state", "agent_orchestration_save_idempotency");
        }
        return structuredClone(durable);
      }
      const current = await tx.query(
        `${CURRENT_SELECT}
         WHERE r.project_id = $1 AND r.run_id = $2
           AND o.version = r.current_observation_version
         FOR UPDATE OF r`,
        [input.projectId, input.runId],
      );
      if (current.rows[0] === undefined) {
        throw new AgentOrchestrationStoreError("missing_record", "Agent orchestration Run does not exist");
      }
      const stored = storedFromRow(current.rows[0]);
      const observation = validateObservation(input.observation, stored.run);
      if (stored.observationVersion !== input.expectedVersion) {
        throw new AgentOrchestrationStoreError("conflicting_record", "Agent observation head changed", {
          expectedVersion: input.expectedVersion,
          currentVersion: stored.observationVersion,
        });
      }
      if (Date.parse(observation.updatedAt) < Date.parse(stored.updatedAt)) {
        throw new AgentOrchestrationStoreError("conflicting_record", "Agent observation time moved backwards");
      }
      validateObservationTransition(stored.observation, observation, stored.run);
      const version = input.expectedVersion + 1;
      const contentHash = digest(observation);
      await tx.query(
        `INSERT INTO agent_orchestration_observation_revision
         (project_id, run_id, version, document, content_hash, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.projectId, input.runId, version, observation, contentHash, input.actorId, observation.updatedAt],
      );
      await tx.query(
        `UPDATE agent_orchestration_run
         SET current_observation_version = $3, updated_at = $4
         WHERE project_id = $1 AND run_id = $2`,
        [input.projectId, input.runId, version, observation.updatedAt],
      );
      await tx.query(
        `INSERT INTO agent_orchestration_save_idempotency
         (project_id, actor_id, run_id, idempotency_key, request_hash, observation_version, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.projectId, input.actorId, input.runId, input.idempotencyKey, requestHash, version, observation.updatedAt],
      );
      const next = await getStored(tx, input.projectId, input.runId, version);
      if (next === undefined) throw new PostgresCodecError("saved Agent observation disappeared", "agent_orchestration_observation_revision");
      return structuredClone(next);
    });
  }
}
