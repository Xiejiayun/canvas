import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { HTML_DESIGN_ICON_PATHS } from "../src/html-design-assets-data.js";
import { HTML_DESIGN_ICON_GROUPS } from "../src/html-design-icon-catalog.js";

test("portable catalog reproduces every canonical icon and its license from the pinned Lucide package", () => {
  const generator = fileURLToPath(new URL("../../../scripts/generate_html_design_icons.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [generator, "--check"], { encoding: "utf8" });
  assert.match(output, /Verified 1746 canonical Lucide icons and 1 compatible alias/u);
  assert.equal(Object.keys(HTML_DESIGN_ICON_PATHS).length, 1747);
  assert.equal(HTML_DESIGN_ICON_PATHS.filter, HTML_DESIGN_ICON_PATHS.funnel);
  assert.equal(Object.hasOwn(HTML_DESIGN_ICON_PATHS, "alert-circle"), false, "deprecated aliases must not multiply the catalog");
  for (const name of ["accessibility", "building-2", "cooking-pot", "hand-heart", "plane", "receipt", "graduation-cap", "wand-sparkles"] as const) {
    assert.ok(HTML_DESIGN_ICON_PATHS[name], `Expected business and domain icon ${name}`);
  }
});

test("every suggested icon is available and belongs to one purpose group", () => {
  const suggestedNames = new Set<string>();
  for (const [purpose, names] of Object.entries(HTML_DESIGN_ICON_GROUPS)) {
    for (const name of names) {
      assert.ok(Object.hasOwn(HTML_DESIGN_ICON_PATHS, name), `${purpose}: missing suggested icon ${name}`);
      assert.equal(suggestedNames.has(name), false, `${name}: repeated suggestion`);
      suggestedNames.add(name);
    }
  }
});

test("all original 39 icon names preserve their exact geometry bytes", () => {
  const originalNames = [
    "arrow-right", "arrow-up-right", "check", "chevron-down", "chevron-left", "chevron-right", "search", "menu", "x", "plus", "minus", "calendar-days", "clock-3", "mail", "user-round", "users-round", "settings-2", "bell", "heart", "star", "bookmark", "download", "upload", "filter", "sliders-horizontal", "external-link", "circle-check", "file-text", "folder", "chart-no-axes-combined", "map-pin", "shopping-bag", "credit-card", "shield-check", "trash-2", "ellipsis", "pencil", "log-out", "layout-dashboard",
  ] as const;
  const originalGeometry = Object.fromEntries(originalNames.map((name) => [name, HTML_DESIGN_ICON_PATHS[name]]));
  // SHA-256 of the original ordered catalog before expanding it.
  assert.equal(createHash("sha256").update(JSON.stringify(originalGeometry)).digest("hex"), "a268a7e3b656d3bcb3be8752a8844db4a5b95565e44012150fcbc3dd3af8793a");
});
