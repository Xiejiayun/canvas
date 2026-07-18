import { describe, expect, it } from "vitest";

import { countSelectableObjects, createRendererSpikeSnapshot } from "./model";

describe("renderer spike fixture", () => {
  it("contains exactly 10 prototypes and 500 selectable objects", () => {
    const snapshot = createRendererSpikeSnapshot();

    expect(snapshot.prototypes).toHaveLength(10);
    expect(countSelectableObjects(snapshot.prototypes)).toBe(500);
    expect(snapshot.prototypes.map((prototype) => prototype.kind)).toEqual([
      "mobile", "mobile", "mobile", "mobile",
      "web", "web", "web",
      "diagram", "diagram", "diagram",
    ]);
  });
});
