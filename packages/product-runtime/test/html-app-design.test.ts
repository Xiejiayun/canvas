import assert from "node:assert/strict";
import test from "node:test";
import { parseHtmlAppDesignBrief, parseHtmlAppPagePlan, assertHtmlAppPagePlan } from "../src/html-app-design.js";
import { htmlAppDesignFixture } from "./fixtures/html-app-design.js";
import { htmlAppDocument } from "./fixtures/html-app.js";

test("design briefs accept different visual languages without enforcing a palette, layout or font enum", () => {
  for (const direction of [
    "Dense monochrome command environment, tabular numerals, crisp rules and compact aligned rows for expert operators.",
    "An expressive cultural programme with oversized grotesque lettering, red accents and asymmetric editorial columns.",
    "A quiet native-feeling utility with grouped controls, a restrained system type scale and subtle tonal separation.",
  ]) {
    const brief = parseHtmlAppDesignBrief({ ...htmlAppDesignFixture, visualDirection: direction });
    assert.equal(brief.visualDirection, direction);
    assert.deepEqual(brief.criticalStates, htmlAppDesignFixture.criticalStates);
  }
});

test("missing decisions and unsupported metadata cannot count as a completed design brief", () => {
  assert.throws(() => parseHtmlAppDesignBrief({ ...htmlAppDesignFixture, visualDirection: "" }), /visualDirection/);
  assert.throws(() => parseHtmlAppDesignBrief({ ...htmlAppDesignFixture, criticalStates: [] }), /criticalStates/);
  assert.throws(() => parseHtmlAppDesignBrief({ ...htmlAppDesignFixture, stylePreset: "premium" }), /unsupported/);
  assert.throws(() => parseHtmlAppDesignBrief({ ...htmlAppDesignFixture, purpose: "auto" }), /purpose/);
});

test("a design page plan requires each page's concrete content and distinct safe entrypoint", () => {
  const page = { id: "booking", title: "Book a session", entrypoint: "index.html", contentBrief: {
    goal: "Explain the session and its booking information.", requiredContent: ["Community gardening: Sunday at 10am", "Bring gloves; tools are provided."], composition: "Session title and date lead, followed by preparation and a clear booking area.",
  } };
  const pages = parseHtmlAppPagePlan({ pages: [page] });
  assertHtmlAppPagePlan(htmlAppDocument(), pages);
  assert.throws(() => parseHtmlAppPagePlan({ pages: [{ ...page, contentBrief: undefined }] }), /contentBrief/);
  assert.throws(() => parseHtmlAppPagePlan({ pages: [page, { ...page, id: "other", title: "Other", entrypoint: "INDEX.html" }] }), /distinct/);
  for (const entrypoint of ["../index.html", "C:/index.html", "/index.html", "index.html#view"]) assert.throws(() => parseHtmlAppPagePlan({ pages: [{ ...page, entrypoint }] }), /entrypoint/);
  assert.throws(() => assertHtmlAppPagePlan(htmlAppDocument(), [{ ...page, entrypoint: "missing.html" }]), /missing.html/);
});
