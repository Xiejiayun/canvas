import { expect, it } from "vitest";
import { clearWorkspaceBrowserCache, workflowRunStorageKey } from "./workspace-browser-cache";

it("clears the departed project's workflow cache while preserving other projects and browser preferences", () => {
  const values = new Map([
    [workflowRunStorageKey("personal-a", "graph-1"), "private-run-a-1"],
    [workflowRunStorageKey("personal-a", "graph-2"), "private-run-a-2"],
    [workflowRunStorageKey("personal-b", "graph-1"), "private-run-b"],
    ["canvas.theme", "dark"],
  ]);
  clearWorkspaceBrowserCache("personal-a", {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
  });
  expect([...values]).toEqual([[workflowRunStorageKey("personal-b", "graph-1"), "private-run-b"], ["canvas.theme", "dark"]]);
  expect(workflowRunStorageKey("personal-a", "same-graph")).not.toBe(workflowRunStorageKey("personal-b", "same-graph"));
});
