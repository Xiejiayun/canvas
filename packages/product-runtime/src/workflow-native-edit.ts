import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { DurableTaskAttempt } from "@societas/agent-lifecycle";
import { ARTIFACT_CLIENT_CAPABILITIES, parseNativeArtifactEditScope } from "@societas/editable-artifact-contracts";
import { assertActiveWorkflowRunLease, PlacementMutationError, type PostgresPersistenceAdapter, type PostgresEditableArtifactStore, type SqlExecutor } from "@societas/persistence-postgres";
import { WorkflowBlockExecutionError, type WorkflowBlockExecutionInput, type WorkflowPortOutput } from "@societas/workflow-graph";

interface Response { statusCode: number; body: unknown }
interface NativeWorkflowPorts {
  tenantId: string; projectId: string; actorId: string;
  boards: PostgresPersistenceAdapter;
  artifacts: PostgresEditableArtifactStore;
  lifecycle(raw: unknown): Promise<Response>;
  candidate(raw: unknown): Promise<Response>;
}
function value<T>(response: Response): T {
  if (response.statusCode < 200 || response.statusCode >= 300) {
    const body = response.body as { rejection?: { code?: string; message?: string } };
    throw new WorkflowBlockExecutionError(body?.rejection?.code ?? "native_edit_rejected", body?.rejection?.message ?? "The native editing request was rejected or became stale.", false);
  }
  return response.body as T;
}
function invalid(message: string): never { throw new WorkflowBlockExecutionError("native_edit_target_invalid", message, false); }

/** Use the Workflow store's lease→run lock order before any Canvas or Board locks. */
export async function authorizeNativeWorkflowApply(tx: SqlExecutor, input: Pick<WorkflowBlockExecutionInput, "runId" | "executionFence" | "signal">, projectId: string, actorId: string): Promise<void> {
  input.signal.throwIfAborted();
  if (input.executionFence === undefined) throw new PlacementMutationError(409, "workflow_lease_required", "Native Workflow writes require a claimed execution lease.");
  await assertActiveWorkflowRunLease(tx, { projectId, runId: input.runId, ...input.executionFence });
  const run = (await tx.query("SELECT status,cancel_requested_at,created_by FROM workflow_run WHERE project_id=$1 AND run_id=$2 FOR UPDATE", [projectId, input.runId])).rows[0];
  if (run?.["status"] !== "running" || run["cancel_requested_at"] !== null || run["created_by"] !== actorId) throw new PlacementMutationError(409, "workflow_not_running", "The Workflow was cancelled or its execution authority changed.");
}

