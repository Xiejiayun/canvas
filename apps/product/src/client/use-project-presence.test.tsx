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
});
