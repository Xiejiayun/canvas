import type { WorkflowRunEvent, WorkflowRunSnapshot } from "@societas/workflow-graph/client";
import { WorkflowApiError, type WorkflowApi, type WorkflowBranchComparison } from "./workflow-api";
import { workflowRunStorageKey } from "./workspace-browser-cache";

export async function loadRememberedRun(
  api: Pick<WorkflowApi, "getRun" | "listRunEvents" | "listBranchRuns" | "compareRun">,
  projectId: string,
  graphId: string,
  storage: Pick<Storage, "getItem" | "removeItem"> | undefined = typeof window === "undefined" ? undefined : window.localStorage,
): Promise<{
  run: WorkflowRunSnapshot;
  events: WorkflowRunEvent[];
  family: WorkflowRunSnapshot[];
  comparison?: WorkflowBranchComparison;
} | undefined> {
  if (storage === undefined) return undefined;
  const key = workflowRunStorageKey(projectId, graphId);
  const runId = storage.getItem(key);
  if (runId === null) return undefined;
  let run: WorkflowRunSnapshot;
  try {
    run = await api.getRun(projectId, runId);
  } catch (error) {
    // A failed history read is not proof that the run disappeared. Only an
    // authoritative missing primary run can remove this exact remembered id.
    if (error instanceof WorkflowApiError && error.status === 404 && error.code === "workflow_run_not_found") {
      if (storage.getItem(key) === runId) storage.removeItem(key);
      return undefined;
    }
    throw error;
  }
  if (run.run.runId !== runId || run.run.projectId !== projectId || run.run.graphId !== graphId) {
    throw new Error("The saved run does not belong to the requested workflow.");
  }
  const baseRunId = run.run.branch?.baseRunId ?? run.run.runId;
  const [events, base, branches, comparison] = await Promise.all([
    api.listRunEvents(projectId, runId),
    baseRunId === run.run.runId ? Promise.resolve(run) : api.getRun(projectId, baseRunId),
    api.listBranchRuns(projectId, baseRunId),
    run.run.branch === undefined ? Promise.resolve(undefined) : api.compareRun(projectId, runId),
  ]);
  return { run, events, family: [base, ...branches], comparison };
}
