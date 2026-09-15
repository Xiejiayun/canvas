import assert from "node:assert/strict";
import console from "node:console";
import { readFile, readdir, writeFile } from "node:fs/promises";
import process from "node:process";
import { URL } from "node:url";

// Read the installed package as data; never import or evaluate its icon modules.
const packageRoot = new URL("../apps/product/node_modules/lucide-react/", import.meta.url);
const outputPath = new URL("../packages/product-runtime/src/html-design-icons-data.ts", import.meta.url);
const licensePath = new URL("../packages/product-runtime/assets/html-design/LICENSES.md", import.meta.url);
const existingDataPath = new URL("../packages/product-runtime/src/html-design-assets-data.ts", import.meta.url);
const expectedVersion = "1.24.0";
const compatibleAliases = { filter: "funnel" };
const attributesByTag = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  line: ["x1", "x2", "y1", "y2"],
  ellipse: ["cx", "cy", "rx", "ry"],
  polyline: ["points"],
  polygon: ["points"],
};
const numberPattern = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

function parseIconGeometry(source, name) {
  const match = source.match(/const __iconNode = ([\s\S]+?);\s*const \w+ = createLucideIcon\(\s*"([a-z0-9-]+)",\s*__iconNode\s*\);/u);
  assert.ok(match, `${name}: expected a static __iconNode array`);
  assert.equal(match[2], name, `${name}: canonical file and icon names must agree`);
  // Quote object keys while preserving every string literal. JSON.parse rejects
  // calls, expressions, spreads, accessors and any other executable JS syntax.
  const json = match[1].replace(/("(?:[^"\\]|\\.)*")|([A-Za-z_$][\w$]*)(\s*:)/gu,
    (token, stringLiteral, key, colon) => stringLiteral ?? `${JSON.stringify(key)}${colon}`);
  const nodes = JSON.parse(json);
  assert.ok(Array.isArray(nodes) && nodes.length > 0, `${name}: empty geometry`);
  return nodes.map((node) => {
    assert.ok(Array.isArray(node) && node.length === 2, `${name}: invalid SVG node`);
    const [tag, attributes] = node;
    assert.ok(Object.hasOwn(attributesByTag, tag), `${name}: unsupported SVG element ${tag}`);
    assert.ok(attributes && typeof attributes === "object" && !Array.isArray(attributes), `${name}: invalid attributes`);
    const parts = [];
    for (const [attribute, value] of Object.entries(attributes)) {
      assert.equal(typeof value, "string", `${name}: ${attribute} must be a string literal`);
      if (attribute === "key") continue;
      assert.ok(attributesByTag[tag].includes(attribute) || attribute === "fill", `${name}: unsupported SVG attribute ${attribute}`);
      if (attribute === "fill") {
        assert.equal(value, "currentColor", `${name}: unexpected fill`);
      } else if (attribute === "d") {
        assert.match(value, /^[MmZzLlHhVvCcSsQqTtAaEe0-9+.,\s-]+$/u, `${name}: invalid path data`);
      } else if (attribute === "points") {
        assert.match(value, /^[0-9eE+.,\s-]+$/u, `${name}: invalid points`);
      } else {
        assert.match(value, numberPattern, `${name}: invalid numeric attribute ${attribute}`);
        assert.ok(Number.isFinite(Number(value)), `${name}: non-finite ${attribute}`);
      }
      // The allowlists above exclude markup and URLs, preserving original bytes.
      parts.push(` ${attribute}="${value}"`);
    }
    assert.ok(parts.length > 0, `${name}: empty SVG element`);
    return `<${tag}${parts.join("")}/>`;
  }).join("");
}

