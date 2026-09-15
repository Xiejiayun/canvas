import assert from "node:assert/strict";
import console from "node:console";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { URL } from "node:url";

// Only read the vendored snapshot. Generating and checking never access a network
// or execute upstream code; the complete upstream MIT notice is emitted below.
const sourceRoot = new URL("../packages/product-runtime/assets/ui-ux-pro-max/", import.meta.url);
const outputPath = new URL("../packages/product-runtime/src/ui-ux-pro-max-data.ts", import.meta.url);
const repository = "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill";
const commit = "d8ce090f82580c68f5471cc6dd3f56faf9a37afb";
const catalog = {
  styles: { file: "styles.csv", count: 88, identity: "Style ID", fields: ["Style Category", "Aliases", "Status", "Parent Style ID", "Replacement Domain", "Replacement ID", "Preferred Mode", "AI Prompt Keywords", "CSS/Technical Keywords", "Implementation Checklist", "Design System Variables"] },
  colors: { file: "colors.csv", count: 192, identity: "Product Type", fields: ["Primary", "On Primary", "Secondary", "On Secondary", "Accent", "On Accent", "Background", "Foreground", "Card", "Card Foreground", "Muted", "Muted Foreground", "Border", "Destructive", "On Destructive", "Ring", "Notes"] },
  typography: { file: "typography.csv", count: 74, identity: "Font Pairing Name", fields: ["Category", "Heading Font", "Body Font", "Mood/Style Keywords", "Best For", "Google Fonts URL", "CSS Import", "Tailwind Config", "Notes"] },
  products: { file: "products.csv", count: 192, identity: "Product Type", fields: ["Keywords", "Primary Style Recommendation", "Secondary Styles", "Landing Page Pattern", "Dashboard Style (if applicable)", "Color Palette Focus", "Key Considerations"] },
  reasoning: { file: "ui-reasoning.csv", count: 192, identity: "UI_Category", fields: ["Recommended_Pattern", "Style_Priority", "Color_Mood", "Typography_Mood", "Key_Effects", "Decision_Rules", "Anti_Patterns", "Severity", "Reasoning", "Confidence"] },
  landing: { file: "landing.csv", count: 34, identity: "Pattern ID", fields: ["Pattern Name", "Keywords", "Section Order", "Primary CTA Placement", "Color Strategy", "Recommended Effects", "Conversion Optimization", "Aliases"] },
};

function parseCsv(text, name) {
  const records = [];
  let row = [], field = "", quoted = false, closedQuote = false;
  const finishField = () => { row.push(field); field = ""; closedQuote = false; };
  const finishRow = () => {
    finishField();
    if (row.length > 1 || row[0] !== "") records.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') { quoted = false; closedQuote = true; }
      else field += character;
    } else if (character === ",") finishField();
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      finishRow();
    } else if (character === '"') {
      assert.ok(field === "" && !closedQuote, `${name}: unexpected quote`);
      quoted = true;
    } else {
      assert.ok(!closedQuote, `${name}: unexpected content after a quoted field`);
      field += character;
    }
  }
  assert.ok(!quoted, `${name}: unterminated quoted field`);
  if (field !== "" || row.length > 0 || closedQuote) finishRow();
  const [headers, ...rows] = records;
  assert.ok(headers?.length > 0, `${name}: missing CSV header`);
  assert.equal(new Set(headers).size, headers.length, `${name}: duplicate CSV headers`);
  return rows.map((values, index) => {
    assert.equal(values.length, headers.length, `${name}: invalid column count at record ${index + 2}`);
    return Object.fromEntries(headers.map((header, column) => [header, values[column]]));
  });
}

assert.ok(process.argv.slice(2).every((argument) => argument === "--check"), "Usage: node scripts/generate_ui_ux_pro_max_catalog.mjs [--check]");
const source = JSON.parse(await readFile(new URL("SOURCE.json", sourceRoot), "utf8"));
assert.equal(source.schemaVersion, 1);
assert.equal(source.repository, repository);
assert.equal(source.commit, commit, "Review catalog changes and notices before changing the pinned upstream commit");
assert.equal(source.license, "MIT");
const expectedPaths = ["LICENSE", ...Object.values(catalog).map(({ file }) => `data/${file}`)];
assert.deepEqual(source.files.map(({ path }) => path).sort(), expectedPaths.sort(), "SOURCE.json must describe exactly the vendored files");
const content = new Map();
for (const file of source.files) {
  assert.equal(file.commit, commit);
  assert.equal(file.upstreamPath, file.path === "LICENSE" ? "LICENSE" : `src/ui-ux-pro-max/${file.path}`);
  const bytes = await readFile(new URL(file.path, sourceRoot));
  assert.equal(bytes.length, file.bytes, `${file.path}: upstream file size changed`);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256, `${file.path}: upstream bytes changed`);
  content.set(file.path, bytes.toString("utf8"));
}
const license = content.get("LICENSE");
assert.ok(license.startsWith("MIT License\n\nCopyright (c) 2024 Next Level Builder\n"), "Retain the upstream MIT copyright notice");
const data = {};
for (const [name, { file, count, identity, fields }] of Object.entries(catalog)) {
  const rows = parseCsv(content.get(`data/${file}`), file);
  assert.equal(rows.length, count, `${file}: unexpected record count`);
  for (const field of [identity, ...fields]) assert.ok(Object.hasOwn(rows[0], field), `${file}: missing ${field}`);
  assert.ok(rows.every((row) => row[identity]?.trim()), `${file}: empty identity`);
  assert.equal(new Set(rows.map((row) => row[identity])).size, count, `${file}: duplicate identities`);
  data[name] = rows;
}
assert.deepEqual(Object.fromEntries(["active", "supplemental", "deprecated"].map((status) => [status, data.styles.filter((row) => row.Status === status).length])), { active: 50, supplemental: 29, deprecated: 9 });

const output = `// Generated by node scripts/generate_ui_ux_pro_max_catalog.mjs. Do not edit by hand.\n`
  + `// UI UX Pro Max design data: Copyright (c) 2024 Next Level Builder. MIT License.\n`
  + `// Complete notice: ../assets/ui-ux-pro-max/LICENSE and UI_UX_PRO_MAX_LICENSE below.\n`
  + `// Unmodified CSV fields from ${repository}/tree/${commit}/src/ui-ux-pro-max/data.\n`
  + `// Font names and external imports are upstream guidance, not bundled font assets.\n\n`
  + `export const UI_UX_PRO_MAX_SOURCE: { repository: string; commit: string } = ${JSON.stringify({ repository, commit }, null, 2)};\n\n`
  + `export const UI_UX_PRO_MAX_LICENSE = ${JSON.stringify(license)};\n\n`
  + `export const UI_UX_PRO_MAX_DATA: {\n${Object.keys(catalog).map((name) => `  ${name}: Record<string, string>[];`).join("\n")}\n} = ${JSON.stringify(data, null, 2)};\n`;
if (process.argv.includes("--check")) {
  assert.equal((await readFile(outputPath, "utf8")).replace(/\r\n/gu, "\n"), output, "Catalog data is stale; run node scripts/generate_ui_ux_pro_max_catalog.mjs");
  console.log(`Verified UI UX Pro Max ${commit}: 772 records, 6 catalogs, original hashes and complete MIT notice.`);
} else {
  await writeFile(outputPath, output);
  console.log(`Generated UI UX Pro Max ${commit}: 772 records across 6 catalogs.`);
}
