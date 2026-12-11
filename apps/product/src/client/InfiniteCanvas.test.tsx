import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";

import { clampZoom, fitViewport } from "./canvas-viewport";
import { BlankView, canvasMiniMapNodeColor, shouldShowPresenceTray, uiNodeViewPropsEqual } from "./InfiniteCanvas";
import { createBlankPrototype, createMobilePrototype, createPlaceholder, generationStatusForPhase } from "./model";
import { canonicalNodeChanges, consumeCanvasNavigationTarget, consumeCompletedPrototypeFit, createLatestFrameScheduler, createTransformDragPreview, exceedsNodeDragThreshold, preserveNodeMeasurements, projectNodePreview, shouldDispatchNodeSelection, shouldFitFocusedPrototype } from "./react-flow-adapter";
import { initialOperatorState, operatorReducer } from "./operator-state";

describe("infinite canvas viewport", () => {
  it("consumes navigation once across presence-driven node remaps and permits a new explicit request", () => {
    const lastRequest = { current: undefined as number | undefined };
    const request = { nodeId: "qa", requestId: 1 };
    let fitCalls = 0;
    for (let update = 0; update < 10; update += 1) {
      const mappedNodes: Node[] = [{ id: "qa", position: { x: 0, y: 0 }, data: {} }, { id: "presence:other", position: { x: update, y: 0 }, data: {} }];
      if (consumeCanvasNavigationTarget(lastRequest, request, mappedNodes)) fitCalls += 1;
    }
    expect(fitCalls).toBe(1);
    expect(consumeCanvasNavigationTarget(lastRequest, { ...request, requestId: 2 }, [{ id: "qa", position: { x: 0, y: 0 }, data: {} }])?.id).toBe("qa");
    expect(consumeCanvasNavigationTarget(lastRequest, request, [{ id: "qa", position: { x: 0, y: 0 }, data: {} }])).toBeUndefined();
  });

  it("leaves navigation pending until its target arrives, then consumes it once", () => {
    const lastRequest = { current: undefined as number | undefined };
    const request = { nodeId: "delayed", requestId: 7 };
    expect(consumeCanvasNavigationTarget(lastRequest, request, [])).toBeUndefined();
    expect(lastRequest.current).toBeUndefined();
    const nodes: Node[] = [{ id: "delayed", position: { x: 0, y: 0 }, data: {} }];
    expect(consumeCanvasNavigationTarget(lastRequest, request, nodes)?.id).toBe("delayed");
    expect(consumeCanvasNavigationTarget(lastRequest, request, [...nodes])).toBeUndefined();
  });

  it("focuses completed generation once without refitting later revisions or size changes", () => {
    const lastPrototype = { current: undefined as string | undefined };
    const prototype = createBlankPrototype("qa", "QA", { x: 0, y: 0 });
    expect(consumeCompletedPrototypeFit(lastPrototype, { ...prototype, status: "generating" }, true)).toBe(false);
    expect(consumeCompletedPrototypeFit(lastPrototype, prototype, true)).toBe(false);
    expect(consumeCompletedPrototypeFit(lastPrototype, prototype, false)).toBe(true);
    const revised = { ...prototype, version: 2, width: 1200, height: 800 };
    expect(consumeCompletedPrototypeFit(lastPrototype, revised, false)).toBe(false);
    expect(consumeCompletedPrototypeFit(lastPrototype, { ...prototype, id: "newly-generated" }, false)).toBe(true);
    expect(consumeCompletedPrototypeFit(lastPrototype, { ...prototype, status: "generating" }, true)).toBe(false);
    expect(consumeCompletedPrototypeFit(lastPrototype, prototype, false)).toBe(true);
  });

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

  it("skips only an idempotent single-node selection dispatch", () => {
    expect(shouldDispatchNodeSelection(["node-1"], "node-1", false)).toBe(false);
    expect(shouldDispatchNodeSelection(["node-1", "node-2"], "node-1", false)).toBe(true);
    expect(shouldDispatchNodeSelection(["node-2"], "node-1", false)).toBe(true);
    expect(shouldDispatchNodeSelection(["node-1"], "node-1", true)).toBe(true);
  });

  it("coalesces object drag previews to the latest value in one animation frame", () => {
    const applied: number[] = [];
    let nextFrameId = 0;
    const callbacks = new Map<number, () => void>();
    const scheduler = createLatestFrameScheduler<number>(
      (value) => applied.push(value),
      (callback) => {
        const frameId = ++nextFrameId;
        callbacks.set(frameId, callback);
        return frameId;
      },
      (frameId) => callbacks.delete(frameId),
    );

    scheduler.schedule(1);
    scheduler.schedule(2);
    scheduler.schedule(3);

    expect(callbacks.size).toBe(1);
    expect(applied).toEqual([]);
    callbacks.get(1)?.();
    expect(applied).toEqual([3]);
  });

  it("cancels a pending object drag preview without a late update", () => {
    const applied: number[] = [];
    let queued: (() => void) | undefined;
    const scheduler = createLatestFrameScheduler<number>(
      (value) => applied.push(value),
      (callback) => { queued = callback; return 1; },
      () => undefined,
    );

    scheduler.schedule(1);
    const staleCallback = queued;
    scheduler.cancel();
    staleCallback?.();

    expect(applied).toEqual([]);
    scheduler.schedule(2);
    queued?.();
    expect(applied).toEqual([2]);
  });

  it("previews HTML object drag with a reversible compositor transform", () => {
    const style = { transform: "scale(1)", willChange: "opacity" };
    const preview = createTransformDragPreview(style, { x: 10, y: 20 });

    expect(style.willChange).toBe("transform");
    preview.move({ x: 34, y: 52 });
    expect(style.transform).toBe("translate3d(24px, 32px, 0)");
    preview.restore();
    expect(style).toEqual({ transform: "scale(1)", willChange: "opacity" });
  });

  it("projects a preview onto only the affected prototype node", () => {
    const nodes: Node[] = [
      { id: "prototype-1", type: "prototype", position: { x: 0, y: 0 }, data: { nodePreview: {} } },
      { id: "prototype-2", type: "prototype", position: { x: 100, y: 0 }, data: { nodePreview: {} } },
    ];
    const positions = { "node-1": { x: 24, y: 36 } };

    const projected = projectNodePreview(nodes, { prototypeId: "prototype-1", positions });

    expect(projected).not.toBe(nodes);
    expect(projected[0]).not.toBe(nodes[0]);
    expect(projected[0]?.data).not.toBe(nodes[0]?.data);
    expect(projected[0]?.data["nodePreview"]).toBe(positions);
    expect(projected[1]).toBe(nodes[1]);
    expect(projected[1]?.data).toBe(nodes[1]?.data);
    expect(projectNodePreview(nodes, undefined)).toBe(nodes);
    expect(projectNodePreview(nodes, { prototypeId: "missing", positions })).toBe(nodes);
  });

  it("keeps untouched UI node render props equal across drag previews", () => {
    const prototype = createMobilePrototype("mobile-1", "Test", { x: 0, y: 0 });
    const node = prototype.pages[0]!.nodes[0]!;
    const onPointerDown = () => undefined;
    const dispatch = () => undefined;
    const beforePreview: Record<string, { x: number; y: number }> = { dragged: { x: 10, y: 20 } };
    const afterPreview: Record<string, { x: number; y: number }> = { dragged: { x: 20, y: 30 } };
    const untouchedBefore = {
      node,
      prototypeId: prototype.id,
      pageId: prototype.pages[0]!.id,
      selected: false,
      preview: beforePreview["untouched"],
      readOnly: false,
      onPointerDown,
      dispatch,
    };
    const untouchedAfter = {
      ...untouchedBefore,
      preview: afterPreview["untouched"],
    };

    expect(uiNodeViewPropsEqual(untouchedBefore, untouchedAfter)).toBe(true);
    expect(uiNodeViewPropsEqual(untouchedBefore, { ...untouchedAfter, preview: { x: 1, y: 2 } })).toBe(false);
    expect(uiNodeViewPropsEqual(untouchedBefore, { ...untouchedAfter, onPointerDown: () => undefined })).toBe(false);
    expect(uiNodeViewPropsEqual(untouchedBefore, { ...untouchedAfter, node: { ...node } })).toBe(false);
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
      ...generationStatusForPhase("validating"),
    };
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);

    expect(markup).toContain("Creating");
    expect(markup).toContain("Checking the result");
    expect(markup).not.toContain("Overall progress");
  });

  it("shows request analysis while waiting for a real task plan", () => {
    const prototype = createPlaceholder("pending", { x: 0, y: 0 }, "Architecture diagram");
    delete prototype.generationLabel;
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);

    expect(markup).toContain('role="status"');
    expect(markup).toContain("Analyzing your request");
    expect(markup).toContain('class="canvas-generation-spinner"');
    expect(markup).not.toContain("Preparing the canvas");
    expect(markup).not.toContain("<ol");
    expect(markup).not.toMatch(/\d+ (?:of \d+ )?steps?/);
  });

  it("keeps the full current task text visible and stops the spinner on failure", () => {
    const task = "分析订单支付和库存服务之间的依赖关系，并绘制包含失败处理与重试路径的架构图";
    const prototype = createPlaceholder("pending", { x: 0, y: 0 }, "Architecture diagram");
    prototype.generationLabel = task;
    prototype.generationSteps = [{ id: "dependencies", label: task, status: "active" }];
    const working = renderToStaticMarkup(<BlankView prototype={prototype} />);
    expect(working.split(task)).toHaveLength(2);
    expect(working).toContain("Creating");

    const failed = renderToStaticMarkup(<BlankView prototype={{ ...prototype, status: "failed", generationLabel: "模型连接中断，请重新连接账户后重试。" }} />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Generation stopped");
    expect(failed).toContain("模型连接中断，请重新连接账户后重试。");
    expect(failed).not.toContain("canvas-generation-spinner");
    expect(failed).not.toContain(task);
  });

  it("renders Presence cursors in the minimap without treating them as prototypes", () => {
    expect(canvasMiniMapNodeColor({ type: "presence", data: { color: "#0284c7" } })).toBe("#0284c7");
  });

  it("keeps idle collaboration chrome off the canvas until it carries useful state", () => {
    expect(shouldShowPresenceTray("disabled", 0, 0)).toBe(false);
    expect(shouldShowPresenceTray("connecting", 0, 0)).toBe(false);
    expect(shouldShowPresenceTray("live", 0, 0)).toBe(false);
    expect(shouldShowPresenceTray("retrying", 0, 0)).toBe(true);
    expect(shouldShowPresenceTray("live", 1, 0)).toBe(true);
    expect(shouldShowPresenceTray("disabled", 0, 1)).toBe(true);
  });

  it("preserves existing node references when mapped nodes have identical properties", () => {
    const sharedData = { label: "card" };
    const existing: Node[] = [
      { id: "n1", type: "prototype", position: { x: 10, y: 20 }, width: 320, height: 240, selected: false, draggable: true, data: sharedData, measured: { width: 320, height: 240 } },
      { id: "n2", type: "prototype", position: { x: 400, y: 20 }, width: 320, height: 240, selected: false, draggable: true, data: { label: "other" }, measured: { width: 320, height: 240 } },
    ];
    const unchangedMapped: Node[] = [
      { id: "n1", type: "prototype", position: { x: 10, y: 20 }, width: 320, height: 240, selected: false, draggable: true, data: sharedData },
      { id: "n2", type: "prototype", position: { x: 400, y: 20 }, width: 320, height: 240, selected: false, draggable: true, data: existing[1]!.data },
    ];
    expect(preserveNodeMeasurements(existing, unchangedMapped)).toBe(existing);

    const movedMapped: Node[] = [
      unchangedMapped[0]!,
      { ...unchangedMapped[1]!, position: { x: 420, y: 20 } },
    ];
    const merged = preserveNodeMeasurements(existing, movedMapped);
    expect(merged).not.toBe(existing);
    expect(merged[0]).toBe(existing[0]);
    expect(merged[1]).not.toBe(existing[1]);
    expect(merged[1]?.measured).toEqual({ width: 320, height: 240 });
  });

  it("bails out of no-op operator poll reducers without cloning state", () => {
    const base = operatorReducer(initialOperatorState, {
      type: "eventsLoaded",
      events: [],
      nextAfterSequence: 5,
      append: false,
    });
    const emptyAppend = operatorReducer(base, {
      type: "eventsLoaded",
      events: [],
      nextAfterSequence: null,
      append: true,
    });
    expect(emptyAppend).toBe(base);

    const emptyRuns = operatorReducer(base, {
      type: "orchestrationRunsLoaded",
      runs: [],
    });
    expect(emptyRuns).toBe(base);
  });
});
