import { describe, expect, it } from "vitest";
import { createDeskDocument, createEmptySpaceDocument } from "@societas/scene-core";
import { builtinFontsForVersion, createPosterPage, elementBaseV4, initialPosterScene } from "@societas/poster-core";

import { createDiagramPrototype, createWebPrototype, type CanvasFrame } from "./model";
import { prototypeFromRevisionResponse } from "./product-adapter";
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

    expect(searchCanvas(index, "Launch evidence")[0]).toMatchObject({ kind: "frame", frameId: "frame-1", detail: "1 surface · collapsed" });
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

  it("matches exact ranking across large indexes with bookmarks, prefix, includes, body-only and diacritics", () => {
    const prototypes = Array.from({ length: 150 }, (_, index) => {
      const proto = createWebPrototype(`web-${index}`, index === 7 ? "Café Launch" : `Workspace ${index}`, { x: index * 100, y: 0 });
      proto.title = index === 7 ? "Café Launch" : `Workspace ${index}`;
      proto.bookmarked = index === 50;
      proto.pages[0]!.name = `Overview ${index}`;
      proto.pages[0]!.nodes[0]!.text = index === 42 ? "Revenue forecast KPI target" : `Item ${index} metric`;
      return proto;
    });
    const frames: CanvasFrame[] = [{
      id: "frame-bm", name: "Workspace 5", x: 0, y: 0, width: 600, height: 800,
      locked: false, collapsed: false, bookmarked: true, childElementIds: [],
    }];
    const index = buildCanvasSearchIndex(prototypes, frames);

    const exactBookmarked = searchCanvas(index, "workspace 5", 10);
    // Exact matches: frame:frame-bm (exact + bookmarked = -0.25), surface:web-5 (exact = 0)
    // Prefix matches: surface:web-50 (prefix + bookmarked = 0.75)
    expect(exactBookmarked.map((r) => r.id).slice(0, 3)).toEqual(["frame:frame-bm", "surface:web-5", "surface:web-50"]);

    const accentMatch = searchCanvas(index, "cafe launch", 5);
    expect(accentMatch[0]).toMatchObject({ id: "surface:web-7" });

    const bodyMatch = searchCanvas(index, "revenue forecast", 5);
    expect(bodyMatch[0]).toMatchObject({ kind: "object", prototypeId: "web-42" });

    expect(searchCanvas(index, "nonexistent-zzz-token", 5)).toEqual([]);
  });

  it("indexes HTML design pages and visible headings, Poster pages and text layers, and 3D Scene views, rooms, and nodes", () => {
    const now = "2026-11-05T00:00:00.000Z";
    const html = prototypeFromRevisionResponse({
      revisionId: "html-r1",
      revisionNumber: 1,
      status: "kept",
      document: {
        schemaVersion: 1,
        kind: "html",
        prototypeId: "html-app",
        name: "Roastery Site",
        preset: "web",
        purpose: "design",
        entrypoint: "index.html",
        defaultViewport: { width: 1280, height: 800 },
        createdAt: now,
        updatedAt: now,
        files: [
          { path: "index.html", content: "<!doctype html><html><head><title>Origin Roastery</title></head><body><h1>Seasonal Single Origin</h1><button>Order Beans</button></body></html>" },
          { path: "pricing.html", content: "<!doctype html><html><head><title>Subscription Plans</title></head><body><h2>Roaster Club Membership</h2><a href=\"#join\">Start Trial</a></body></html>" },
        ],
      },
    });
    html.id = "html-placement";

    const posterScene = initialPosterScene(4);
    posterScene.fonts = structuredClone(builtinFontsForVersion(4));
    posterScene.pageOrder = ["page-1", "page-2"];
    posterScene.pages["page-1"] = createPosterPage(4, { name: "Festival Cover", background: "#f5f1e8", size: { width: 1080, height: 1350 }, childIds: ["headline-group"] });
    posterScene.pages["page-2"] = createPosterPage(4, { name: "Schedule Back", background: "#ffffff", size: { width: 1080, height: 1350 }, childIds: ["hidden-note"] });
    posterScene.elements["headline-group"] = { ...elementBaseV4("Hero Group", 800, 300), blendMode: "normal", shadow: null, type: "group", childIds: ["headline-text"] };
    posterScene.elements["headline-text"] = {
      ...elementBaseV4("Main Title", 800, 140),
      type: "text",
      text: "Botanical Market Weekend",
      defaultStyle: { fontId: "noto-bold", fontSize: 64, letterSpacing: 0, fill: "#1d3b2a", italic: false, underline: false, strikethrough: false },
      runs: [],
      paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.15 },
      flow: { kind: "box" },
    };
    posterScene.elements["hidden-note"] = {
      ...elementBaseV4("Secret Draft", 400, 80),
      hidden: true,
      type: "text",
      text: "Hidden internal note",
      defaultStyle: { fontId: "noto-regular", fontSize: 24, letterSpacing: 0, fill: "#333333", italic: false, underline: false, strikethrough: false },
      runs: [],
      paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.3 },
      flow: { kind: "box" },
    };
    const poster = prototypeFromRevisionResponse({
      revisionId: "poster-r1",
      revisionNumber: 1,
      status: "kept",
      document: { schemaVersion: 1, kind: "poster", prototypeId: "poster-art", name: "Market Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: posterScene, resources: {} } },
    });
    poster.id = "poster-placement";

    const deskDoc = createDeskDocument();
    const spaceDoc = createEmptySpaceDocument();
    spaceDoc.scene.views["aerial"] = {
      ...spaceDoc.scene.views["default"]!,
      name: "Balcony Sunset Camera",
    };
    const templateNode = Object.values(deskDoc.scene.nodes).find((node) => node.kind === "primitive")!;
    const templateMaterialId = templateNode.materialId;
    spaceDoc.scene.materials[templateMaterialId] = structuredClone(deskDoc.scene.materials[templateMaterialId]!);
    spaceDoc.scene.nodes["sofa-node"] = {
      ...structuredClone(templateNode),
      name: "Modular Linen Sofa",
      parentId: null,
      visible: true,
    };
    const scene = prototypeFromRevisionResponse({
      revisionId: "scene-r1",
      revisionNumber: 1,
      status: "kept",
      document: { schemaVersion: 1, kind: "scene", prototypeId: "scene-art", name: "Living Room 3D", createdAt: now, updatedAt: now, content: spaceDoc },
    });
    scene.id = "scene-placement";

    const index = buildCanvasSearchIndex([html, poster, scene], []);

    expect(searchCanvas(index, "Subscription Plans")[0]).toMatchObject({ kind: "page", prototypeId: "html-placement", pageId: "pricing.html" });
    expect(searchCanvas(index, "Roaster Club Membership")[0]).toMatchObject({ kind: "object", prototypeId: "html-placement", pageId: "pricing.html" });
    expect(searchCanvas(index, "Festival Cover")[0]).toMatchObject({ kind: "page", prototypeId: "poster-placement" });
    expect(searchCanvas(index, "Botanical Market Weekend")[0]).toMatchObject({ kind: "object", prototypeId: "poster-placement" });
    expect(searchCanvas(index, "Hidden internal note")).toEqual([]);
    expect(searchCanvas(index, "Balcony Sunset Camera")[0]).toMatchObject({ kind: "page", prototypeId: "scene-placement" });
    expect(searchCanvas(index, "Modular Linen Sofa")[0]).toMatchObject({ kind: "object", prototypeId: "scene-placement" });
  });
});
