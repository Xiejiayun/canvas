import assert from "node:assert/strict";
import test from "node:test";
import { getHtmlContentTargets, renderHtmlContentEditorHtml, renderHtmlPrototypeHtml, updateHtmlContent, type HtmlPrototypeDocument } from "../src/index.js";

const SOURCE = '<!doctype html>\r\n<html><head><title>Ignored</title><style>h1 {color:red}</style></head><body>\r\n<main><h1 class="hero">Hello &amp; 海岸</h1><p>Hello <strong>world</strong>!</p><div>Other text</div><script>const text = "Keep & all bytes";</script><svg><text>Not HTML</text></svg><template><p>Hidden</p></template><textarea>Form value</textarea></main>\r\n</body></html>';
function document(): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "editable", name: "Editable", preset: "web", defaultViewport: { width: 900, height: 700 }, entrypoint: "index.html", createdAt: "2026-09-14", updatedAt: "2026-09-14", files: [{ path: "index.html", content: SOURCE }, { path: "second.html", content: '<!doctype html><html><body><h1 onclick="document.body.textContent=\'bad\'">Second page</h1><script>document.body.textContent="bad";</script></body></html>' }] };
}

test("content targets preserve distinct direct text runs and exclude non-HTML or executable content", () => {
  const targets = getHtmlContentTargets(SOURCE);
  assert.deepEqual(targets.map(item => [item.tagName, item.text]), [["h1", "Hello & 海岸"], ["p", "Hello "], ["strong", "world"], ["p", "!"], ["div", "Other text"]]);
  assert.equal(new Set(targets.map(item => item.id)).size, targets.length);
  assert.equal(getHtmlContentTargets('<html><body><main>\n<div>\n</div></main></body></html>').length, 0);
});

test("text changes patch only their original source range and escape Unicode plus HTML syntax", () => {
  const heading = getHtmlContentTargets(SOURCE)[0]!;
  const next = updateHtmlContent(SOURCE, heading.id, { text: '<Hello> & "海岸" 😀' });
  assert.equal(next, SOURCE.replace("Hello &amp; 海岸", '&lt;Hello&gt; &amp; "海岸" 😀'));
  assert.equal(getHtmlContentTargets(next)[0]!.text, '<Hello> & "海岸" 😀');
  assert.deepEqual(getHtmlContentTargets(next).map(item => item.id), getHtmlContentTargets(SOURCE).map(item => item.id));
  assert.equal(updateHtmlContent(SOURCE, heading.id, { text: heading.text }), SOURCE, "No-op preserves original entity spelling");
});

test("mixed inline markup survives edits and empty selected runs can be typed again", () => {
  const targets = getHtmlContentTargets(SOURCE), greeting = targets[1]!, strong = targets[2]!, tail = targets[3]!;
  const empty = updateHtmlContent(SOURCE, greeting.id, { text: "" });
  assert.ok(empty.includes("<p><strong>world</strong>!</p>"));
  assert.deepEqual(getHtmlContentTargets(empty, greeting.id).find(item => item.id === greeting.id)?.text, "");
  assert.ok(getHtmlContentTargets(empty).some(item => item.id === strong.id && item.text === "world"));
  assert.ok(getHtmlContentTargets(empty).some(item => item.id === tail.id && item.text === "!"));
  assert.equal(updateHtmlContent(empty, greeting.id, { text: "Welcome " }), SOURCE.replace("<p>Hello ", "<p>Welcome "));
});

test("arbitrary div content stays addressable after clearing without adding phantom wrapper targets", () => {
  const source = '<html><body><main><div id="title">A title</div><div><span>Stable sibling</span></div></main></body></html>';
  const targets = getHtmlContentTargets(source), title = targets[0]!;
  const empty = updateHtmlContent(source, title.id, { text: "" });
  assert.equal(getHtmlContentTargets(empty).length, 1);
  assert.equal(getHtmlContentTargets(empty, title.id).length, 2);
  assert.equal(getHtmlContentTargets(empty, title.id).find(item => item.id === title.id)?.text, "");
  assert.equal(updateHtmlContent(empty, title.id, { text: "Replacement" }), source.replace("A title", "Replacement"));
  assert.equal(getHtmlContentTargets(empty)[0]!.id, targets[1]!.id);
});

test("text slots with omitted optional end tags survive clearing without selecting the next paragraph or list item", () => {
  for (const source of ['<!doctype html><p>First<p>Second', '<ul><li>First<li>Second</ul>']) {
    const [first, second] = getHtmlContentTargets(source);
    assert.ok(first && second);
    const empty = updateHtmlContent(source, first.id, { text: "" });
    assert.equal(empty, source.replace("First", ""));
    const retained = getHtmlContentTargets(empty, first.id);
    assert.equal(retained.find(target => target.id === first.id)?.text, "");
    assert.equal(retained.find(target => target.id === second.id)?.text, "Second");
    const retyped = updateHtmlContent(empty, first.id, { text: "Replacement" });
    assert.equal(retyped, source.replace("First", "Replacement"));
    assert.deepEqual(getHtmlContentTargets(retyped).map(target => [target.id, target.text]), [[first.id, "Replacement"], [second.id, "Second"]]);
  }
});

