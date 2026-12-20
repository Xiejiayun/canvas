import { describe, expect, it } from "vitest";

import { createBlankPrototype, createMobilePrototype, createWebPrototype } from "./model";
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

  it("escapes blank node style colors and omits dead showPage navigation scripts", () => {
    const blank = createBlankPrototype("blank-1", "Scratchpad", { x: 0, y: 0 }, { width: 800, height: 520 });
    blank.nodes = [
      {
        id: "xss-shape",
        kind: "shape",
        label: "Badge",
        text: "Badge",
        x: 24,
        y: 32,
        width: 180,
        height: 64,
        fill: '#fff" onmouseover="alert(1)',
        color: '#111" onclick="alert(2)',
        borderRadius: 12,
      },
      {
        id: "cta",
        kind: "component",
        controlType: "button",
        label: "Action",
        text: "Action",
        targetPageId: "missing-page",
        x: 24,
        y: 120,
        width: 160,
        height: 48,
        fill: "#1f3a2e",
        color: "#ffffff",
      },
    ];

    const value = prototypePreviewHtml(blank);

    expect(value).not.toContain('onmouseover="alert(1)"');
    expect(value).not.toContain('onclick="alert(2)"');
    expect(value).toContain("&quot; onmouseover=&quot;alert(1)");
    expect(value).toContain("&quot; onclick=&quot;alert(2)");
    expect(value).not.toContain("showPage(");
    expect(value).not.toContain("<button");
    expect(value).toContain("Badge");
    expect(value).toContain("Action");
  });

  it("only connects the screen picker for interactive mobile previews, not the downloaded HTML", () => {
    const prototype = createMobilePrototype("mobile", "Work items", { x: 0, y: 0 });
    const initialPageId = prototype.pages[1]!.id;
    const preview = prototypePreviewHtml(prototype, { embedded: true, initialPageId });
    expect(preview).toContain('"syncPreviewScreen":true');
    expect(preview).toContain(`"initialPageId":${JSON.stringify(initialPageId)}`);
    const download = prototypePreviewHtml(prototype);
    expect(download).not.toContain('"syncPreviewScreen":true');
    expect(download).toContain(`"initialPageId":${JSON.stringify(prototype.activePageId)}`);
  });

  it("passes activePageId as initialPageId when previewing multi-page UI prototypes", () => {
    const prototype = createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 });
    const secondPage = prototype.pages[1];
    expect(secondPage).toBeDefined();
    prototype.activePageId = secondPage!.id;

    const value = prototypePreviewHtml(prototype);

    expect(value).toContain(`"initialPageId":${JSON.stringify(secondPage!.id)}`);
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
