import { describe, expect, it } from "vitest";

import { fitViewport, prototypeFocusBounds } from "./canvas-viewport";
import { createMobilePrototype, createWebPrototype, prototypeSize } from "./model";

describe("canvas viewport fitting", () => {
  it("centers an empty canvas inside the safe viewport", () => {
    expect(fitViewport([], 1200, 800, { left: 300, top: 20, right: 40, bottom: 100 })).toEqual({
      x: 730,
      y: 360,
      zoom: 1,
    });
  });

  it("fits prototype bounds inside overlay-safe insets", () => {
    const prototype = createMobilePrototype("mobile-1", "Mobile", { x: 0, y: 0 });
    const viewport = fitViewport([prototype], 1200, 800, { left: 300, top: 20, right: 40, bottom: 100 });

    expect(viewport.zoom).toBeGreaterThan(0.1);
    expect(viewport.x).toBeGreaterThan(300);
    expect(viewport.y).toBeGreaterThan(20);
  });

  it("focuses one readable UI page instead of the complete horizontal strip", () => {
    const prototype = createWebPrototype("web-1", "Auction marketplace", { x: 100, y: 200 });
    const firstPage = prototype.pages[0]!;

    expect(prototypeFocusBounds(prototype, { x: prototype.x, y: prototype.y })).toEqual({
      x: 114,
      y: 256,
      width: firstPage.width,
      height: firstPage.height,
    });
    expect(firstPage.width).toBeLessThan(prototypeSize(prototype).width);
  });
});
