import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useProjectPresence, type ProjectPresenceState } from "./use-project-presence";

describe("presence viewport updates", () => {
  it("does not POST an unchanged viewport and coalesces changed coordinates", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    let presence: ProjectPresenceState | undefined;
    const initial = { x: 10, y: 20, zoom: 0.8 };
    function Probe() {
      presence = useProjectPresence({ projectId: "project-1", boardId: "board-1", selection: { nodeIds: [] }, viewport: initial });
      return null;
    }
    try {
      // SSR captures the real setter without starting heartbeat or long-poll effects.
      renderToStaticMarkup(<Probe />);
      presence!.setViewport({ ...initial });
      await vi.advanceTimersByTimeAsync(120);
      expect(fetcher).not.toHaveBeenCalled();
      presence!.setViewport({ x: 30, y: 40, zoom: 0.8 });
      presence!.setViewport({ x: 35, y: 45, zoom: 0.8 });
      await vi.advanceTimersByTimeAsync(120);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).viewport).toEqual({ x: 35, y: 45, zoom: 0.8 });
      for (let cycle = 0; cycle < 10; cycle += 1) {
        presence!.setViewport({ x: 35, y: 45, zoom: 0.8 });
        await vi.advanceTimersByTimeAsync(120);
      }
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("debounces cursor POSTs without updating React state and pauses when hidden", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    let hidden = false;
    vi.stubGlobal("document", { get hidden() { return hidden; } });
    let presence: ProjectPresenceState | undefined;
    const initial = { x: 10, y: 20, zoom: 1 };
    function Probe() {
      presence = useProjectPresence({ projectId: "project-1", boardId: "board-1", selection: { nodeIds: [] }, viewport: initial });
      return null;
    }
    try {
      renderToStaticMarkup(<Probe />);
      presence!.setCursor({ x: 100, y: 200 });
      presence!.setCursor({ x: 120, y: 240 });
      await vi.advanceTimersByTimeAsync(120);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).cursor).toEqual({ x: 120, y: 240 });

      // When document is hidden, cursor/viewport updates do not POST.
      hidden = true;
      presence!.setCursor({ x: 140, y: 260 });
      presence!.setViewport({ x: 99, y: 88, zoom: 1.5 });
      await vi.advanceTimersByTimeAsync(200);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