/** Durable task/apply idempotency is keyed by the frozen run, block and fan-out item, not a worker attempt. */
export async function executeNativeWorkflowEdit(input: WorkflowBlockExecutionInput, ports: NativeWorkflowPorts): Promise<WorkflowPortOutput[]> {
  if (input.block.kind !== "native-edit") invalid("A native edit block is required.");
  const config = input.block.config;
  if (![config.boardId, config.placementId, config.artifactId, config.revisionId, config.intent.trim()].every(Boolean)) invalid("Choose a saved native placement and enter an editing instruction.");
  const editScope = parseNativeArtifactEditScope({ scope: config.scope, pageId: config.pageId, objectIds: config.objectIds });
  const references = input.inputs.find(port => port.portId === "artifact")?.values ?? [];
  if (references.length > 1 || references.some(ref => {
    const pin = ref.value as { artifactId?: string; revisionId?: string };
    return ref.kind !== "artifact-revision" || pin?.artifactId !== config.artifactId || pin?.revisionId !== config.revisionId;
  })) invalid("The connected artifact must match the block's fixed artifact and revision.");
  const context = (input.inputs.find(port => port.portId === "context")?.values ?? []).map(ref => typeof ref.value === "string" ? ref.value : JSON.stringify(ref.value)).join("\n\n");
  if (context.length > 12_000) invalid("Native editing context exceeds 12000 characters.");
  const goal = [config.intent, context].filter(Boolean).join("\n\n");
  const key = `workflow-native:${createHash("sha256").update(JSON.stringify([input.runId, input.block.blockId, input.fanoutItemId ?? ""])).digest("hex")}`;
  const scope = { tenantId: ports.tenantId, actorId: ports.actorId, boardId: config.boardId, operation: "agent-task:create" };
  const readExisting = async () => (await ports.boards.getIdempotencyRecord(scope, key))?.result as DurableTaskAttempt | undefined;
  const path = `/api/boards/${encodeURIComponent(config.boardId)}`;
  let taskAttempt = await readExisting();
  input.signal.throwIfAborted();
  if (taskAttempt === undefined) {
    const snapshot = await ports.boards.getLatestBoardSnapshot(config.boardId), artifact = await ports.artifacts.getArtifact(config.artifactId);
    const target = snapshot?.document.elements[config.placementId];
    if (snapshot === undefined || snapshot.document.projectId !== ports.projectId || target === undefined || (target.type !== "poster" && target.type !== "model3d")
      || target.artifactId !== config.artifactId || target.artifactRevisionId !== config.revisionId || artifact?.projectId !== ports.projectId || artifact.deletedAt !== undefined || artifact.currentRevisionId !== config.revisionId) invalid("The saved placement or artifact head changed. Select the current revision, or fork a historical revision.");
    const created = await ports.lifecycle({ method: "POST", path: `${path}/agent-tasks`, body: {
      capability: "native-edit", structuredIntent: { goal, scope: editScope.scope, workflowExecutionId: key },
      selectionProjection: { selectedElementIds: [config.placementId], selectedArtifactRevisionId: config.revisionId,
        selectedSemanticObjectIds: editScope.objectIds, ...(editScope.pageId === "" ? {} : { selectedPageId: editScope.pageId }),
        pinnedContextRevisionId: snapshot.document.contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
      contextRevisionId: snapshot.document.contextRevisionId, baseBoardRevision: snapshot.boardSequence, visibility: "private", idempotencyKey: key,
    } });
    // A concurrent recovery may have won creation after our first read.
    taskAttempt = created.statusCode === 200 ? value<{ taskAttempt: DurableTaskAttempt }>(created).taskAttempt : await readExisting();
    if (taskAttempt === undefined) value(created);
  }
  if (taskAttempt === undefined) invalid("The persisted native editing task is unavailable.");
  const task = taskAttempt.task.task, selected = task.selectionProjection;
  if (task.projectId !== ports.projectId || task.boardId !== config.boardId || (task.requestedByActorId ?? task.actorId) !== ports.actorId
    || task.capability !== "native-edit" || task.structuredIntent["goal"] !== goal || task.structuredIntent["scope"] !== editScope.scope || task.structuredIntent["workflowExecutionId"] !== key
    || selected.selectedElementIds.length !== 1 || selected.selectedElementIds[0] !== config.placementId || selected.selectedArtifactRevisionId !== config.revisionId
    || (selected.selectedPageId ?? "") !== editScope.pageId || JSON.stringify(selected.selectedSemanticObjectIds ?? []) !== JSON.stringify(editScope.objectIds)) invalid("The persisted task does not match the frozen Workflow edit.");
  const taskPath = `${path}/agent-tasks/${encodeURIComponent(task.id)}`;
  try {
    for (;;) {
      input.signal.throwIfAborted();
      taskAttempt = value<{ taskAttempt: DurableTaskAttempt }>(await ports.lifecycle({ method: "GET", path: taskPath })).taskAttempt;
      const state = taskAttempt.task.task.status;
      if (state === "ready") break;
      if (!["created", "planning", "queued", "running"].includes(state)) throw new WorkflowBlockExecutionError("native_edit_task_failed", `Native editing task ended ${state}; inspect its task details before starting another run.`, false);
      await delay(100, undefined, { signal: input.signal });
    }
    const sets = value<{ candidateSets: CandidateSet[] }>(await ports.lifecycle({ method: "GET", path: `${taskPath}/candidate-sets` })).candidateSets;
    if (sets.length !== 1) invalid("Native editing requires exactly one persisted candidate set.");
    const set = sets[0]!, candidatePath = `${path}/candidate-sets/${encodeURIComponent(set.id)}`;
    const preview = value<{ candidateSet: CandidateSet; revisions: CandidateRevision[] }>(await ports.candidate({ method: "GET", path: `${candidatePath}/preview` }));
    const revisions = preview.revisions.flatMap(revision => revision.proposedArtifactRevisions);
    if (revisions.length !== 1 || revisions[0]!.artifactId !== config.artifactId || revisions[0]!.baseArtifactRevisionId !== config.revisionId || revisions[0]!.recipeKind !== "native_document") invalid("The native candidate does not match the fixed Workflow target.");
    input.signal.throwIfAborted();
    value(await ports.candidate({ method: "POST", path: `${candidatePath}/apply`, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES,
      body: { idempotencyKey: `${key}:apply`, expectedBaseBoardSequence: task.baseBoardRevision } }));
    return [{ portId: "artifact", context: { kind: "artifact-revision", value: { artifactId: config.artifactId, revisionId: revisions[0]!.proposedRevisionId, boardId: config.boardId, placementId: config.placementId, taskId: task.id, candidateSetId: set.id } } }];
  } catch (error) {
    if (input.signal.aborted) {
      const current = value<{ taskAttempt: DurableTaskAttempt }>(await ports.lifecycle({ method: "GET", path: taskPath })).taskAttempt;
      if (["created", "planning", "queued", "running"].includes(current.task.task.status)) value(await ports.lifecycle({ method: "POST", path: `${taskPath}/cancel`, body: { expectedVersion: current.task.version } }));
    }
    if (!input.signal.aborted && !(error instanceof WorkflowBlockExecutionError)) throw new WorkflowBlockExecutionError("native_edit_transport_failed", "Native edit transport failed; retry resumes the persisted task and apply result.", true);
    throw error;
  }
}
