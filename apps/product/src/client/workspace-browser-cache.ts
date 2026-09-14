const WORKFLOW_RUN_PREFIX = "canvas.workflow.lastRun.";

export function workflowRunStorageKey(projectId: string, graphId: string): string {
  return `${WORKFLOW_RUN_PREFIX}${projectId}.${graphId}`;
}

export function clearWorkspaceBrowserCache(projectId: string, storage: Pick<Storage, "length" | "key" | "removeItem">): void {
  const prefix = `${WORKFLOW_RUN_PREFIX}${projectId}.`;
  for (let index = storage.length - 1; index >= 0; index -= 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) storage.removeItem(key);
  }
}
