import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { clampZoom, fitViewport } from "./canvas-viewport";
import { BlankView, canvasMiniMapNodeColor } from "./InfiniteCanvas";
import { createBlankPrototype, createPlaceholder, generationProgressForPhase } from "./model";
import { canonicalNodeChanges, exceedsNodeDragThreshold, shouldFitFocusedPrototype } from "./react-flow-adapter";

describe("infinite canvas viewport", () => {
  it("clamps zoom to the supported range", () => {
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(1.25)).toBe(1.25);
    expect(clampZoom(8)).toBe(4);
  });

  it("fits prototypes inside the viewport with centered coordinates", () => {
    const prototype = createBlankPrototype("blank-1", "Blank", { x: 100, y: 200 }, { width: 800, height: 600 });
    const viewport = fitViewport([prototype], 1200, 900);

    expect(viewport.zoom).toBeGreaterThan(0.1);
    expect(viewport.zoom).toBeLessThanOrEqual(4);
    expect(viewport.x).toBeCloseTo(600 - (prototype.x + prototype.width / 2) * viewport.zoom);
    expect(viewport.y).toBeCloseTo(450 - (prototype.y + (prototype.height + 42) / 2) * viewport.zoom);
  });

  it("keeps React Flow selection derived from the canonical workspace", () => {
    const changes = canonicalNodeChanges([
      { id: "prototype-1", type: "select", selected: true },
      { id: "prototype-1", type: "position", position: { x: 40, y: 60 }, dragging: true },
    ]);

    expect(changes).toEqual([
      { id: "prototype-1", type: "position", position: { x: 40, y: 60 }, dragging: true },
    ]);
  });

  it("does not treat click jitter as an object drag", () => {
    expect(exceedsNodeDragThreshold({ x: 100, y: 100 }, { x: 102, y: 101 })).toBe(false);
    expect(exceedsNodeDragThreshold({ x: 100, y: 100 }, { x: 103, y: 100 })).toBe(true);
  });

  it("fits a focused prototype only once until focus identity changes", () => {
    expect(shouldFitFocusedPrototype(undefined, "prototype-1", true)).toBe(true);
    expect(shouldFitFocusedPrototype("prototype-1", "prototype-1", true)).toBe(false);
    expect(shouldFitFocusedPrototype("prototype-1", "prototype-2", true)).toBe(true);
    expect(shouldFitFocusedPrototype("prototype-1", "prototype-2", false)).toBe(false);
    expect(shouldFitFocusedPrototype("prototype-1", undefined, false)).toBe(false);
  });

  it("keeps the canvas placeholder lightweight while progress lives in Canvas Chat", () => {
    const prototype = {
      ...createPlaceholder("pending", { x: 0, y: 0 }, "Generating Diagram"),
      ...generationProgressForPhase("validating"),
    };
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);

    expect(markup).toContain("Canvas is working");
    expect(markup).toContain("Validating generated content");
    expect(markup).not.toContain("Overall progress");
  });

  it("renders Presence cursors in the minimap without treating them as prototypes", () => {
    expect(canvasMiniMapNodeColor({ type: "presence", data: { color: "#0284c7" } })).toBe("#0284c7");
  });
});