assert.ok(process.argv.slice(2).every((argument) => argument === "--check"), "Usage: node scripts/generate_html_design_icons.mjs [--check]");
const metadata = JSON.parse(await readFile(new URL("package.json", packageRoot), "utf8"));
assert.equal(metadata.name, "lucide-react");
assert.equal(metadata.version, expectedVersion, "Review geometry and notices before changing the pinned Lucide version");
const license = (await readFile(new URL("LICENSE", packageRoot), "utf8")).replace(/\r\n/gu, "\n").trim();
const licenseDocumentation = (await readFile(licensePath, "utf8")).replace(/\r\n/gu, "\n");
assert.ok(licenseDocumentation.includes(license), "LICENSES.md must retain the complete Lucide and Feather notices");
const embeddedLicense = (await readFile(existingDataPath, "utf8")).match(/export const HTML_DESIGN_ICON_LICENSE = ("(?:[^"\\]|\\.)*");/u);
assert.ok(embeddedLicense, "Missing embedded icon license");
assert.equal(JSON.parse(embeddedLicense[1]).trim(), license, "Exported SVGs must retain the upstream license");

const iconsRoot = new URL("dist/esm/icons/", packageRoot);
const filenames = (await readdir(iconsRoot)).filter((name) => name.endsWith(".mjs") && name !== "index.mjs").sort();
const paths = {};
const aliases = {};
for (const filename of filenames) {
  const name = filename.slice(0, -4);
  assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/u, `Invalid icon filename: ${filename}`);
  const source = await readFile(new URL(filename, iconsRoot), "utf8");
  if (source.includes("const __iconNode = ")) {
    paths[name] = parseIconGeometry(source, name);
  } else {
    const body = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/# sourceMappingURL=[^\n]*/gu, "").trim();
    const alias = body.match(/^export \{ default \} from '\.\/([a-z0-9-]+)\.mjs';$/u);
    assert.ok(alias, `${filename}: unrecognized module; do not silently omit geometry`);
    aliases[name] = alias[1];
  }
}
const canonicalCount = Object.keys(paths).length;
assert.equal(canonicalCount, 1746, "Unexpected canonical icon count for the pinned package");
const indexSource = (await readFile(new URL("index.mjs", iconsRoot), "utf8"))
  .replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/# sourceMappingURL=[^\n]*/gu, "").trim();
const indexedNames = indexSource.split(/\r?\n/u).map((line) => {
  const entry = line.match(/^export \{ default as \w+ \} from '\.\/([a-z0-9-]+)\.mjs';$/u);
  assert.ok(entry, "Unrecognized Lucide icon index entry");
  return entry[1];
});
assert.deepEqual(indexedNames.sort(), Object.keys(paths).sort(), "Catalog must include every canonical icon exported by the package");
for (const [name, target] of Object.entries(aliases)) {
  assert.ok(Object.hasOwn(paths, target), `${name}: alias target is not a canonical icon`);
}
for (const [name, target] of Object.entries(compatibleAliases)) {
  assert.equal(aliases[name], target, `${name}: legacy alias changed upstream`);
  paths[name] = paths[target];
}
const sortedPaths = Object.fromEntries(Object.entries(paths).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
const output = `// Generated by node scripts/generate_html_design_icons.mjs. Do not edit by hand.\n`
  + `// Source: lucide-react@${expectedVersion}/dist/esm/icons/*.mjs; ${canonicalCount} canonical icons.\n`
  + `// React keys are omitted; SVG geometry is unchanged. The legacy filter alias remains compatible.\n`
  + `// ISC and Feather MIT notices: ../assets/html-design/LICENSES.md.\n\n`
  + `export const HTML_DESIGN_ICON_PATHS = ${JSON.stringify(sortedPaths, null, 2)} as const;\n`;
if (process.argv.includes("--check")) {
  // Git may check out TypeScript files as CRLF on Windows; geometry bytes stay identical.
  assert.equal((await readFile(outputPath, "utf8")).replace(/\r\n/gu, "\n"), output, "Icon data is stale; run node scripts/generate_html_design_icons.mjs");
  console.log(`Verified ${canonicalCount} canonical Lucide icons and 1 compatible alias (${Object.keys(aliases).length} upstream aliases audited).`);
} else {
  await writeFile(outputPath, output);
  console.log(`Generated ${Object.keys(sortedPaths).length} portable icons from lucide-react@${expectedVersion}.`);
}
