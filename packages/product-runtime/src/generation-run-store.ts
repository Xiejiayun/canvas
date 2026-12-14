import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  bindSqlClientToTransaction,
  PlacementMutationError,
  PostgresPrototypeDraftSaveFacade,
  type SqlClient,
  type SqlExecutor,
  type SqlRow,
} from "@societas/persistence-postgres";
import type { WorkspaceProductPort } from "./workspace-handler.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationInput, PrototypeGenerationProgress } from "./prototype-generation-provider.js";

export type SavedGenerationProviderInput = Omit<PrototypeGenerationInput, "signal" | "onProgress" | "onInteraction" | "onCheckpoint" | "resumeCheckpoint">;
export interface GenerationRunScope { tenantId: string; projectId: string; boardId: string }
export interface GenerationRunRecord extends GenerationRunScope {
  generationId: string;
  prototypeId: string;
  actorId: string;
  request: Record<string, unknown>;
  providerInput?: SavedGenerationProviderInput;
  checkpoint?: PrototypeGenerationCheckpoint;
  hasCheckpoint?: boolean;
  hasNativeDraft?: boolean;
  progress?: PrototypeGenerationProgress;
  pagePreviews: NonNullable<PrototypeGenerationProgress["pagePreview"]>[];
  status: "running" | "interrupted" | "failed" | "completed";
  failure?: { code: string; message: string };
  createdAt: string;
  updatedAt: string;
  leaseExpiresAt?: string;
}
export interface GenerationRunClaim { run: GenerationRunRecord; token?: string }
export interface GenerationRunStore {
  list(scope: GenerationRunScope): Promise<GenerationRunRecord[]>;
  get(scope: GenerationRunScope, generationId: string): Promise<GenerationRunRecord | undefined>;
  claim(input: GenerationRunScope & { generationId: string; prototypeId: string; actorId: string; request: Record<string, unknown> }): Promise<GenerationRunClaim>;
  renew(scope: GenerationRunScope, generationId: string, token: string): Promise<void>;
  save(scope: GenerationRunScope, generationId: string, token: string, update: { providerInput?: SavedGenerationProviderInput; checkpoint?: PrototypeGenerationCheckpoint; progress?: PrototypeGenerationProgress }): Promise<void>;
  finish(scope: GenerationRunScope, generationId: string, token: string, status: "completed" | "interrupted" | "failed", failure?: { code: string; message: string }): Promise<void>;
  commitDraft(scope: GenerationRunScope, generationId: string, token: string, input: Parameters<WorkspaceProductPort["commitDraftSave"]>[0]): ReturnType<WorkspaceProductPort["commitDraftSave"]>;
}
export class GenerationRunError extends Error {
  constructor(readonly code: "generation_already_running" | "generation_identity_conflict" | "generation_lease_lost" | "canvas_deleted", message: string) { super(message); }
}
class GenerationDraftConflictRollback extends Error {
  constructor(readonly result: Extract<Awaited<ReturnType<WorkspaceProductPort["commitDraftSave"]>>, { status: "conflict" }>) {
    super("Generation draft and Board must roll back together.");
  }
}
const scopeValues = (scope: GenerationRunScope, generationId?: string) => [scope.tenantId, scope.projectId, scope.boardId, ...(generationId === undefined ? [] : [generationId])];
const scopeWhere = "tenant_id = $1 AND project_id = $2 AND board_id = $3";
const runWhere = `${scopeWhere} AND generation_id = $4`;
const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
function fromRow(row: SqlRow): GenerationRunRecord {
  const expired = row.status === "running" && row.lease_active !== true;
  return {
    tenantId: String(row.tenant_id), projectId: String(row.project_id), boardId: String(row.board_id),
    generationId: String(row.generation_id), prototypeId: String(row.prototype_id), actorId: String(row.actor_id),
    request: row.request as Record<string, unknown>, status: expired ? "interrupted" : row.status as GenerationRunRecord["status"],
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), pagePreviews: Object.values(row.page_previews as Record<string, NonNullable<PrototypeGenerationProgress["pagePreview"]>>),
    ...(row.provider_input == null ? {} : { providerInput: row.provider_input as SavedGenerationProviderInput }),
    ...(row.checkpoint == null ? {} : { checkpoint: row.checkpoint as PrototypeGenerationCheckpoint }),
    hasCheckpoint: row.has_checkpoint === true || row.checkpoint != null,
    hasNativeDraft: row.has_native_draft === true || (row.checkpoint as PrototypeGenerationCheckpoint | null)?.nativeDocument !== undefined,
    ...(row.progress == null ? {} : { progress: row.progress as PrototypeGenerationProgress }),
    ...(row.failure == null ? {} : { failure: row.failure as NonNullable<GenerationRunRecord["failure"]> }),
    ...(row.lease_expires_at == null ? {} : { leaseExpiresAt: iso(row.lease_expires_at) }),
  };
}
export function generationRunView(run: GenerationRunRecord, actorId?: string): Record<string, unknown> {
  const progress = run.progress === undefined ? undefined : { ...run.progress };
  if (progress !== undefined) delete progress.pagePreview;
  return {
    generationId: run.generationId, prototypeId: run.prototypeId, idempotencyKey: run.request["idempotencyKey"], status: run.status,
    canResume: run.actorId === actorId && (run.status === "interrupted" || run.status === "failed"),
    hasCheckpoint: run.hasCheckpoint === true || run.checkpoint !== undefined,
    hasNativeDraft: run.hasNativeDraft === true || run.checkpoint?.nativeDocument !== undefined,
    intent: run.request["intent"], kind: run.request["kind"], scope: run.request["scope"], anchor: run.request["anchor"],
    createdAt: run.createdAt, updatedAt: run.updatedAt, pagePreviews: run.status === "completed" ? [] : run.pagePreviews,
    ...(progress === undefined ? {} : { progress }),
    ...(run.failure === undefined ? {} : { failure: run.failure }),
  };
}

