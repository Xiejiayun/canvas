import { describe, expect, it } from "vitest";

import { createDiagramPrototype, createWebPrototype, type CanvasFrame } from "./model";
import { buildCanvasSearchIndex, searchCanvas } from "./canvas-search";

describe("Canvas content search", () => {
  it("indexes Frame labels, artifact titles, pages, and exact semantic objects", () => {
    const web = createWebPrototype("web-1", "Launch dashboard", { x: 20, y: 30 });
    web.frameId = "frame-1";
    web.pages[0]!.name = "Executive overview";
    web.pages[0]!.nodes[1]!.text = "Quarterly activation trend";
    const diagram = createDiagramPrototype("diagram-1", "Service map", { x: 800, y: 30 });
    diagram.nodes[0]!.label = "Billing gateway";
    const frames: CanvasFrame[] = [{
      id: "frame-1", name: "Launch evidence", x: 0, y: 0, width: 700, height: 900,
      locked: false, collapsed: true, bookmarked: true, childElementIds: ["web-1"],
    }];
    const index = buildCanvasSearchIndex([web, diagram], frames);

    expect(searchCanvas(index, "Launch evidence")[0]).toMatchObject({ kind: "frame", frameId: "frame-1" });
    expect(searchCanvas(index, "Executive overview")[0]).toMatchObject({ kind: "page", prototypeId: "web-1", pageId: web.pages[0]!.id });
    expect(searchCanvas(index, "activation trend")[0]).toMatchObject({ kind: "object", prototypeId: "web-1", objectId: web.pages[0]!.nodes[1]!.id });
    expect(searchCanvas(index, "Billing gateway")[0]).toMatchObject({ kind: "object", prototypeId: "diagram-1", objectId: diagram.nodes[0]!.id });
  });

  it("keeps collapsed Frame content searchable and ranks exact bookmarked labels first", () => {
    const first = createWebPrototype("web-1", "Launch", { x: 0, y: 0 });
    first.frameId = "frame-1";
    const second = createWebPrototype("web-2", "Launch notes", { x: 800, y: 0 });
    const frames: CanvasFrame[] = [{
      id: "frame-1", name: "Launch", x: 0, y: 0, width: 600, height: 800,
      locked: false, collapsed: true, bookmarked: true, childElementIds: ["web-1"],
    }];

    const matches = searchCanvas(buildCanvasSearchIndex([first, second], frames), "Launch");
    expect(matches[0]).toMatchObject({ kind: "frame", bookmarked: true });
    expect(matches.some((match) => match.prototypeId === "web-1")).toBe(true);
  });
});
