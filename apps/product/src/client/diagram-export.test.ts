import { describe, expect, it } from "vitest";

import { diagramToSvg } from "./diagram-export";
import { createDiagramPrototype } from "./model";

describe("diagram SVG export", () => {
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
});
