import { expect, it } from "vitest";
import { initialWorkflowRunSnapshot, type WorkflowGraphDocument, type WorkflowRun } from "@societas/workflow-graph";
import { WorkflowApiError, type WorkflowApi } from "./workflow-api";
import { workflowRunStorageKey } from "./workspace-browser-cache";
import { loadRememberedRun } from "./workflow-run-recovery";

const now = "2026-11-04T00:00:00.000Z";
function fixture() {
  const graph: WorkflowGraphDocument = { projectId: "project", boardId: "board", graphId: "graph", version: 1,
    blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Release" } }], edges: [],
    createdBy: "owner", updatedBy: "owner", createdAt: now, updatedAt: now };
  const run: WorkflowRun = { projectId: "project", graphId: "graph", runId: "run", graphVersion: 1,
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 }, createdBy: "owner", createdAt: now };
  const snapshot = initialWorkflowRunSnapshot(run, graph);
  const key = workflowRunStorageKey("project", "graph"), values = new Map([[key, "run"]]);
  const storage = { getItem: (name: string) => values.get(name) ?? null, removeItem: (name: string) => { values.delete(name); } };
  const api: Pick<WorkflowApi, "getRun" | "listRunEvents" | "listBranchRuns" | "compareRun"> = {
    async getRun() { return snapshot; }, async listRunEvents() { return []; }, async listBranchRuns() { return []; },
    async compareRun() { throw new Error("Not a branch"); },
  };
  return { snapshot, key, values, storage, api };
}

for (const operation of ["getRun", "listRunEvents", "listBranchRuns"] as const) {
  it(`retains the saved run after a transient ${operation} failure and restores it on retry`, async () => {
    const { api, storage, values, key, snapshot } = fixture();
    const failure = new WorkflowApiError("temporarily_unavailable", "Try again", 503);
    const failing = { ...api, [operation]: async () => { throw failure; } };
    await expect(loadRememberedRun(failing, "project", "graph", storage)).rejects.toBe(failure);
    expect(values.get(key)).toBe("run");
    expect((await loadRememberedRun(api, "project", "graph", storage))?.run).toEqual(snapshot);
  });
}

it("keeps the run when supplementary history is missing", async () => {
  const { api, storage, values, key } = fixture();
  api.listRunEvents = async () => { throw new WorkflowApiError("workflow_run_not_found", "History unavailable", 404); };
  await expect(loadRememberedRun(api, "project", "graph", storage)).rejects.toThrow("History unavailable");
  expect(values.get(key)).toBe("run");
});

it("forgets only a definitively missing primary run", async () => {
  const { api, storage, values, key } = fixture();
  api.getRun = async () => { throw new WorkflowApiError("workflow_run_not_found", "Run was not found", 404); };
  expect(await loadRememberedRun(api, "project", "graph", storage)).toBeUndefined();
  expect(values.has(key)).toBe(false);
});

it("a late missing-run response cannot erase a newly remembered run", async () => {
  const { api, storage, values, key } = fixture();
  api.getRun = async () => { values.set(key, "new-run"); throw new WorkflowApiError("workflow_run_not_found", "Run was not found", 404); };
  await loadRememberedRun(api, "project", "graph", storage);
  expect(values.get(key)).toBe("new-run");
});

it("does not show a snapshot belonging to a different graph", async () => {
  const { api, storage, values, key, snapshot } = fixture();
  api.getRun = async () => ({ ...snapshot, run: { ...snapshot.run, graphId: "other-graph" } });
  await expect(loadRememberedRun(api, "project", "graph", storage)).rejects.toThrow(/requested workflow/);
  expect(values.get(key)).toBe("run");
});
