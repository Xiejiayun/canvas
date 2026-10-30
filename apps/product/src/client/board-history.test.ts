import { describe, expect, it, vi } from "vitest";
import { createBoardHistoryApi, type BoardHistoryEntry } from "./board-history";
import { createBlankPrototype } from "./model";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

const entry: BoardHistoryEntry = { originalTransactionId: "original", expectedTransactionId: "undo-previous", nextAction: "redo", lastActionSequence: 4, acceptedAt: "2026-10-30T00:00:00Z", operationTypes: ["addElement"], available: true };
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
describe("Canvas transaction history", () => {
  it("reads only the specified Board with cursor and rejects mismatched replies", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => ok({ boardId: "board", boardRevision: 5, entries: [entry], nextBeforeSequence: 3 }));
    expect(await createBoardHistoryApi("project", "board", fetcher).list(6)).toMatchObject({ entries: [entry], nextBeforeSequence: 3 });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/projects/project/board-history?boardId=board&beforeSequence=6");
    await expect(createBoardHistoryApi("project", "other", fetcher).list()).rejects.toThrow("another canvas");
  });
  it("binds redo to latest accepted transaction and retains one id through transport and refresh retry", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (fetcher.mock.calls.length === 1) throw new Error("Connection lost");
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ originalTransactionId: "original", expectedTransactionId: "undo-previous" });
      expect(Object.keys(body).sort()).toEqual(["expectedTransactionId", "mutationId", "originalTransactionId"]);
      return ok({ boardId: "board", originalTransactionId: "original", action: "redo", replayed: true, transaction: { transactionId: "new" } });
    });
    const api = createBoardHistoryApi("project", "board", fetcher);
    await expect(api.mutate(entry)).rejects.toThrow("Connection lost");
    const id = await api.mutate(entry);
    expect(await api.mutate(entry)).toBe(id);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(fetcher.mock.calls[1]?.[1]?.body);
    api.completeMutation(id);
    expect(await api.mutate(entry)).not.toBe(id);
  });
  it("does not submit unavailable history and rejects a different accepted change", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => ok({ boardId: "other", originalTransactionId: "original", action: "redo", replayed: false, transaction: { transactionId: "new" } }));
    const api = createBoardHistoryApi("project", "board", fetcher);
    await expect(api.mutate({ ...entry, available: false, unavailableReason: "Placement changed" })).rejects.toThrow("Placement changed");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(api.mutate(entry)).rejects.toThrow("another change");
  });
  it("ignores late history refresh after reloading the same Board into another session", () => {
    const prototype = { ...createBlankPrototype("A", "Card", { x: 0, y: 0 }), artifactId: "X", boardElementId: "A", artifactRevisionId: "r1" };
    const snapshot = { projectId: "project", boardId: "board", boardRevision: 1, projectName: "Canvas", intent: "", prototypes: [prototype], conversations: [] };
    const first = createInitialWorkspaceState(snapshot), reloaded = createInitialWorkspaceState(snapshot);
    const late = workspaceReducer(reloaded, { type: "workspaceReconciled", expectedSessionId: first.sessionId, clearHistory: true, snapshot: { ...snapshot, boardRevision: 2, prototypes: [] }, basePrototypes: first.prototypes });
    expect(late).toBe(reloaded);
    const accepted = workspaceReducer(first, { type: "workspaceReconciled", expectedSessionId: first.sessionId, clearHistory: true, snapshot: { ...snapshot, boardRevision: 2, prototypes: [] }, basePrototypes: first.prototypes });
    expect(accepted.prototypes).toEqual([]);
    expect(accepted.boardRevision).toBe(2);
  });
});
