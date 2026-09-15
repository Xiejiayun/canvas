import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { UI_UX_PRO_MAX_DATA, UI_UX_PRO_MAX_LICENSE } from "../src/ui-ux-pro-max-data.js";
import { formatUiUxProMaxContext, materializeUiUxProMaxLicense, selectUiUxProMaxReferences, UI_UX_PRO_MAX_LICENSE_PATH, UI_UX_PRO_MAX_STYLE_REFERENCE } from "../src/ui-ux-pro-max.js";

test("vendored snapshot, generated catalog and original copyright pass the offline integrity check", () => {
  const generator = fileURLToPath(new URL("../../../scripts/generate_ui_ux_pro_max_catalog.mjs", import.meta.url));
  assert.match(execFileSync(process.execPath, [generator, "--check"], { encoding: "utf8", windowsHide: true }), /original hashes and complete MIT notice/);
});

test("Chinese visual requests retrieve distinct matching styles and domain palettes", () => {
  assert.equal(selectUiUxProMaxReferences("瑞士国际主义设计活动列表").styles[0]?.["Style ID"], "minimalism-and-swiss-style");
  assert.equal(selectUiUxProMaxReferences("新粗野主义设计活动列表").styles[0]?.["Style ID"], "neubrutalism");
  assert.equal(selectUiUxProMaxReferences("玻璃质感的音乐播放器").styles[0]?.["Style ID"], "glassmorphism");
  assert.equal(selectUiUxProMaxReferences("新拟物风格的音乐播放器").styles[0]?.["Style ID"], "neumorphism");
  assert.equal(selectUiUxProMaxReferences("软拟物风格的日历").styles[0]?.["Style ID"], "neumorphism");
  assert.equal(selectUiUxProMaxReferences("拟物风格的日历").styles[0]?.["Style ID"], "skeuomorphism");
  const banking = selectUiUxProMaxReferences("金融银行移动应用");
  assert.equal(banking.products[0]?.["Product Type"], "Banking/Traditional Finance");
  assert.ok(banking.palettes.some(row => row["Product Type"] === "Banking/Traditional Finance"));
  assert.deepEqual(banking.patterns, [], "a banking App must not automatically get marketing sections");
});

test("supplemental styles need explicit intent and obsolete names resolve to active styles", () => {
  const explicit = selectUiUxProMaxReferences("vaporwave music player");
  assert.equal(explicit.styles[0]?.["Style ID"], "vaporwave");
  assert.equal(explicit.styles[0]?.["Status"], "supplemental");
  assert.ok(selectUiUxProMaxReferences("music player").styles.every(row => row["Status"] === "active"));
  const redirected = selectUiUxProMaxReferences("bento-grids task dashboard");
  assert.equal(redirected.styles[0]?.["Style ID"], "bento-box-grid");
  assert.ok(redirected.styles.every(row => row["Status"] !== "deprecated"));
  assert.equal(selectUiUxProMaxReferences("Use Spectrum 2 for a photo editor").styles[0]?.["Style ID"], "spectrum-2");
  assert.equal(selectUiUxProMaxReferences("Hero-Centric Design").patterns[0]?.["Pattern ID"], "hero-centric-design");
});

test("unmatched requests expose the style directory without a fixed default palette", () => {
  const result = selectUiUxProMaxReferences("𐀀未知語彙");
  assert.deepEqual(result.styles, []);
  assert.deepEqual(result.palettes, []);
  const context = formatUiUxProMaxContext("𐀀未知語彙", { includeStyleIndex: true });
  for (const row of UI_UX_PRO_MAX_DATA.styles.filter(row => row["Status"] === "active")) assert.ok(context.includes(`${row["Style ID"]}:`));
  assert.match(context, /No lexical style match/);
  assert.match(context, /do not default to the first catalog entry/);
});

test("context is bounded, omits remote font imports, and preserves explicit edits", () => {
  const context = formatUiUxProMaxContext("Swiss editorial event landing page", { includeStyleIndex: true, preserveExistingDesign: true });
  assert.match(context, /A narrow content edit must not select a new library theme/);
  assert.match(context, /only where the user explicitly requests a visual redesign/);
  assert.match(context, /User intent, supplied references and project tokens take priority/);
  assert.doesNotMatch(context, /fonts\.googleapis\.com|fonts\.google\.com|"CSS Import"|"Tailwind Config"/);
  assert.doesNotMatch(UI_UX_PRO_MAX_STYLE_REFERENCE, /fonts\.googleapis\.com|fonts\.google\.com|"CSS Import"|"Tailwind Config"/);
  assert.ok(Buffer.byteLength(context) < 24 * 1024, "planning context must select candidates instead of copying the complete data set");
  assert.ok(Buffer.byteLength(UI_UX_PRO_MAX_STYLE_REFERENCE) < 512 * 1024, "file-tool reference must fit its workspace single-file limit");
});

test("materialized notice preserves original upstream bytes and does not mutate input", async () => {
  assert.equal(UI_UX_PRO_MAX_LICENSE, await readFile(new URL("../assets/ui-ux-pro-max/LICENSE", import.meta.url), "utf8"));
  const input = [{ path: "index.html", content: "<!doctype html><p>Design</p>" }];
  const output = materializeUiUxProMaxLicense(input);
  assert.equal(input.length, 1);
  assert.deepEqual(output[1], { path: UI_UX_PRO_MAX_LICENSE_PATH, content: UI_UX_PRO_MAX_LICENSE });
  assert.deepEqual(materializeUiUxProMaxLicense(output), output);
  const placeholder = [...input, { path: UI_UX_PRO_MAX_LICENSE_PATH, content: "placeholder" }];
  assert.equal(materializeUiUxProMaxLicense(placeholder)[1]?.content, UI_UX_PRO_MAX_LICENSE);
  assert.equal(placeholder[1]?.content, "placeholder");
});
