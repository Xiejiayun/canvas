import type { Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";

import { canvasNodesInitialized, preserveNodeMeasurements } from "./react-flow-adapter";

const current: Node = { id: "prototype", type: "prototype", position: { x: 0, y: 0 }, width: 400, height: 800, measured: { width: 400, height: 800 }, selected: false, dragging: true, data: { label: "Old" } };

describe("React Flow measurement synchronization", () => {
  it("keeps measured dimensions while canonical position, data and selection change", () => {
    const mapped: Node = { id: current.id, type: current.type, position: { x: 9000, y: 100 }, width: 400, height: 800, selected: true, data: { label: "Updated" } };
    const result = preserveNodeMeasurements([current], [mapped]);
    expect(result).toEqual([{ ...mapped, measured: current.measured }]);
    expect(result[0]?.dragging).toBeUndefined();
    expect(mapped.measured).toBeUndefined();
    expect(current.position).toEqual({ x: 0, y: 0 });
  });

  it("remeasures resized, retyped and new nodes and retains supplied measurements", () => {
    const { measured: _measured, ...rest } = current;
    void _measured;
    const unmeasured: Node = rest;
    const mapped: Node[] = [{ ...unmeasured, width: 800 }, { ...unmeasured, type: "frame" }, { ...unmeasured, id: "new" }, { ...unmeasured, measured: { width: 390, height: 790 } }];
    expect(preserveNodeMeasurements([current], mapped)).toEqual(mapped);
    expect(preserveNodeMeasurements([current], [])).toEqual([]);
    expect(preserveNodeMeasurements([{ ...current, measured: { width: 0, height: 0 } }], [unmeasured])).toEqual([unmeasured]);
  });

  it("requires handle bounds as well as measurements before declaring initialization complete", () => {
    const measured = { measured: current.measured, internals: {} };
    expect(canvasNodesInitialized([measured])).toBe(false);
    expect(canvasNodesInitialized([{ ...measured, internals: { handleBounds: { source: [], target: [] } } }])).toBe(true);
    expect(canvasNodesInitialized([{ ...measured, measured: { width: 0, height: 800 }, internals: { handleBounds: {} } }])).toBe(false);
    expect(canvasNodesInitialized([{ ...measured, hidden: true }])).toBe(false);
    expect(canvasNodesInitialized([{ ...measured, hidden: true }, { ...measured, internals: { handleBounds: {} } }])).toBe(true);
    expect(canvasNodesInitialized([])).toBe(false);
  });
});
