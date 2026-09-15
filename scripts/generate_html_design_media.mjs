import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { createAvatar } from "@dicebear/core";
import * as notionists from "@dicebear/notionists";
import * as openPeeps from "@dicebear/open-peeps";
import * as initials from "@dicebear/initials";
import * as identicon from "@dicebear/identicon";

const mediaRoot = new URL("../packages/product-runtime/assets/html-design/media/", import.meta.url);
const outputPath = new URL("../packages/product-runtime/src/html-design-media-data.ts", import.meta.url);
const packageRoot = new URL("../node_modules/@dicebear/", import.meta.url);
const styles = { notionists, "open-peeps": openPeeps, initials, identicon };
const cc0Url = "https://creativecommons.org/publicdomain/zero/1.0/";
const namespaces = {
  xmlns: "http://www.w3.org/2000/svg",
  "xmlns:xlink": "http://www.w3.org/1999/xlink",
  "xmlns:rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
  "xmlns:dc": "http://purl.org/dc/elements/1.1/",
  "xmlns:dcterms": "http://purl.org/dc/terms/",
};
const allowedTags = new Set(["svg", "title", "desc", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "defs", "mask", "clipPath", "metadata", "rdf:RDF", "rdf:Description", "dc:title", "dc:creator", "dc:source", "dcterms:license", "dc:rights"]);
const allowedAttributes = new Set(["viewBox", "version", "width", "height", "id", "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "stroke-dasharray", "clip-rule", "clip-path", "mask", "maskUnits", "maskContentUnits", "transform", "opacity", "shape-rendering", "font-family", "font-size", "font-weight", "text-anchor", "dy"]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const normalizeLines = (value) => value.replace(/\r\n/gu, "\n");

// This is a deliberately small static SVG grammar, not a general SVG sanitizer.
// New upstream markup must be reviewed instead of silently widening the catalog.
export function validateStaticSvg(svg, name = "SVG") {
  assert.equal(typeof svg, "string", `${name}: expected SVG text`);
  assert.ok(!/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/iu.test(svg), `${name}: XML declarations and entities are not allowed`);
  const source = svg.replace(/^\uFEFF/u, "").replace(/^\s*<\?xml\s+version="1\.0"(?:\s+encoding="UTF-8")?\s*\?>/u, "");
  const stack = [];
  let rootCount = 0;
  let offset = 0;
  const tokens = /<!--[\s\S]*?-->|<\/?[A-Za-z][^<>]*>|[^<]+/gu;
  for (const token of source.matchAll(tokens)) {
    assert.equal(token.index, offset, `${name}: malformed XML`);
    offset += token[0].length;
    if (token[0].startsWith("<!--")) continue;
    if (!token[0].startsWith("<")) {
      assert.ok(stack.length > 0 || !token[0].trim(), `${name}: text outside SVG`);
      continue;
    }
    const closing = token[0].match(/^<\/([\w:.-]+)\s*>$/u);
    if (closing) {
      assert.equal(stack.pop(), closing[1], `${name}: unbalanced XML`);
      continue;
    }
    const opening = token[0].match(/^<([\w:.-]+)([\s\S]*?)(\/?)>$/u);
    assert.ok(opening, `${name}: unsupported XML instruction`);
    const [, tag, attributes, selfClosing] = opening;
    assert.ok(allowedTags.has(tag), `${name}: unsupported SVG element ${tag}`);
    if (stack.length === 0) {
      assert.equal(tag, "svg", `${name}: expected SVG root`);
      assert.equal(++rootCount, 1, `${name}: multiple roots`);
    }
    const seen = new Set();
    let attributeOffset = 0;
    const attributePattern = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/gu;
    for (const attribute of attributes.matchAll(attributePattern)) {
      assert.equal(attribute.index, attributeOffset, `${name}: malformed attributes`);
      attributeOffset += attribute[0].length;
      const key = attribute[1];
      const value = attribute[2] ?? attribute[3];
      assert.ok(!seen.has(key), `${name}: duplicate ${key}`);
      seen.add(key);
      assert.ok(!/[&\\]/u.test(value), `${name}: encoded attributes are not allowed`);
      if (Object.hasOwn(namespaces, key)) {
        assert.equal(value, namespaces[key], `${name}: unexpected namespace`);
      } else if (key === "xsi:type") {
        assert.equal(value, "dcterms:URI", `${name}: unexpected metadata type`);
      } else if (key === "style") {
        assert.match(value, /^(?:mask-type\s*:\s*(?:luminance|alpha)|mix-blend-mode\s*:\s*difference)\s*;?$/u, `${name}: unsupported inline SVG style`);
      } else {
        assert.ok(allowedAttributes.has(key), `${name}: unsupported SVG attribute ${key}`);
        if (["fill", "stroke", "mask", "clip-path"].includes(key)) {
          assert.match(value, /^(?:none|currentColor|black|white|#[a-fA-F0-9]{3,8}|url\(#[A-Za-z_][\w.-]*\))$/u, `${name}: external or invalid paint reference`);
        } else {
          assert.ok(!/url\s*\(|(?:https?|data|javascript|file):/iu.test(value), `${name}: external SVG reference`);
        }
      }
    }
    assert.equal(attributes.slice(attributeOffset).trim(), "", `${name}: unparsed attributes`);
    if (stack.length === 0) {
      assert.ok(seen.has("xmlns") && seen.has("viewBox"), `${name}: missing SVG namespace or viewBox`);
    }
    if (!selfClosing) stack.push(tag);
  }
  assert.equal(offset, source.length, `${name}: malformed XML tail`);
  assert.equal(stack.length, 0, `${name}: unclosed XML element`);
  assert.equal(rootCount, 1, `${name}: missing SVG root`);
}

export async function generateHtmlDesignMedia(check = false) {
  const sourceText = await readFile(new URL("sources.json", mediaRoot), "utf8");
  const source = JSON.parse(sourceText);
  assert.deepEqual(Object.keys(source.styles), Object.keys(styles), "Only the four reviewed CC0 styles are allowed");
  assert.equal(source.coreVersion, "9.4.3");
  assert.equal(source.styleVersion, "9.4.2");
  assert.equal(source.license, "CC0-1.0");
  assert.equal(source.licenseUrl, cc0Url);
  assert.equal(source.seeds.length, 8);
  assert.equal(new Set(source.seeds).size, 8);
  const cc0 = normalizeLines(await readFile(new URL("licenses/cc0-1.0.txt", mediaRoot), "utf8")).trim();
  assert.ok(cc0.startsWith("Creative Commons Legal Code\n\nCC0 1.0 Universal"));
  const packageLicenses = [];
  const packages = {};
  for (const name of ["core", ...Object.keys(styles)]) {
    const version = name === "core" ? source.coreVersion : source.styleVersion;
    const metadata = JSON.parse(await readFile(new URL(`${name}/package.json`, packageRoot), "utf8"));
    assert.equal(metadata.name, `@dicebear/${name}`);
    assert.equal(metadata.version, version, `Review the upstream package before changing ${name}`);
    const license = normalizeLines(await readFile(new URL(`${name}/LICENSE`, packageRoot), "utf8")).trim();
    const snapshotPath = `licenses/dicebear-${name}.txt`;
    assert.equal(normalizeLines(await readFile(new URL(snapshotPath, mediaRoot), "utf8")).trim(), license, `${name}: upstream license snapshot changed`);
    if (name !== "core") {
      assert.equal(styles[name].meta.license.name, "CC0 1.0", `${name}: unapproved design license`);
      assert.equal(styles[name].meta.license.url, cc0Url);
      // Initials publishes the code's MIT notice and declares CC0 in its style
      // metadata; the illustrated styles additionally state CC0 in LICENSE.
      if (name !== "initials") assert.match(license, /# Design[\s\S]*License: CC0 1\.0/u);
    }
    packageLicenses.push(`@dicebear/${name}@${version}\n\n${license}`);
    packages[`@dicebear/${name}`] = { version, tarball: `https://registry.npmjs.org/@dicebear/${name}/-/${name}-${version}.tgz`, codeLicense: "MIT", designLicense: name === "core" ? null : "CC0-1.0", licenseSnapshot: snapshotPath, licenseSha256: sha256(license) };
  }
  const originalManifestText = await readFile(new URL("open-peeps/source-manifest.json", mediaRoot), "utf8");
  const originalManifest = JSON.parse(originalManifestText.replace(/^\uFEFF/u, ""));
  assert.equal(originalManifest.license, "CC0-1.0");
  assert.equal(originalManifest.licenseUrl, cc0Url);
  assert.equal(source.illustrations.length, 6);
  const assets = {};
  const provenance = {};
  for (const [name, style] of Object.entries(styles)) {
    const specification = source.styles[name];
    for (const [index, seed] of source.seeds.entries()) {
      const options = { ...source.avatarOptions, ...specification.options, seed };
      assert.equal(options.randomizeIds, false, "IDs must remain deterministic");
      const path = `canvas-assets/avatars/${name}-${String(index + 1).padStart(2, "0")}.svg`;
      const svg = createAvatar(style, options).toString();
      assert.equal(svg, createAvatar(style, options).toString(), `${path}: nondeterministic output`);
      validateStaticSvg(svg, path);
      const hash = sha256(svg);
      let title = `${specification.title} ${String(index + 1).padStart(2, "0")}`;
      let description = specification.description;
      let keywords = specification.keywords;
      if (name === "initials") {
        const renderedText = [...svg.matchAll(/<text\b[^>]*>([^<]+)<\/text>/gu)];
        assert.equal(renderedText.length, 1, `${path}: expected one visible initials label`);
        const letters = renderedText[0][1];
        const expectedLetters = seed.trim().split(/\s+/u).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
        assert.match(letters, /^[A-Z]{2}$/u, `${path}: expected two literal visible letters`);
        assert.equal(letters, expectedLetters, `${path}: rendered initials must match the intended name`);
        title = `${specification.title} ${letters} (${seed})`;
        description = `${specification.description} Fixed visible letters ${letters} for ${seed}. Choose a matching name/initials or another avatar style.`;
        keywords = [...specification.keywords, letters, seed];
      }
      assets[path] = { family: "dicebear", title, description, keywords, svg, sha256: hash };
      provenance[path] = { package: `@dicebear/${name}`, version: source.styleVersion, source: style.meta.source, creator: style.meta.creator, designLicense: "CC0-1.0", options, bytes: Buffer.byteLength(svg), sha256: hash };
    }
  }
  for (const { id, sourceId, title, description, keywords } of source.illustrations) {
    assert.match(id, /^[a-z]+(?:-[a-z]+)*$/u);
    const original = originalManifest.items.find((item) => item.id === sourceId);
    assert.ok(original, `Missing original source metadata for ${sourceId}`);
    const originalPath = `open-peeps/${sourceId}.svg`;
    const bytes = await readFile(new URL(originalPath, mediaRoot));
    assert.equal(bytes.length, original.bytes, `${sourceId}: original SVG size changed`);
    assert.equal(sha256(bytes), original.sha256, `${sourceId}: original SVG bytes changed`);
    const svg = bytes.toString("utf8");
    assert.equal(Buffer.byteLength(svg), bytes.length, `${sourceId}: invalid UTF-8`);
    validateStaticSvg(svg, sourceId);
    const path = `canvas-assets/illustrations/open-peeps/${id}.svg`;
    assert.ok(!Object.hasOwn(assets, path), `Duplicate asset ${path}`);
    assets[path] = { family: "open-peeps", title, description, keywords, svg, sha256: original.sha256 };
    provenance[path] = { source: original.sourceUrl, creator: originalManifest.author, designLicense: "CC0-1.0", sourceFile: originalPath, bytes: bytes.length, sha256: original.sha256 };
  }
  assert.equal(Object.keys(assets).length, 38);
  const licenses = {
    dicebear: { path: "canvas-assets/licenses/dicebear.txt", content: `DiceBear static avatar catalog\n\nThe four included design styles are CC0-1.0. The generator code is MIT.\nSource and style licenses: https://www.dicebear.com/licenses/\n\n${packageLicenses.join("\n\n---\n\n")}\n\n---\n\n${cc0}\n` },
    "open-peeps": { path: "canvas-assets/licenses/open-peeps.txt", content: `Open Peeps by Pablo Stanley\nSource: https://www.openpeeps.com/\nLicense: CC0-1.0 (${cc0Url})\n\nThese are unchanged original illustrations from the Open Peeps website.\nCommercial use, modification and distribution are permitted under CC0.\n\n${cc0}\n` },
  };
  const manifest = { generator: "node scripts/generate_html_design_media.mjs", sourcesSha256: sha256(normalizeLines(sourceText)), openPeepsSourceManifestSha256: sha256(normalizeLines(originalManifestText)), cc0LegalCode: { source: `${cc0Url}legalcode.txt`, snapshot: "licenses/cc0-1.0.txt", sha256: sha256(cc0) }, packages, assets: provenance };
  const output = "// Generated by node scripts/generate_html_design_media.mjs. Do not edit by hand.\n"
    + "// Build-time packages, source files, options, hashes and full notices: ../assets/html-design/media/.\n"
    + "// Runtime code reads static data only; no filesystem, network or DiceBear dependency.\n\n"
    + 'export interface HtmlDesignMediaAsset {\n  family: "dicebear" | "open-peeps";\n  title: string;\n  description: string;\n  keywords: readonly string[];\n  svg: string;\n  sha256: string;\n}\n\n'
    + `export const HTML_DESIGN_MEDIA_ASSETS: Readonly<Record<string, HtmlDesignMediaAsset>> = ${JSON.stringify(assets, null, 2)};\n\n`
    + `export const HTML_DESIGN_MEDIA_LICENSES = ${JSON.stringify(licenses, null, 2)} as const;\n`;
  for (const [path, expected] of [[outputPath, output], [new URL("manifest.json", mediaRoot), `${JSON.stringify(manifest, null, 2)}\n`]]) {
    if (check) {
      assert.equal(normalizeLines(await readFile(path, "utf8")), expected, "Media data or provenance is stale; run node scripts/generate_html_design_media.mjs");
    } else {
      await writeFile(path, expected);
    }
  }
  console.log(`${check ? "Verified" : "Generated"} 32 deterministic DiceBear avatars and 6 unchanged Open Peeps illustrations with complete licenses.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.ok(process.argv.slice(2).every((argument) => argument === "--check"), "Usage: node scripts/generate_html_design_media.mjs [--check]");
  await generateHtmlDesignMedia(process.argv.includes("--check"));
}
