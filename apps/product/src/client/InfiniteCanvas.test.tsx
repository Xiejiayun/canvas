import { describe, expect, it } from "vitest";

import { clampZoom, fitViewport } from "./canvas-viewport";
import { createBlankPrototype } from "./model";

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
});
