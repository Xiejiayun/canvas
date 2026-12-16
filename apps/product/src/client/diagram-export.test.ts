import { afterEach, describe, expect, it, vi } from "vitest";

import { diagramExportFilename, diagramPngDimensions, diagramToSvg, downloadDiagramPng, downloadDiagramSvg } from "./diagram-export";
import { createDiagramPrototype } from "./model";
import { diagramEdgeAnchors } from "@societas/prototype-artifacts";

describe("diagram SVG export", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("connects a containing group to the near side of its child so arrows remain visible", () => {
    const nodes = createDiagramPrototype("contained", "Containment", { x: 0, y: 0 }).nodes;
    const style = nodes[0]!;
    const boundary = { ...style, id: "group", shape: "boundary" as const, x: 100, y: 100, width: 800, height: 500 };
    const child = { ...style, id: "child", shape: "rounded" as const, x: 220, y: 300, width: 160, height: 80 };
    expect(diagramEdgeAnchors(boundary, child)).toEqual({ start: { x: 100, y: 340 }, end: { x: 220, y: 340 } });
    expect(diagramEdgeAnchors(child, boundary)).toEqual({ start: { x: 220, y: 340 }, end: { x: 100, y: 340 } });
  });
  it("emits valid escaped SVG content", () => {
    const prototype = createDiagramPrototype("diagram-1", "System <edge> & flow", { x: 0, y: 0 });
    const firstNode = prototype.nodes[0];
    const firstEdge = prototype.edges[0];
    if (firstNode === undefined || firstEdge === undefined) throw new Error("Expected diagram fixture");
    firstNode.label = 'API <Gateway> & "Auth"';
    firstEdge.label = "request & response";

    const svg = diagramToSvg(prototype);

    expect(svg).toMatch(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain("API &lt;Gateway&gt; &amp; &quot;Auth&quot;");
    expect(svg).toContain("request &amp; response");
    expect(svg).not.toContain('API <Gateway> & "Auth"');
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("preserves semantic shapes, multiline labels, and routed edges", () => {
    const useCase = createDiagramPrototype("use-case", "Checkout", { x: 0, y: 0 }, "use-case");
    const classDiagram = createDiagramPrototype("class", "Commerce", { x: 0, y: 0 }, "class");

    const useCaseSvg = diagramToSvg(useCase);
    const classSvg = diagramToSvg(classDiagram);

    expect(useCaseSvg).toContain('<g fill="none" stroke=');
    expect(useCaseSvg).toContain('stroke-dasharray="6 4"');
    expect(useCaseSvg).toContain('<ellipse');
    expect(useCaseSvg).toContain('<path d="M ');
    expect(classSvg).toContain('<line x1=');
    expect(classSvg).toContain('<tspan');
    expect(classSvg).toContain('placeOrder(): Order');
  });

  it("preserves CJK and Unicode titles cleanly and falls back to diagram when stripped", () => {
    expect(diagramExportFilename("系统架构图", "svg")).toBe("系统架构图.svg");
    expect(diagramExportFilename("  ---系统架构图 (v2)---  ", "png")).toBe("系统架构图-v2.png");
    expect(diagramExportFilename("///...---", "svg")).toBe("diagram.svg");
    expect(diagramExportFilename("   ", "png")).toBe("diagram.png");
    expect(diagramExportFilename("Order & Payment Flow", "svg")).toBe("Order-Payment-Flow.svg");
  });

  it("caps PNG canvas dimensions safely within 4096px while preserving aspect ratio", () => {
    expect(diagramPngDimensions(800, 500)).toEqual({ width: 1600, height: 1000, scale: 2 });
    const wide = diagramPngDimensions(3200, 800);
    expect(wide.width).toBe(4096);
    expect(wide.height).toBe(1024);
    const tall = diagramPngDimensions(1000, 5000);
    expect(tall.height).toBe(4096);
    expect(tall.width).toBe(819);
  });

  it("delays URL.revokeObjectURL on SVG and PNG downloads and caps PNG canvas allocation", async () => {
    vi.useFakeTimers();
    const prototype = createDiagramPrototype("diagram-wide", "系统架构图", { x: 0, y: 0 });
    prototype.title = "系统架构图";
    const revoked: string[] = [];
    const created: string[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const next = `blob:diagram-${created.length + 1}`;
      created.push(next);
      return next;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });

    const downloads: Array<{ href: string; download: string }> = [];
    let allocatedCanvas = { width: 0, height: 0 };
    const originalDocument = globalThis.document;
    const originalImage = globalThis.Image;
    try {
      globalThis.document = {
        createElement(tag: string) {
          if (tag === "a") {
            const anchor = {
              href: "",
              download: "",
              click() {
                downloads.push({ href: anchor.href, download: anchor.download });
              },
            };
            return anchor;
          }
          if (tag === "canvas") {
            const canvas = {
              width: 0,
              height: 0,
              getContext() {
                allocatedCanvas = { width: canvas.width, height: canvas.height };
                return {
                  drawImage: vi.fn(),
                };
              },
              toBlob(callback: (blob: Blob | null) => void) {
                callback(new Blob(["png"], { type: "image/png" }));
              },
            };
            return canvas;
          }
          throw new Error(`Unexpected element: ${tag}`);
        },
      } as unknown as Document;

      class FakeImage {
        naturalWidth = 3000;
        naturalHeight = 1500;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          this.onload?.();
        }
      }
      globalThis.Image = FakeImage as unknown as typeof Image;

      downloadDiagramSvg(prototype);
      expect(downloads[0]).toEqual({ href: "blob:diagram-1", download: "系统架构图.svg" });
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(500);
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(500);
      expect(revoked).toEqual(["blob:diagram-1"]);

      await downloadDiagramPng(prototype);
      expect(allocatedCanvas).toEqual({ width: 4096, height: 2048 });
      expect(downloads[1]).toEqual({ href: "blob:diagram-3", download: "系统架构图.png" });
      // Source SVG URL is revoked immediately in finally, while download URL waits 1000ms.
      expect(revoked).toEqual(["blob:diagram-1", "blob:diagram-2"]);
      vi.advanceTimersByTime(1000);
      expect(revoked).toEqual(["blob:diagram-1", "blob:diagram-2", "blob:diagram-3"]);
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      globalThis.document = originalDocument;
      globalThis.Image = originalImage;
    }
  });
});