export interface GenerationRunExecution {
  fence?: GenerationCommitFence;
  beforeCommit?(): Promise<void>;
  run?: GenerationRunRecord;
  signal?: AbortSignal;
  onProgress?: (progress: PrototypeGenerationProgress) => void;
  onCheckpoint?: (checkpoint: PrototypeGenerationCheckpoint) => Promise<void>;
  saveProviderInput(input: SavedGenerationProviderInput): Promise<void>;
  commitDraft(input: Parameters<WorkspaceProductPort["commitDraftSave"]>[0]): ReturnType<WorkspaceProductPort["commitDraftSave"]>;
}

export async function executeDurableGeneration(
  store: GenerationRunStore | undefined,
  input: Parameters<GenerationRunStore["claim"]>[0],
  signal: AbortSignal | undefined,
  onProgress: ((progress: PrototypeGenerationProgress) => void) | undefined,
  commitDraft: WorkspaceProductPort["commitDraftSave"],
  execute: (execution: GenerationRunExecution) => Promise<{ statusCode: number; body: unknown }>,
  onClaimed?: () => void,
): Promise<{ statusCode: number; body: unknown }> {
  if (store === undefined) return execute({ ...(signal === undefined ? {} : { signal }), ...(onProgress === undefined ? {} : { onProgress }), async saveProviderInput() {}, commitDraft });
  let claimed: GenerationRunClaim;
  try { claimed = await store.claim(input); }
  catch (error) {
    if (!(error instanceof GenerationRunError)) throw error;
    return { statusCode: 409, body: { rejection: { code: error.code, message: error.message } } };
  }
  const token = claimed.token;
  if (token === undefined) return execute({ run: claimed.run, ...(signal === undefined ? {} : { signal }), async saveProviderInput() {}, commitDraft });
  const controller = new AbortController();
  const executionSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
  let pending = Promise.resolve();
  let heartbeatInFlight: Promise<void> | undefined;
  let heartbeatStopped = false;
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const task = pending.catch(() => undefined).then(work);
    pending = task.then(() => undefined, () => undefined);
    void task.catch(error => {
      if (error instanceof GenerationRunError) controller.abort(error);
    });
    return task;
  };
  const stopHeartbeat = async () => {
    if (!heartbeatStopped) {
      heartbeatStopped = true;
      clearInterval(heartbeat);
    }
    if (heartbeatInFlight !== undefined) {
      await heartbeatInFlight.catch(() => undefined);
    }
  };
  const heartbeat = setInterval(() => {
    if (heartbeatStopped || heartbeatInFlight !== undefined) return;
    const beat = store.renew(input, input.generationId, token)
      .catch(error => controller.abort(error))
      .finally(() => {
        if (heartbeatInFlight === beat) heartbeatInFlight = undefined;
      });
    heartbeatInFlight = beat;
  }, 10_000);
  heartbeat.unref();
  try {
    executionSignal.throwIfAborted();
    onClaimed?.();
    const response = await execute({
      run: claimed.run, signal: executionSignal,
      fence: { ...input, token },
      async beforeCommit() {
        await enqueue(async () => {
          await stopHeartbeat();
          executionSignal.throwIfAborted();
        });
      },
      onProgress(progress) {
        const saved = structuredClone(progress);
        void enqueue(async () => {
          await store.save(input, input.generationId, token, { progress: saved });
          claimed.run.progress = saved;
          try { onProgress?.(saved); } catch { /* An observer failure must not cancel durably saved work. */ }
        }).catch(() => undefined);
      },
      onCheckpoint(checkpoint) {
        const saved = structuredClone(checkpoint);
        return enqueue(async () => {
          try {
            await store.save(input, input.generationId, token, { checkpoint: saved });
            claimed.run.checkpoint = saved;
          } catch (error) {
            controller.abort(error);
            throw error;
          }
        });
      },
      saveProviderInput(providerInput) {
        return enqueue(async () => {
          try {
            await store.save(input, input.generationId, token, { providerInput });
          } catch (error) {
            controller.abort(error);
            throw error;
          }
        });
      },
      async commitDraft(draft) {
        return enqueue(async () => {
          await stopHeartbeat();
          executionSignal.throwIfAborted();
          return store.commitDraft(input, input.generationId, token, draft);
        });
      },
    });
    await enqueue(async () => {
      await stopHeartbeat();
      const failure = typeof response.body === "object" && response.body !== null && "rejection" in response.body
        ? (response.body as { rejection: { code: string; message: string } }).rejection : undefined;
      await store.finish(input, input.generationId, token, response.statusCode === 201 ? "completed" : executionSignal.aborted ? "interrupted" : "failed", failure);
    });
    return response;
  } catch (error) {
    const writeForbidden = error instanceof PlacementMutationError && error.code === "project_write_forbidden";
    const failure = error instanceof GenerationRunError || writeForbidden ? { code: error.code, message: error.message }
      : { code: "generation_interrupted", message: "This task was interrupted. Its saved progress is available to resume." };
    try {
      await enqueue(async () => {
        await stopHeartbeat();
        await store.finish(input, input.generationId, token, "interrupted", failure);
      });
    } catch { /* A newer owner must retain its lease and state. */ }
    return { statusCode: writeForbidden ? 403 : error instanceof GenerationRunError ? 409 : 503, body: { rejection: failure } };
  } finally {
    await stopHeartbeat();
  }
}

