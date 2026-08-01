import { describe, expect, it } from "vitest";

import { createWebPrototype } from "./model";
import { prototypePreviewHtml } from "./preview-html";

describe("prototype preview HTML", () => {
  it("fits fixed-size UI revisions inside the available read-only viewport", () => {
    const value = prototypePreviewHtml(createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 }));
    expect(value).toContain("overflow:hidden");
    expect(value).toContain("function fitPage()");
    expect(value).toContain("Math.min((innerWidth-64)/page.offsetWidth,(innerHeight-64)/page.offsetHeight,1)");
    expect(value).toContain("default-src 'none'");
    expect(value).not.toContain(">container<");
  });

  it("keeps artifact-controlled navigation ids inside the sandboxed script string", () => {
    const prototype = createWebPrototype("artifact-1", "Incident dashboard", { x: 0, y: 0 });
    const node = prototype.pages[0]?.nodes.find((candidate) => candidate.kind === "component");
    expect(node).toBeDefined();
    node!.targetPageId = "</script><script>globalThis.compromised=true</script>";
    const value = prototypePreviewHtml(prototype);
    expect(value).not.toContain("</script><script>globalThis.compromised");
    expect(value).toContain("\\u003c/script&gt;\\u003cscript&gt;globalThis.compromised=true\\u003c/script&gt;");
  });
});
