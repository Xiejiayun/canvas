import { expect, it } from "vitest";
import { clearWorkspaceBrowserCache, workflowRunStorageKey, workspaceUrlAfterAccountChange } from "./workspace-browser-cache";

it("drops a previous account's active canvas before opening the new account while preserving explicit links", () => {
  const current = new URL("https://canvas.example/?canvasId=private-a&view=canvas&copilot=connected");
  for (const nextActorId of ["google:b", undefined]) {
    const next = workspaceUrlAfterAccountChange(current, "google:a", nextActorId);
    expect(next.searchParams.has("canvasId")).toBe(false);
    expect(next.searchParams.has("view")).toBe(false);
    expect(next.searchParams.get("copilot")).toBe("connected");
  }
  expect(workspaceUrlAfterAccountChange(current, "google:a", "google:a").href).toBe(current.href);
  expect(workspaceUrlAfterAccountChange(current, undefined, "google:b").href).toBe(current.href);
  const share = new URL("https://canvas.example/share/shared-link?canvasId=shared-board&view=canvas");
  expect(workspaceUrlAfterAccountChange(share, "google:a", "google:b").href).toBe(share.href);
  expect(current.searchParams.get("canvasId")).toBe("private-a");
});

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