test("foster-parented table text never exposes a source range that could remove the table markup", () => {
  const source = '<!doctype html><html><body><table>before<tr><td>Cell</td></tr>after</table></body></html>';
  const targets = getHtmlContentTargets(source);
  assert.deepEqual(targets.map(target => [target.tagName, target.text]), [["td", "Cell"]]);
  const updated = updateHtmlContent(source, targets[0]!.id, { text: "Updated cell" });
  assert.equal(updated, source.replace(">Cell<", ">Updated cell<"));
  assert.ok(updated.includes("<table>before<tr><td>Updated cell</td></tr>after</table>"));
  assert.throws(() => updateHtmlContent(source, "content-2-0", { text: "Must not replace the table" }), /no longer available/u);
});

test("style overrides retain unrelated declarations and handle duplicates and important values", () => {
  const source = `<html><body><p data-test='unchanged' style='color:red!important; --image: "a;b"; padding: 4px; color: blue; font-weight:300'>Keep <b>markup</b></p></body></html>`;
  const target = getHtmlContentTargets(source)[0]!;
  assert.equal(target.styles.color, "red");
  const next = updateHtmlContent(source, target.id, { styles: { color: "#123456", fontSize: "48px", fontWeight: "700", textAlign: "center" } });
  assert.ok(next.includes("data-test='unchanged'"));
  assert.ok(next.includes("--image: &quot;a;b&quot;; padding: 4px;"));
  assert.ok(next.includes("Keep <b>markup</b>"));
  const actual = getHtmlContentTargets(next)[0]!;
  assert.equal(actual.id, target.id);
  assert.deepEqual(actual.styles, { color: "#123456", fontSize: "48px", fontWeight: "700", textAlign: "center" });
  assert.equal((next.match(/color:/gu) ?? []).length, 1);
  assert.ok(next.includes("!important"));
  const removed = updateHtmlContent(next, target.id, { styles: { color: "", fontSize: "" } });
  assert.equal(getHtmlContentTargets(removed)[0]!.styles.color, undefined);
  assert.equal(getHtmlContentTargets(removed)[0]!.styles.fontSize, undefined);
  assert.ok(removed.includes("padding: 4px"));
});

test("new inline styles and text can be applied together without changing neighboring source", () => {
  const target = getHtmlContentTargets(SOURCE)[0]!;
  const next = updateHtmlContent(SOURCE, target.id, { text: "Edited", styles: { backgroundColor: "rgb(0, 100, 200)", fontSize: "32px" } });
  assert.deepEqual(getHtmlContentTargets(next)[0], { ...target, text: "Edited", styles: { backgroundColor: "rgb(0, 100, 200)", fontSize: "32px" } });
  assert.match(next, /<h1 class="hero" style="[^"]+">Edited<\/h1>/u);
  assert.equal(next.slice(next.indexOf("<p>")), SOURCE.slice(SOURCE.indexOf("<p>")));
});

test("content edits reject missing targets and CSS injection instead of corrupting source", () => {
  const target = getHtmlContentTargets(SOURCE)[0]!;
  assert.throws(() => updateHtmlContent(SOURCE, "missing", { text: "No" }), /no longer available/u);
  for (const styles of [{ color: "red;display:none" }, { color: "url(https://example.com)" }, { color: "not-a-color" }, { fontSize: "0px" }, { fontSize: "513px" }, { textAlign: "left;position:absolute" }, { fontWeight: "1000" }]) assert.throws(() => updateHtmlContent(SOURCE, target.id, { styles }), /Unsupported/u);
  assert.throws(() => updateHtmlContent(SOURCE, target.id, { text: "a".repeat(100_001) }), /100,000/u);
});

test("content edits accept modern CSS color tokens and functions while rejecting CSS/HTML injection", () => {
  const target = getHtmlContentTargets(SOURCE)[0]!;
  for (const color of [
    "var(--accent)",
    "var(--brand_primary-500, #172033)",
    "oklch(0.62 0.19 255)",
    "oklch(62% 0.19 255deg / 0.8)",
    "oklab(0.65 -0.04 0.12 / 85%)",
    "color-mix(in oklch, var(--accent) 70%, white)",
    "color-mix(in srgb, oklch(0.6 0.2 240) 40%, #112233 60%)",
  ]) {
    const next = updateHtmlContent(SOURCE, target.id, { styles: { color, backgroundColor: color } });
    const edited = getHtmlContentTargets(next)[0]!;
    assert.equal(edited.styles.color, color);
    assert.equal(edited.styles.backgroundColor, color);
  }
  for (const unsafe of [
    "var(--accent); display: none",
    "var(--accent) { color: red }",
    "var(--bad.token)",
    "var(--accent, url(https://evil.example/a.svg))",
    "color-mix(in srgb, <script>, white)",
    "oklch(0.5 0.1 200); position: fixed",
    "url(data:image/svg+xml,<svg/>)",
    "var(--a) /* comment */",
  ]) {
    assert.throws(() => updateHtmlContent(SOURCE, target.id, { styles: { color: unsafe } }), /Unsupported/u, unsafe);
  }
});

test("selection preview keeps canonical documents unchanged and does not instrument normal exports", () => {
  const app = document(), original = structuredClone(app);
  const preview = renderHtmlContentEditorHtml(app, "second.html", "test-channel");
  assert.ok(preview.includes("canvas-html-content-select"));
  assert.ok(preview.includes("test-channel"));
  assert.ok(!preview.includes("allow-same-origin"));
  assert.deepEqual(app, original);
  assert.ok(!renderHtmlPrototypeHtml(app).includes("canvas-html-content-select"));
  assert.throws(() => renderHtmlContentEditorHtml(app, "missing.html", "test-channel"), /existing HTML page/u);
});