export interface GenerationCommitFence extends GenerationRunScope { generationId: string; token: string }

/** Native placement and completion share the lease-fenced transaction. */
export async function commitNativeGeneration<T>(sql: SqlClient, fence: GenerationCommitFence | undefined, mutate: (sql: SqlClient) => Promise<T>): Promise<T> {
  if (fence === undefined) return mutate(sql);
  return sql.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify(scopeValues(fence))}`]);
    const values = [...scopeValues(fence, fence.generationId), fence.token];
    const locked = await tx.query(`SELECT generation_id FROM canvas_generation_run WHERE ${runWhere} AND owner_token = $5 AND status = 'running' AND lease_expires_at > clock_timestamp() FOR UPDATE`, values);
    if (locked.rowCount !== 1) throw new GenerationRunError("generation_lease_lost", "The task was taken over by another server. Reload its saved progress.");
    const result = await mutate(bindSqlClientToTransaction(tx));
    await tx.query(`UPDATE canvas_generation_run SET status = 'completed', failure = NULL, lease_expires_at = NULL, updated_at = clock_timestamp() WHERE ${runWhere} AND owner_token = $5`, values);
    return result;
  });
}

/** Generation ownership is fenced in PostgreSQL, including the final Board transaction. */
export class PostgresGenerationRunStore implements GenerationRunStore {
  constructor(
    private readonly sql: SqlClient,
    private readonly leaseMs = 45_000,
    private readonly authorizeDraft?: (tx: SqlExecutor) => Promise<void>,
  ) {}
  async list(scope: GenerationRunScope) {
    const result = await this.sql.query(`SELECT tenant_id, project_id, board_id, generation_id, prototype_id, actor_id, request, status, failure, created_at, updated_at,
      progress - 'pagePreview' AS progress, checkpoint IS NOT NULL AS has_checkpoint, jsonb_typeof(checkpoint->'nativeDocument') = 'object' AS has_native_draft, CASE WHEN status = 'completed' THEN '{}'::jsonb ELSE page_previews END AS page_previews,
      lease_expires_at, lease_expires_at > clock_timestamp() AS lease_active
      FROM canvas_generation_run WHERE ${scopeWhere} ORDER BY created_at, generation_id`, scopeValues(scope));
    return result.rows.map(fromRow);
  }
  async get(scope: GenerationRunScope, generationId: string) {
    const result = await this.sql.query(`SELECT *, lease_expires_at > clock_timestamp() AS lease_active FROM canvas_generation_run WHERE ${runWhere}`, scopeValues(scope, generationId));
    return result.rows[0] === undefined ? undefined : fromRow(result.rows[0]);
  }
  async claim(input: GenerationRunScope & { generationId: string; prototypeId: string; actorId: string; request: Record<string, unknown> }) {
    return this.sql.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify(scopeValues(input))}`]);
      const canvas = await tx.query("SELECT deleted_at FROM canvas WHERE tenant_id = $1 AND project_id = $2 AND canvas_id = $3", scopeValues(input));
      if (canvas.rows[0]?.deleted_at != null) throw new GenerationRunError("canvas_deleted", "This canvas was deleted. Create a new canvas to generate again.");
      await tx.query(`INSERT INTO canvas_generation_run (tenant_id, project_id, board_id, generation_id, prototype_id, actor_id, request, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'interrupted') ON CONFLICT DO NOTHING`, [...scopeValues(input, input.generationId), input.prototypeId, input.actorId, input.request]);
      const existing = await tx.query(`SELECT *, lease_expires_at > clock_timestamp() AS lease_active FROM canvas_generation_run WHERE ${runWhere} FOR UPDATE`, scopeValues(input, input.generationId));
      const row = existing.rows[0];
      if (row === undefined || row.actor_id !== input.actorId || !isDeepStrictEqual(row.request, input.request)) throw new GenerationRunError("generation_identity_conflict", "Generation key was reused with a different request or owner.");
      const run = fromRow(row);
      if (run.status === "completed") return { run };
      if (run.status === "running") throw new GenerationRunError("generation_already_running", "This task is still running. Its saved progress will remain available.");
      const token = randomUUID();
      const updated = await tx.query(`UPDATE canvas_generation_run SET status = 'running', owner_token = $5, lease_expires_at = clock_timestamp() + $6 * interval '1 millisecond', failure = NULL, updated_at = clock_timestamp() WHERE ${runWhere} RETURNING *, true AS lease_active`, [...scopeValues(input, input.generationId), token, this.leaseMs]);
      return { run: fromRow(updated.rows[0]!), token };
    });
  }
  async renew(scope: GenerationRunScope, generationId: string, token: string) {
    const result = await this.sql.query(`UPDATE canvas_generation_run SET lease_expires_at = clock_timestamp() + $6 * interval '1 millisecond' WHERE ${runWhere} AND owner_token = $5 AND status = 'running' AND lease_expires_at > clock_timestamp()`, [...scopeValues(scope, generationId), token, this.leaseMs]);
    if (result.rowCount !== 1) throw new GenerationRunError("generation_lease_lost", "The task was taken over by another server. Reload its saved progress.");
  }
  async save(scope: GenerationRunScope, generationId: string, token: string, update: { providerInput?: SavedGenerationProviderInput; checkpoint?: PrototypeGenerationCheckpoint; progress?: PrototypeGenerationProgress }) {
    const progress = update.progress ?? update.checkpoint?.progress;
    const preview = progress?.pagePreview;
    const result = await this.sql.query(`UPDATE canvas_generation_run SET provider_input = COALESCE($6, provider_input), checkpoint = COALESCE($7, checkpoint),
      progress = COALESCE($8, progress), page_previews = page_previews || $9::jsonb, updated_at = clock_timestamp()
      WHERE ${runWhere} AND owner_token = $5 AND status = 'running' AND lease_expires_at > clock_timestamp()`, [...scopeValues(scope, generationId), token, update.providerInput ?? null, update.checkpoint ?? null, progress ?? null, preview === undefined ? {} : { [preview.pageId]: preview }]);
    if (result.rowCount !== 1) throw new GenerationRunError("generation_lease_lost", "The task was taken over by another server. Reload its saved progress.");
  }
  async finish(scope: GenerationRunScope, generationId: string, token: string, status: "completed" | "interrupted" | "failed", failure?: { code: string; message: string }) {
    const result = await this.sql.query(`UPDATE canvas_generation_run SET status = $6, failure = $7,
      owner_token = CASE WHEN $6 = 'completed' THEN $5 ELSE NULL END, lease_expires_at = NULL,
      updated_at = CASE WHEN status = 'completed' THEN updated_at ELSE clock_timestamp() END
      WHERE ${runWhere} AND owner_token = $5 AND ((status = 'running' AND lease_expires_at > clock_timestamp()) OR (status = 'completed' AND $6 = 'completed'))`, [...scopeValues(scope, generationId), token, status, failure ?? null]);
    if (result.rowCount !== 1) throw new GenerationRunError("generation_lease_lost", "The task was taken over by another server. Reload its saved progress.");
  }
  async commitDraft(scope: GenerationRunScope, generationId: string, token: string, input: Parameters<WorkspaceProductPort["commitDraftSave"]>[0]) {
    try { return await this.sql.transaction(async tx => {
      const result = await tx.query(`SELECT generation_id FROM canvas_generation_run WHERE ${runWhere} AND owner_token = $5 AND status = 'running' AND lease_expires_at > clock_timestamp() FOR UPDATE`, [...scopeValues(scope, generationId), token]);
      if (result.rowCount !== 1) throw new GenerationRunError("generation_lease_lost", "The task was taken over by another server. Reload its saved progress.");
      await this.authorizeDraft?.(tx);
      const saved = await new PostgresPrototypeDraftSaveFacade(bindSqlClientToTransaction(tx)).saveDraft(input);
      // The facade's bound transaction cannot roll back this outer transaction;
      // propagate a conflict across its boundary before returning the result.
      if (saved?.status === "conflict") throw new GenerationDraftConflictRollback(saved);
      // Completion and placement become visible together. A process exit after
      // this commit must not strand a finished artifact in an interrupted run.
      await tx.query(`UPDATE canvas_generation_run SET status = 'completed', failure = NULL, lease_expires_at = NULL, updated_at = clock_timestamp() WHERE ${runWhere} AND owner_token = $5`, [...scopeValues(scope, generationId), token]);
      return saved;
    }); } catch (error) {
      if (error instanceof GenerationDraftConflictRollback) return error.result;
      throw error;
    }
  }
}
