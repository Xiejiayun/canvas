import { describe, expect, it } from "vitest";

import { createWebPrototype } from "./model";
import { prototypePreviewHtml } from "./preview-html";

describe("prototype preview HTML", () => {
  it("fits fixed-size UI revisions inside the available read-only viewport", () => {
    const value = prototypePreviewHtml(createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 }));
    expect(value).toContain("overflow:hidden");
    expect(value.includes("Fixed artboard")).toBe(true);
    expect(value.includes("Fit artboard")).toBe(true);
    expect(value.includes("default-src &#39;none&#39;")).toBe(true);
    expect(value).not.toContain(">container<");
  });

  it("keeps artifact-controlled navigation ids inside the sandboxed script string", () => {
    const prototype = createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 });
    const node = prototype.pages[0]?.nodes.find((candidate) => candidate.kind === "component");
    expect(node).toBeDefined();
    const target = prototype.pages[1]!;
    const previousId = target.id;
    target.id = "</script><script>globalThis.compromised=true</script>";
    for (const page of prototype.pages) for (const candidate of page.nodes) if (candidate.targetPageId === previousId) candidate.targetPageId = target.id;
    node!.targetPageId = target.id;
    const value = prototypePreviewHtml(prototype);
    expect(value).not.toContain("</script><script>globalThis.compromised");
    expect(value.includes("\\u003c/script\\u003e\\u003cscript\\u003eglobalThis.compromised=true\\u003c/script\\u003e")).toBe(true);
  });

  it("renders image nodes as meaningful placeholders instead of empty boxes", () => {
    const prototype = createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 });
    const image = prototype.pages[0]?.nodes.find((candidate) => candidate.kind === "image");
    expect(image).toBeDefined();
    image!.alt = "Operations team reviewing the incident map";

    const value = prototypePreviewHtml(prototype);

    expect(value).toContain("Operations team reviewing the incident map");
    expect(value.includes("Image placeholder")).toBe(true);
    expect(value).not.toContain(">Image</span>");
  });
});


it("preserves authored text geometry in the shared preview without injecting text padding or borders", () => {
  const prototype = createWebPrototype("artifact-1", "Harbor", { x: 0, y: 0 });
  const heading = prototype.pages[0]!.nodes.find((node) => node.kind === "text")!;
  heading.fontSize = 48; heading.x = 144; heading.y = 96; heading.width = 600; heading.height = 70;
  const html = prototypePreviewHtml(prototype);
  for (const property of ['"x":144', '"y":96', '"width":600', '"height":70', '"fontSize":48']) expect(html).toContain(property);
  const textStyles = html.match(/\.deliverable-node\.text\{([^}]+)\}/u)?.[1];
  expect(textStyles).toContain("white-space:pre-wrap");
  expect(textStyles).not.toMatch(/padding|border/u);
  expect(html).toContain("Fixed artboard");
});
