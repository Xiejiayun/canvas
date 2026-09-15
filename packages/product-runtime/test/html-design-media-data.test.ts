import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HTML_DESIGN_MEDIA_ASSETS, HTML_DESIGN_MEDIA_LICENSES } from "../src/html-design-media-data.js";

const generatorUrl = new URL("../../../scripts/generate_html_design_media.mjs", import.meta.url);
const mediaRoot = new URL("../assets/html-design/media/", import.meta.url);

test("the media catalog regenerates from pinned packages, original source bytes and complete licenses", () => {
  const output = execFileSync(process.execPath, [fileURLToPath(generatorUrl), "--check"], { encoding: "utf8" });
  assert.match(output, /Verified 32 deterministic DiceBear avatars and 6 unchanged Open Peeps illustrations with complete licenses/u);
});

test("all 38 canonical assets carry verified hashes and match their source provenance", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", mediaRoot), "utf8"));
  assert.equal(Object.keys(HTML_DESIGN_MEDIA_ASSETS).length, 38);
  assert.deepEqual(Object.keys(HTML_DESIGN_MEDIA_ASSETS), Object.keys(manifest.assets));
  for (const [path, asset] of Object.entries(HTML_DESIGN_MEDIA_ASSETS)) {
    assert.match(path, /^canvas-assets\/(?:avatars\/[a-z-]+-0[1-8]|illustrations\/open-peeps\/[a-z-]+)\.svg$/u);
    assert.equal(createHash("sha256").update(asset.svg).digest("hex"), asset.sha256, path);
    assert.equal(asset.sha256, manifest.assets[path].sha256, path);
    assert.equal(Buffer.byteLength(asset.svg), manifest.assets[path].bytes, path);
    assert.ok(asset.title && asset.description && asset.keywords.length >= 3, path);
    if (asset.family === "open-peeps") {
      assert.equal(asset.svg, await readFile(new URL(manifest.assets[path].sourceFile, mediaRoot), "utf8"), `${path}: original illustration bytes`);
    }
  }
  for (const style of ["notionists", "open-peeps", "initials", "identicon"]) {
    const paths = Object.keys(HTML_DESIGN_MEDIA_ASSETS).filter((path) => path.startsWith(`canvas-assets/avatars/${style}-`));
    assert.equal(paths.length, 8, style);
    assert.equal(new Set(paths.map((path) => HTML_DESIGN_MEDIA_ASSETS[path]?.sha256)).size, 8, `${style}: eight distinct specimens`);
  }
});

test("export notices contain the full CC0 legal code and all five upstream DiceBear LICENSE files", async () => {
  const normalize = (value: string) => value.replace(/\r\n/gu, "\n").trim();
  const cc0 = normalize(await readFile(new URL("licenses/cc0-1.0.txt", mediaRoot), "utf8"));
  assert.ok(cc0.length > 6000, "CC0 must contain the legal code, not only the license URL");
  for (const family of ["dicebear", "open-peeps"] as const) {
    assert.equal(HTML_DESIGN_MEDIA_LICENSES[family].path, `canvas-assets/licenses/${family}.txt`);
    assert.ok(HTML_DESIGN_MEDIA_LICENSES[family].content.includes(cc0), family);
  }
  for (const name of ["core", "notionists", "open-peeps", "initials", "identicon"]) {
    const upstream = normalize(await readFile(new URL(`licenses/dicebear-${name}.txt`, mediaRoot), "utf8"));
    assert.ok(HTML_DESIGN_MEDIA_LICENSES.dicebear.content.includes(upstream), name);
  }
  assert.match(HTML_DESIGN_MEDIA_LICENSES["open-peeps"].content, /Open Peeps by Pablo Stanley/u);
});

test("Initials metadata names the letters actually rendered and their matching intended name", () => {
  const specimens = [
    ["MC", "Maya Chen"], ["LP", "Leo Park"], ["SL", "Sofia Lin"], ["AM", "Alex Morgan"],
    ["NK", "Noah Kim"], ["AR", "Ava Reed"], ["TS", "Theo Santos"], ["IW", "Iris Wu"],
  ] as const;
  for (const [index, [letters, name]] of specimens.entries()) {
    const path = `canvas-assets/avatars/initials-${String(index + 1).padStart(2, "0")}.svg`;
    const asset = HTML_DESIGN_MEDIA_ASSETS[path];
    assert.ok(asset, path);
    assert.equal(asset.svg.match(/<text\b[^>]*>([^<]+)<\/text>/u)?.[1], letters, `${path}: visible letters`);
    for (const metadata of [asset.title, asset.description]) {
      assert.ok(metadata.includes(letters) && metadata.includes(name), `${path}: metadata must identify its fixed letters and intended name`);
    }
    assert.ok(asset.keywords.includes(letters) && asset.keywords.includes(name), `${path}: searchable fixed identity`);
    assert.match(asset.description, /Choose a matching name\/initials or another avatar style\./u);
  }
});

test("the build-time SVG validator rejects active content, external resources and disguised references", async () => {
  const { validateStaticSvg } = await import(generatorUrl.href);
  for (const asset of Object.values(HTML_DESIGN_MEDIA_ASSETS)) validateStaticSvg(asset.svg, asset.title);
  const svg = (body: string, attributes = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"${attributes}>${body}</svg>`;
  for (const [name, malicious] of [
    ["script", svg("<script>alert(1)</script>")],
    ["foreignObject", svg("<foreignObject><div>HTML</div></foreignObject>")],
    ["event handler", svg("<path d=\"M0 0\" onload=\"alert(1)\"/>")],
    ["remote image", svg("<image href=\"https://example.com/image.svg\"/>")],
    ["remote paint", svg("<path d=\"M0 0\" fill=\"url(https://example.com/paint.svg)\"/>")],
    ["encoded paint", svg("<path d=\"M0 0\" fill=\"u&#114;l(https://example.com/paint.svg)\"/>")],
    ["CSS import", svg("<style>@import url(https://example.com/style.css)</style>")],
    ["CSS external URL", svg("<path d=\"M0 0\" style=\"fill:url(https://example.com/paint.svg)\"/>")],
    ["XML stylesheet", `<?xml-stylesheet href="https://example.com/style.xsl"?>${svg("")}`],
    ["external XML entity", `<!DOCTYPE svg [<!ENTITY remote SYSTEM "https://example.com/entity">]>${svg("&remote;")}`],
    ["unbalanced markup", svg("<g><path d=\"M0 0\"/></mask>")],
    ["duplicate attributes", svg("<path d=\"M0 0\" d=\"M1 1\"/>")],
  ]) {
    assert.throws(() => validateStaticSvg(malicious, name), Error, name);
  }
  assert.doesNotThrow(() => validateStaticSvg(svg('<defs><mask id="local"><rect width="10" height="10" fill="#fff"/></mask></defs><path d="M0 0" mask="url(#local)"/>')));
});
