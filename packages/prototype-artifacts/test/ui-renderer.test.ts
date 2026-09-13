import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";

import { createUiReferencePrototype } from "../src/ui-reference-prototypes.js";
import { generateDemoPrototype } from "../src/generator.js";
import { renderUiPrototypeHtml, UI_PROTOTYPE_RUNTIME_SOURCE, UI_PROTOTYPE_SCRIPT } from "../src/ui-renderer.js";

const NOW = "2026-09-13T09:00:00.000Z";
const booking = () => createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "booking", now: NOW });

test("shared HTML safely embeds untrusted copy and metadata without executable interpolation", () => {
  const document = booking();
  document.name = '</script><script>alert("untrusted")</script>';
  const heading = Object.values(document.pages[document.pageOrder[0]!]!.nodes).find(node => node.type === "text")!;
  assert.equal(heading.type, "text");
  if (heading.type === "text") heading.text = '<img src=x onerror="alert(1)">';
  const html = renderUiPrototypeHtml(document, { title: "<untrusted>", sourceRevisionId: '"><img onerror=alert(2)>' });
  assert.match(html, /name="viewport"/u);
  assert.match(html, /viewport-fit=cover, interactive-widget=resizes-content/u);
  assert.match(html, /env\(safe-area-inset-bottom,0px\)/u);
  assert.match(html, /Content-Security-Policy/u);
  assert.match(html, /form-action &#39;none&#39;/u);
  assert.match(html, /<title>&lt;untrusted&gt;<\/title>/u);
  assert.doesNotMatch(html, /<script>alert|<img src=x|<img onerror/u);
  assert.equal((html.match(/<script>/gu) ?? []).length, 1);
  const source = html.match(/<script>([\s\S]*)<\/script>/u)![1]!;
  assert.doesNotThrow(() => new Script(source));
  assert.equal(UI_PROTOTYPE_SCRIPT, UI_PROTOTYPE_RUNTIME_SOURCE.replace("export function mountUiPrototype", "function mountUiPrototype"));
});

test("unresolved images are explicitly labeled as placeholders in HTML and print", () => {
  const document = booking();
  const page = document.pages[document.pageOrder[0]!]!;
  const root = page.nodes[page.rootNodeIds[0]!]!;
  assert.equal(root.type, "container");
  if (root.type !== "container") return;
  root.childIds.push("unresolved-image");
  page.nodes["unresolved-image"] = { id: "unresolved-image", type: "image", parentId: root.id, x: 24, y: 24, width: 200, height: 120, alt: "Studio <interior>", assetId: "unresolved-resource" };
  const printed = renderUiPrototypeHtml(document, { mode: "print", pageIds: [page.id] });
  assert.match(printed, /aria-label="Image placeholder: Studio &lt;interior&gt;"/u);
  assert.match(printed, /<strong>Image placeholder<\/strong><span>Studio &lt;interior&gt;<\/span>/u);
  assert.doesNotMatch(printed, /<img/iu);
  assert.match(renderUiPrototypeHtml(document), /"Image placeholder: " \+ node.alt/u);
});

test("print rendering is script-free, follows the responsive tree, and resolves semantic tokens", () => {
  const document = booking();
  const html = renderUiPrototypeHtml(document, { mode: "print", pageIds: ["booking:schedule"] });
  assert.doesNotMatch(html, /<script/iu);
  assert.match(html, /data-page-count="1"/u);
  assert.match(html, /background:#f7f6f2/u);
  assert.match(html, /<label for="print-booking:schedule-booking:schedule:date">Visit date \(required\)<\/label>/u);
  assert.match(html, /<select[^>]+id="print-booking:schedule-booking:schedule:slot"/u);
  assert.equal((html.match(/data-node-id="booking:schedule:date"/gu) ?? []).length, 1);
  assert.throws(() => renderUiPrototypeHtml(document, { mode: "print", pageIds: ["missing"] }), /selection/u);
  assert.throws(() => renderUiPrototypeHtml(document, { pageIds: ["booking:discover"] }), /print mode/u);
});

test("legacy fixed documents preserve absolute artboard geometry in print", () => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "legacy", intent: "Legacy UI", now: NOW });
  assert.equal(document.kind, "ui");
  if (document.kind !== "ui") return;
  const html = renderUiPrototypeHtml(document, { mode: "print" });
  const first = document.pages[document.pageOrder[0]!]!;
  assert.match(html, new RegExp(`width:${first.width}px;height:${first.height}px`));
  assert.match(html, /class="deliverable-fixed"/u);
  assert.match(renderUiPrototypeHtml(document), /Actual size/u);
});
