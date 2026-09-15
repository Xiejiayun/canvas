import { describe, expect, it } from "vitest";
import { prototypeFocusBounds } from "./canvas-viewport";
import { deviceFrameInsets, deviceFrameSize } from "./device-frame-geometry";
import { createMobilePrototype, prototypeSize, type UiPrototype } from "./model";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

function htmlPrototype(deviceFrame?: string): UiPrototype {
  const prototype = createMobilePrototype("mobile", "Booking", { x: 100, y: 200 });
  const viewport = { width: 390, height: 844 };
  return {
    ...prototype,
    deviceFrame,
    defaultViewport: viewport,
    html: { entrypoint: "index.html", files: [{ path: "index.html", content: "<h1>Booking</h1>" }] },
    pages: [{ ...prototype.pages[0]!, ...viewport, id: "index.html", nodes: [] }],
    activePageId: "index.html",
  };
}

describe("device frame geometry", () => {
  it("adds bezels without changing the logical screen dimensions", () => {
    const viewport = { width: 390, height: 844 };
    expect(deviceFrameInsets("iphone-17")).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
    expect(deviceFrameSize(viewport, "iphone-17")).toEqual({ width: 414, height: 868 });
    expect(deviceFrameSize(viewport, "iphone-13")).toEqual({ width: 414, height: 868 });
    expect(viewport).toEqual({ width: 390, height: 844 });
  });

  it("allows room for the home button and leaves missing frames unchanged", () => {
    const viewport = { width: 375, height: 667 };
    expect(deviceFrameInsets("iphone-se-3")).toEqual({ top: 64, right: 12, bottom: 64, left: 12 });
    expect(deviceFrameSize(viewport, "iphone-se-3")).toEqual({ width: 399, height: 795 });
    for (const id of [undefined, "none", "unknown"]) {
      expect(deviceFrameInsets(id)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
      expect(deviceFrameSize(viewport, id)).toEqual(viewport);
    }
  });

  it("includes the HTML device shell in canvas sizing and focus bounds", () => {
    const prototype = htmlPrototype("iphone-17");
    expect(prototypeSize(prototype)).toEqual({ width: 414, height: 868 });
    expect(prototypeFocusBounds(prototype, { x: 100, y: 200 })).toEqual({ x: 100, y: 242, width: 414, height: 868 });
    const unframed = htmlPrototype();
    expect(prototypeSize(unframed)).toEqual({ width: 390, height: 844 });
    expect(prototypeFocusBounds(unframed, { x: 100, y: 200 })).toEqual({ x: 100, y: 242, width: 390, height: 844 });
  });

  it("focuses the complete active phone and accounts for earlier device shells", () => {
    const prototype = createMobilePrototype("mobile", "Booking", { x: 100, y: 200 });
    prototype.deviceFrame = "iphone-se-3";
    prototype.pages = prototype.pages.slice(0, 2);
    prototype.pages[0] = { ...prototype.pages[0]!, width: 375, height: 667 };
    prototype.pages[1] = { ...prototype.pages[1]!, width: 390, height: 844 };
    prototype.activePageId = prototype.pages[1]!.id;
    expect(prototypeSize(prototype)).toEqual({ width: 877, height: 1004 });
    expect(prototypeFocusBounds(prototype, { x: 100, y: 200 })).toEqual({ x: 547, y: 258, width: 414, height: 972 });
  });

  it("keeps bezel dimensions out of canonical pages when editing HTML source", () => {
    const prototype = htmlPrototype("iphone-se-3");
    const initial = createInitialWorkspaceState({ projectId: "project", projectName: "Booking", intent: "Booking", prototypes: [prototype], conversations: [] });
    const edited = workspaceReducer(initial, {
      type: "updateHtmlSource", prototypeId: prototype.id,
      html: { ...prototype.html!, files: [{ path: "index.html", content: "<h1>Updated booking</h1>" }] },
    });
    const result = edited.prototypes[0] as UiPrototype;
    expect(result.defaultViewport).toEqual({ width: 390, height: 844 });
    expect(result.pages[0]).toMatchObject({ width: 390, height: 844 });
    expect(prototypeSize(result)).toEqual({ width: 414, height: 972 });
  });
});
