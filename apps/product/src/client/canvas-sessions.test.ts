import { describe, expect, it, vi } from "vitest";
import { createCanvasSessionsClient, withBoardScope } from "./canvas-sessions";

const first = { canvasId: "canvas-a", projectId: "project-1", title: "First", intent: "First prompt", createdAt: "2026-09-14T01:00:00Z", updatedAt: "2026-09-14T02:00:00Z", prototypeCount: 2 };
const second = { ...first, canvasId: "canvas-b", title: "Second", prototypeCount: 1 };

describe("durable Web canvas catalog", () => {
  it("retains bounded task counts without accepting malformed activity or additional server fields", async () => {
    const generationActivity = { running: 1, interrupted: 2, failed: 3 };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ canvases: [{ ...first, generationActivity: { ...generationActivity, request: "private" } }] }));
    expect(await createCanvasSessionsClient("project-1", fetcher).list()).toEqual([{ ...first, generationActivity }]);
    for (const activity of [null, {}, { ...generationActivity, running: -1 }, { ...generationActivity, interrupted: 0.5 }, { ...generationActivity, failed: "1" }]) {
      fetcher.mockResolvedValue(Response.json({ canvases: [{ ...first, generationActivity: activity }] }));
      await expect(createCanvasSessionsClient("project-1", fetcher).list()).rejects.toThrow();
    }
  });
  it("preserves multiple records and their server ordering", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ canvases: [second, first] }));
    expect(await createCanvasSessionsClient("project-1", fetcher).list()).toEqual([second, first]);
    expect(fetcher).toHaveBeenCalledWith("/api/projects/project-1/canvases", expect.objectContaining({ cache: "no-store" }));
  });

  it("creates a durable identity using the supplied retry key", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ canvas: first }));
    const input = { canvasId: first.canvasId, title: first.title, intent: first.intent };
    expect(await createCanvasSessionsClient("project-1", fetcher).create(input)).toEqual(first);
    expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toEqual(input);
  });

  it("rejects duplicate, foreign and malformed list records instead of showing another canvas", async () => {
    for (const canvases of [[first, first], [{ ...first, projectId: "project-other" }], [{ ...first, updatedAt: "invalid" }], [{ ...first, prototypeCount: -1 }]]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ canvases }));
      await expect(createCanvasSessionsClient("project-1", fetcher).list()).rejects.toThrow();
    }
  });

  it("surfaces server failures for the list retry UI", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ rejection: { message: "Database temporarily unavailable" } }, { status: 503 }));
    await expect(createCanvasSessionsClient("project-1", fetcher).list()).rejects.toThrow("Database temporarily unavailable");
  });

  it("deletes the selected canvas with its project scope and verifies the acknowledgement", async () => {
    const canvasId = "legacy:canvas/a";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ deleted: true, canvasId }));
    await expect(createCanvasSessionsClient("project-1", fetcher).delete(canvasId)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith("/api/projects/project-1/canvases/legacy%3Acanvas%2Fa", expect.objectContaining({ method: "DELETE", credentials: "same-origin", cache: "no-store" }));
    fetcher.mockResolvedValue(Response.json({ deleted: true, canvasId: "different" }));
    await expect(createCanvasSessionsClient("project-1", fetcher).delete(canvasId)).rejects.toThrow("Canvas deletion could not be confirmed");
    fetcher.mockResolvedValue(Response.json({ rejection: { message: "This canvas is still generating." } }, { status: 409 }));
    await expect(createCanvasSessionsClient("project-1", fetcher).delete(canvasId)).rejects.toThrow("This canvas is still generating.");
  });
});

it("scopes requests without dropping existing query parameters or changing legacy paths", () => {
  expect(withBoardScope("/api/projects/project-1/workspace")).toBe("/api/projects/project-1/workspace");
  const url = new URL(withBoardScope("/api/projects/project-1/presence?after=3&waitMs=20000", "board:a/b"), "http://test");
  expect(url.searchParams.get("boardId")).toBe("board:a/b");
  expect(url.searchParams.get("after")).toBe("3");
  expect(url.searchParams.get("waitMs")).toBe("20000");
});
