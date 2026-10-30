import { describe, expect, it } from "vitest";
import {
  assertPosterContent, hydratePosterContent, initialPosterScene,
  materializePosterContent,
} from "@societas/poster-core";
import { createTextEngine, graphemeBoundaries } from "@societas/poster-core/text-layout";

describe("built package exports", () => {
  it("loads both public entry points and persists an editable document through the compiled facade", async () => {
    expect(typeof createTextEngine).toBe("function");
    expect(graphemeBoundaries("海报👩‍💻")).toEqual([0, 1, 2, 7]);
    const scene = initialPosterScene(4);
    const content = await materializePosterContent(scene, {}, async () => {
      throw new Error("An empty scene must not write resources");
    });
    assertPosterContent(content);
    const loaded = await hydratePosterContent(content, async () => {
      throw new Error("An empty scene must not read resources");
    });
    expect(loaded.scene).toEqual(scene);
    expect(loaded.assets).toEqual({});
  });
});
