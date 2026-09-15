import assert from "node:assert/strict";
import test from "node:test";
import { collectHtmlScriptReferences, type GeneratedSourceFile } from "../src/index.js";

function references(files: GeneratedSourceFile[]) {
  return collectHtmlScriptReferences(files).filter(item => item.reference.includes("canvas-assets/")).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test("external script strings belong only to their consuming HTML page", () => {
  const files = [
    { path: "index.html", content: '<a href="pages/team.html">Team</a>' },
    { path: "pages/team.html", content: '<img id="person"><script src="scripts/app.js"></script>' },
    { path: "pages/scripts/app.js", content: 'document.querySelector("#person").src="canvas-assets/avatars/my-avatar.svg";' },
    { path: "pages/canvas-assets/avatars/my-avatar.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>' },
    { path: "unused.js", content: 'const image="canvas-assets/avatars/unused.svg";' },
  ];
  const before = structuredClone(files);
  assert.deepEqual(references(files), [{ reference: "canvas-assets/avatars/my-avatar.svg", basePath: "pages/team.html" }]);
  assert.deepEqual(files, before);
});

test("inline scripts and a shared transitive module retain each consuming page", () => {
  const files = [
    { path: "index.html", content: '<script>const avatar=`canvas-assets/avatars/inline.svg`;</script><script type="module" src="scripts/main.js"></script>' },
    { path: "pages/team.html", content: '<script type="module">import "../scripts/main.js";</script>' },
    { path: "scripts/main.js", content: 'export { avatar } from "./shared.js";' },
    { path: "scripts/shared.js", content: 'export const avatar="../canvas-assets/avatars/shared.svg";' },
  ];
  assert.deepEqual(references(files), [
    { reference: "../canvas-assets/avatars/shared.svg", basePath: "index.html" },
    { reference: "../canvas-assets/avatars/shared.svg", basePath: "pages/team.html" },
    { reference: "canvas-assets/avatars/inline.svg", basePath: "index.html" },
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
});

test("new URL with import.meta.url uses the declaring module exactly once", () => {
  const files = [
    { path: "pages/team.html", content: '<script type="module" src="../scripts/deep/main.js"></script>' },
    { path: "scripts/deep/main.js", content: 'const own=new URL(`../../canvas-assets/avatars/module.svg`,import.meta.url); const ordinary="../canvas-assets/avatars/document.svg";' },
  ];
  assert.deepEqual(references(files), [
    { reference: "../../canvas-assets/avatars/module.svg", basePath: "scripts/deep/main.js" },
    { reference: "../canvas-assets/avatars/document.svg", basePath: "pages/team.html" },
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
});

test("literal dynamic imports and cyclic imports terminate without losing references", () => {
  const files = [
    { path: "index.html", content: '<script type="module" src="scripts/a.js"></script>' },
    { path: "scripts/a.js", content: 'import "./b.js"; const avatar="canvas-assets/avatars/a.svg"; import(`./lazy.js`);' },
    { path: "scripts/b.js", content: 'export * from "./a.js"; const avatar="canvas-assets/avatars/b.svg";' },
    { path: "scripts/lazy.js", content: 'import "./b.js"; const avatar="canvas-assets/avatars/lazy.svg";' },
  ];
  assert.deepEqual(references(files).map(item => item.reference), ["canvas-assets/avatars/a.svg", "canvas-assets/avatars/b.svg", "canvas-assets/avatars/lazy.svg"]);
  assert.ok(references(files).every(item => item.basePath === "index.html"));
});

test("external scripts, external URLs, data blocks and nonliteral templates are ignored", () => {
  const files = [
    { path: "index.html", content: '<script src="https://example.com/remote.js"></script><script src="//example.com/remote.js"></script><script type="application/json">{"image":"canvas-assets/avatars/data.svg"}</script><script type="module" src="app.js"></script>' },
    { path: "app.js", content: 'import "https://example.com/remote.js"; import("//example.com/remote.js"); const remote="https://example.com/canvas-assets/avatars/remote.svg"; const dynamic=`canvas-assets/avatars/${name}.svg`; // "canvas-assets/avatars/comment.svg"\n' },
  ];
  assert.deepEqual(references(files), []);
});

test("statically named dynamic scripts inherit only the current document context", () => {
  const files = [
    { path: "index.html", content: '<a href="pages/team.html">Team</a>' },
    { path: "pages/team.html", content: '<script>const script=document.createElement("script");script.src="scripts/extra.js";document.head.append(script);</script>' },
    { path: "pages/scripts/extra.js", content: 'document.querySelector("img").src="../canvas-assets/avatars/dynamic.svg";' },
  ];
  assert.deepEqual(references(files), [{ reference: "../canvas-assets/avatars/dynamic.svg", basePath: "pages/team.html" }]);
});
